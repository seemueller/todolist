// SQLite backend for todos and categories. Implements TodoStore from
// storeTypes.ts; the contracts documented there apply here, this file only
// holds implementation detail.

import {
  Category,
  CategoryRow,
  Todo,
  TodoRow,
  TodoStatus,
  TodoType,
  TimeKind,
  fromRow,
  fromCategoryRow,
  sortCategories,
  categoryNameKey,
  canonicalCategoryName,
  normalizeTags,
  anchorOf,
} from "./types";
import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./sqlClient";
import { toDateKey } from "./timeSlots";
import { TodoStore, TodoFieldsPatch, StatusResult } from "./storeTypes";
// Die SQL-Fassung von nextCompletedAt -- dieselbe Datei liest der MCP-Store in
// Rust, und sein Test schickt completed_cases.json durch eine echte SQLite.
import COMPLETED_AT_TEMPLATE from "../src-tauri/src/completed_at.sql?raw";

/**
 * Der CASE-Ausdruck fuer `completed_at = ...` in einem Status-UPDATE, mit den
 * Platzhaltern des Plugins. Im selben UPDATE und nicht als Lesen-dann-Schreiben:
 * das waeren zwei Plugin-Aufrufe und damit keine Einheit (siehe AGENTS.md).
 */
export function completedAtSql(statusParam: string, nowParam: string): string {
  return COMPLETED_AT_TEMPLATE.replace(/\/\*[\s\S]*?\*\//g, "")
    .trim()
    .replace(":status", statusParam)
    .replace(":now", nowParam);
}

// Die Tags kommen als JSON-Text einer Unterabfrage, nicht ueber einen JOIN:
// ein JOIN auf todo_tags vervielfachte die Zeilen je Tag. json_group_array
// liefert fuer eine Aufgabe ohne Tags "[]"; fromRow parst und sortiert.
const TODO_COLUMNS = `
  t.id, t.title, t.description, t.done, t.status, t.type, t.created_at,
  t.completed_at, t.due_date, t.category_id, t.board_order, t.recurrence,
  c.name AS category_name, c.color AS category_color,
  (SELECT json_group_array(tt.name) FROM todo_tags tt WHERE tt.todo_id = t.id) AS tags
`;

// Die eine Stelle, an der steht, was "nicht im Papierkorb" heisst. Jede
// Leseabfrage haengt sie an -- eine vergessene wuerde weggeworfene Aufgaben
// wieder auftauchen lassen. Ohne Tabellen-Alias fuer UPDATE-Statements, die
// keinen kennen.
const NOT_DELETED_HERE = "deleted_at IS NULL";
const NOT_DELETED = `t.${NOT_DELETED_HERE}`;

async function selectTodo(id: number): Promise<Todo> {
  const db = await getDb();
  const rows = await db.select<TodoRow[]>(
    `SELECT ${TODO_COLUMNS}
     FROM todos t LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.id = $1 AND ${NOT_DELETED}`,
    [id]
  );
  if (rows.length === 0) throw new Error(`Todo ${id} not found`);
  return fromRow(rows[0]);
}

async function listTodos(categoryId?: number | null): Promise<Todo[]> {
  const db = await getDb();
  const filter = categoryId !== undefined && categoryId !== null;
  const rows = await db.select<TodoRow[]>(
    `SELECT ${TODO_COLUMNS}
     FROM todos t LEFT JOIN categories c ON c.id = t.category_id
     WHERE ${NOT_DELETED}${filter ? " AND t.category_id = $1" : ""}
     ORDER BY t.created_at DESC, t.id DESC`,
    filter ? [categoryId] : []
  );
  return rows.map(fromRow);
}

async function addTodo(
  title: string,
  dueDate: string | null,
  categoryId?: number | null,
  description = "",
  type: TodoType = "task"
): Promise<Todo> {
  const db = await getDb();
  const result = await db.execute(
    `INSERT INTO todos (title, description, done, status, type, created_at, due_date, category_id)
     VALUES ($1, $2, 0, 'todo', $3, $4, $5, $6)`,
    [title, description, type, new Date().toISOString(), dueDate, categoryId ?? null]
  );
  return selectTodo(result.lastInsertId as number);
}

async function updateColumn(id: number, sql: string, params: unknown[]): Promise<Todo> {
  const db = await getDb();
  // Der Guard haengt hier, nicht in jedem Aufrufer: eine Aufgabe im Papierkorb
  // darf sich nicht still veraendern, waehrend der Aufrufer den
  // "not found"-Fehler von selectTodo bekommt.
  await db.execute(`${sql} AND ${NOT_DELETED_HERE}`, [...params, id]);
  return selectTodo(id);
}

function updateTodoDueDate(id: number, dueDate: string | null): Promise<Todo> {
  return updateColumn(id, "UPDATE todos SET due_date = $1 WHERE id = $2", [dueDate]);
}

function updateTodoCategory(id: number, categoryId: number | null): Promise<Todo> {
  return updateColumn(id, "UPDATE todos SET category_id = $1 WHERE id = $2", [categoryId]);
}

/**
 * `nextRecurrenceAnchor` aus types.ts als Teil desselben UPDATE. Den Stand
 * davor kennt hier nur die Datenbank -- rechts vom "=" stehen in SQLite die
 * alten Werte, darum entscheidet ein CASE ueber die alte `recurrence` bzw.
 * liest den Tag aus der alten `due_date`. Wer die Regel aendert, aendert sie
 * hier, in types.ts und in `recurrence::next_recurrence_anchor`.
 */
function setRecurrenceAnchor(patch: TodoFieldsPatch, params: unknown[], assignments: string[]): void {
  if (patch.recurrence === null) {
    assignments.push("recurrence_anchor = NULL");
  } else if (patch.recurrence !== undefined) {
    if (patch.dueDate !== undefined) {
      params.push(anchorOf(patch.dueDate));
      assignments.push(`recurrence_anchor = $${params.length}`);
    } else {
      assignments.push("recurrence_anchor = CAST(substr(due_date, 9, 2) AS INTEGER)");
    }
  } else if (patch.dueDate !== undefined) {
    params.push(anchorOf(patch.dueDate));
    assignments.push(
      `recurrence_anchor = CASE WHEN recurrence IS NOT NULL THEN $${params.length} ELSE recurrence_anchor END`
    );
  }
}

// Ein einziges UPDATE, keine Folge von Einzelanweisungen: der Pool kann
// zwischen zwei Aufrufen die Verbindung wechseln, BEGIN und COMMIT waeren
// also keine Transaktion (siehe AGENTS.md). Ein UPDATE ist fuer sich atomar.
async function updateTodoFields(id: number, patch: TodoFieldsPatch): Promise<Todo> {
  const assignments: string[] = [];
  const params: unknown[] = [];

  function set(column: string, value: unknown): void {
    params.push(value);
    assignments.push(`${column} = $${params.length}`);
  }

  if (patch.title !== undefined) set("title", patch.title);
  if (patch.description !== undefined) set("description", patch.description);
  if (patch.type !== undefined) set("type", patch.type);
  if (patch.dueDate !== undefined) set("due_date", patch.dueDate);
  if (patch.categoryId !== undefined) set("category_id", patch.categoryId);
  if (patch.recurrence !== undefined) set("recurrence", patch.recurrence);
  setRecurrenceAnchor(patch, params, assignments);

  const db = await getDb();
  // Kein UPDATE ohne SET-Liste, das waere ein Syntaxfehler -- ein Patch nur
  // mit Tags oder ganz ohne Felder springt darueber.
  if (assignments.length > 0) {
    // Selber Guard wie in updateColumn -- dieser Pfad geht nicht ueber sie.
    await db.execute(
      `UPDATE todos SET ${assignments.join(", ")} WHERE id = $${params.length + 1} AND ${NOT_DELETED_HERE}`,
      [...params, id]
    );
  }
  // Zweiter, fuer sich atomarer Schritt -- die Abweichung steht im Vertrag
  // von TodoFieldsPatch.tags in storeTypes.ts. Der Command lehnt eine
  // unbekannte oder abgelegte Id selbst mit "Todo <id> not found" ab.
  // invoke lehnt mit dem nackten String ab; als Error bekommt der Aufrufer
  // dasselbe wie vom localStorage-Store.
  if (patch.tags !== undefined) {
    try {
      await invoke("set_todo_tags", { id, tags: normalizeTags(patch.tags) });
    } catch (e) {
      throw new Error(String(e));
    }
  }
  // selectTodo prueft auch beim leeren Patch, ob es die Aufgabe gibt.
  return selectTodo(id);
}

/**
 * Jedes Erledigen geht ueber den Tauri-Command `complete_todo`, auch ohne
 * Wiederholung: Status setzen, `recurrence` leeren, Folgeaufgabe anlegen und
 * Tags kopieren sind mehrere Anweisungen, und tauri-plugin-sql kennt keine
 * Transaktion ueber mehrere Aufrufe (siehe AGENTS.md). Ein Pfad statt zweier,
 * damit es keine Erledigt-Variante gibt, die die Folgeaufgabe vergisst.
 *
 * `completed_at` setzt der Command nach derselben Regel (`completed_at.sql`),
 * der Zeitpunkt kommt dort aus SQLite.
 *
 * `order` null laesst den Platz der Karte stehen. "Heute" kommt von hier, aus
 * der lokalen Uhr des Fensters -- dieselbe, nach der die Liste "heute faellig"
 * entscheidet.
 */
async function completeTodo(id: number, order: number | null): Promise<StatusResult> {
  let followUpId: number | null;
  try {
    followUpId = await invoke<number | null>("complete_todo", {
      id,
      boardOrder: order,
      today: toDateKey(new Date()),
    });
  } catch (e) {
    // invoke lehnt mit dem nackten String ab ("Todo <id> not found").
    throw new Error(String(e));
  }
  const todo = await selectTodo(id);
  if (followUpId === null || followUpId === undefined) return todo;
  return { ...todo, followUp: await selectTodo(followUpId) };
}

// Nicht erledigt: ein UPDATE ueber das Plugin, `completed_at` nach der Regel
// (leert ihn). "done" geht ueber completeTodo.
function updateTodoStatus(id: number, status: TodoStatus): Promise<StatusResult> {
  if (status === "done") return completeTodo(id, null);
  return updateColumn(
    id,
    `UPDATE todos SET status = $1, done = $2, completed_at = ${completedAtSql("$1", "$3")} WHERE id = $4`,
    [status, 0, new Date().toISOString()]
  );
}

function updateTodoBoardOrder(id: number, order: number): Promise<Todo> {
  return updateColumn(id, "UPDATE todos SET board_order = $1 WHERE id = $2", [order]);
}

// Ein einziges UPDATE ueber beide Spalten, aus demselben Grund wie bei
// updateTodoFields: der Pool kann zwischen zwei Aufrufen die Verbindung
// wechseln, zwei Anweisungen waeren also keine Transaktion.
function updateTodoStatusAndOrder(
  id: number,
  status: TodoStatus,
  order: number
): Promise<StatusResult> {
  if (status === "done") return completeTodo(id, order);
  return updateColumn(
    id,
    `UPDATE todos SET status = $1, done = $2, board_order = $3, completed_at = ${completedAtSql("$1", "$4")} WHERE id = $5`,
    [status, 0, order, new Date().toISOString()]
  );
}

function toggleTodoDone(id: number, done: boolean): Promise<StatusResult> {
  return updateTodoStatus(id, done ? "done" : "todo");
}

async function deleteTodo(id: number): Promise<number> {
  const db = await getDb();
  // Wirft nicht, wenn die Id unbekannt ist -- wie bisher. Der Aufrufer sieht
  // an der zurueckgegebenen Id nur, worauf er gezielt hat.
  //
  // Das Format ist ausgeschrieben, nicht datetime('now'): die 30-Tage-Frist
  // wird in JavaScript aus toISOString() berechnet ("...T...Z"), waehrend
  // datetime('now') "... ..." (Leerzeichen statt "T", kein "Z") liefert. Ein
  // Vergleich als Text wuerde dann am zehnten Zeichen entscheiden -- Leerzeichen
  // vor "T" -- und nicht an der Uhrzeit, das Loeschfenster waere also falsch.
  await db.execute(
    `UPDATE todos SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = $1 AND ${NOT_DELETED_HERE}`,
    [id]
  );
  return id;
}

async function listDeletedTodos(): Promise<Todo[]> {
  const db = await getDb();
  const rows = await db.select<TodoRow[]>(
    `SELECT ${TODO_COLUMNS}
     FROM todos t LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.deleted_at IS NOT NULL
     ORDER BY t.deleted_at DESC, t.id DESC`
  );
  return rows.map(fromRow);
}

async function restoreTodo(id: number): Promise<Todo> {
  const db = await getDb();
  const result = await db.execute(
    "UPDATE todos SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL",
    [id]
  );
  if (result.rowsAffected === 0) throw new Error(`Todo ${id} not found`);
  return selectTodo(id);
}

async function purgeTodo(id: number): Promise<number> {
  const db = await getDb();
  // Nur Zeilen im Papierkorb -- eine lebende oder unbekannte Id bleibt
  // folgenlos, siehe Vertrag in storeTypes.ts.
  await db.execute("DELETE FROM todos WHERE id = $1 AND deleted_at IS NOT NULL", [id]);
  return id;
}

// Ohne Papierkorb-Bedingung, mit Absicht: todo_tags haengt auch an abgelegten
// Aufgaben, endgueltig geloeschte hat das CASCADE schon mitgenommen.
async function listTags(): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ name: string }[]>("SELECT DISTINCT name FROM todo_tags");
  return normalizeTags(rows.map((r) => r.name));
}

async function purgeDeletedBefore(cutoff: string): Promise<number> {
  const db = await getDb();
  // Textvergleich -- gilt nur, weil alle Backends dasselbe ISO-Format
  // schreiben, siehe storeTypes.ts.
  const result = await db.execute(
    "DELETE FROM todos WHERE deleted_at IS NOT NULL AND deleted_at < $1",
    [cutoff]
  );
  return result.rowsAffected;
}

async function listCategories(): Promise<Category[]> {
  const db = await getDb();
  const rows = await db.select<CategoryRow[]>(
    "SELECT id, name, color, created_at, time_kind FROM categories"
  );
  // Sorted here, not in SQL: SQLite's NOCASE collation only case-folds ASCII,
  // so "Ärzte" would land after "Zebra". sortCategories is the one order the
  // localStorage store and the App use too, and there are only ever a handful
  // of categories.
  return sortCategories(rows.map(fromCategoryRow));
}

async function selectCategory(id: number): Promise<Category> {
  const db = await getDb();
  const rows = await db.select<CategoryRow[]>(
    "SELECT id, name, color, created_at, time_kind FROM categories WHERE id = $1",
    [id]
  );
  if (rows.length === 0) throw new Error(`Category ${id} not found`);
  return fromCategoryRow(rows[0]);
}

// Rejects a create/rename that collides with an existing category name,
// case-insensitively and Unicode-aware (see categoryNameKey in types.ts).
// Done in JavaScript, not left to the DB's `UNIQUE COLLATE NOCASE` constraint:
// NOCASE only case-folds ASCII (so "Ärzte"/"ärzte" would both be accepted),
// and its violation would surface as an opaque SQLite error. `excludeId` lets
// updateCategory allow a category to keep its own name.
async function assertNameAvailable(name: string, excludeId?: number): Promise<void> {
  const db = await getDb();
  const rows = await db.select<CategoryRow[]>(
    "SELECT id, name, color, created_at, time_kind FROM categories"
  );
  const key = categoryNameKey(name);
  const collision = rows.find((r) => r.id !== excludeId && categoryNameKey(r.name) === key);
  if (collision) {
    throw new Error(`Es gibt bereits eine Kategorie "${collision.name}".`);
  }
}

async function addCategory(
  name: string,
  color: string,
  timeKind: TimeKind = "internal"
): Promise<Category> {
  await assertNameAvailable(name);
  const db = await getDb();
  // name_key ist der DB-Backstop aus Migration 15: derselbe Unicode-bewusste
  // Schluessel, den assertNameAvailable prueft, damit der eindeutige Index die
  // Eindeutigkeit haelt, falls der JS-Check je uebersprungen wird.
  const result = await db.execute(
    "INSERT INTO categories (name, color, created_at, time_kind, name_key) VALUES ($1, $2, $3, $4, $5)",
    [canonicalCategoryName(name), color, new Date().toISOString(), timeKind, categoryNameKey(name)]
  );
  return selectCategory(result.lastInsertId as number);
}

async function updateCategory(
  id: number,
  name: string,
  color: string,
  timeKind: TimeKind
): Promise<Category> {
  await assertNameAvailable(name, id);
  const db = await getDb();
  await db.execute(
    "UPDATE categories SET name = $1, color = $2, time_kind = $3, name_key = $4 WHERE id = $5",
    [canonicalCategoryName(name), color, timeKind, categoryNameKey(name), id]
  );
  return selectCategory(id);
}

async function deleteCategory(id: number): Promise<number> {
  const db = await getDb();
  // No manual cleanup of referencing todos needed here: migration 4 declares
  // todos.category_id with ON DELETE SET NULL, so the database clears it.
  await db.execute("DELETE FROM categories WHERE id = $1", [id]);
  return id;
}

export const sqlTodoStore: TodoStore = {
  listTodos,
  addTodo,
  updateTodoDueDate,
  updateTodoCategory,
  updateTodoFields,
  updateTodoStatus,
  updateTodoBoardOrder,
  updateTodoStatusAndOrder,
  toggleTodoDone,
  deleteTodo,
  listDeletedTodos,
  listTags,
  restoreTodo,
  purgeTodo,
  purgeDeletedBefore,
  listCategories,
  addCategory,
  updateCategory,
  deleteCategory,
};

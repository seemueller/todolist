import { describe, it, expect } from "vitest";
import {
  nextDueDate,
  nextRecurrenceAnchor,
  toRecurrence,
  toRecurrenceAnchor,
  fromRow,
  fromCategoryRow,
  TodoRow,
  Todo,
  compareCategoryNames,
  categoryNameKey,
  canonicalCategoryName,
  sortCategories,
  sortTodos,
  Category,
  computeBoardOrder,
  needsRebalance,
  rebalanceBoardOrders,
  sortBoardTodos,
  TODO_TYPES,
  TODO_TYPE_LABELS,
  toTodoType,
  normalizeTag,
  normalizeTags,
  parseTags,
  matchesSearch,
  todayStr,
  isDueToday,
  isOverdue,
  isDueUpcoming,
  isVisibleOnBoard,
  BOARD_DONE_DAYS,
  nextCompletedAt,
  completedDayKey,
  formatCompletedAt,
  TodoStatus,
} from "./types";
import { readFileSync } from "node:fs";
// Aliased wie in migrations.test.ts: jsdom ersetzt das globale URL.
import { URL as NodeURL } from "node:url";

/** "Ärzte" zerlegt: A plus kombinierendes Trema (NFD). */
const NFD_AERZTE = "A\u0308rzte";
/** Dasselbe Wort mit einem vorkomponierten Ä (NFC). */
const NFC_AERZTE = "\u00c4rzte";

describe("fromRow", () => {
  it("converts a database row to a Todo with done=true", () => {
    const row: TodoRow = {
      id: 1,
      title: "Test task",
      done: 1,
      created_at: "2026-01-01T00:00:00Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    };

    const result: Todo = fromRow(row);

    expect(result).toEqual({
      id: 1,
      title: "Test task",
      description: "",
      done: true,
      status: "done",
      type: "task",
      tags: [],
      created_at: "2026-01-01T00:00:00Z",
      completed_at: null,
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
      board_order: 0,
      recurrence: null,
    });
  });

  it("converts a database row to a Todo with done=false", () => {
    const row: TodoRow = {
      id: 2,
      title: "Open task",
      done: 0,
      created_at: "2026-06-15T12:00:00Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    };

    const result: Todo = fromRow(row);

    expect(result.done).toBe(false);
    expect(result.id).toBe(2);
    expect(result.title).toBe("Open task");
  });

  it("preserves all fields from the row", () => {
    const row: TodoRow = {
      id: 99,
      title: "Preserve fields",
      done: 1,
      created_at: "2025-12-31T23:59:59Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    };

    const result = fromRow(row);

    expect(result.id).toBe(row.id);
    expect(result.title).toBe(row.title);
    expect(result.created_at).toBe(row.created_at);
  });

  it("treats non-1 done values as false", () => {
    const row: TodoRow = {
      id: 3,
      title: "Edge case",
      done: 2,
      created_at: "2026-01-01T00:00:00Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    };

    const result = fromRow(row);

    expect(result.done).toBe(false);
  });

  it("defaults a missing description to the empty string", () => {
    const todo = fromRow({
      id: 1,
      title: "Ohne Beschreibung",
      done: 0,
      created_at: "2026-09-13T10:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    });

    expect(todo.description).toBe("");
  });

  it("passes a stored description through unchanged", () => {
    const todo = fromRow({
      id: 2,
      title: "Mit Beschreibung",
      done: 0,
      created_at: "2026-09-13T10:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
      description: "Zeile eins\nZeile zwei",
    });

    expect(todo.description).toBe("Zeile eins\nZeile zwei");
  });

  it("defaults board_order to zero for rows written before the column", () => {
    const todo = fromRow({
      id: 1,
      title: "Alt",
      done: 0,
      created_at: "2026-01-01T00:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    });
    expect(todo.board_order).toBe(0);
  });
});

describe("compareCategoryNames", () => {
  it("orders umlauts the way German readers expect", () => {
    const names = ["Zebra", "Apfel", "Ärzte"];
    expect(names.slice().sort(compareCategoryNames)).toEqual(["Apfel", "Ärzte", "Zebra"]);
  });

  it("does not group all uppercase-initial names before all lowercase-initial ones", () => {
    // This is exactly the case a bare `localeCompare` gets wrong in
    // WebKitGTK: it weighs case at the primary collation level, so it would
    // produce ["Ärzte", "Sport", "ärzte", "foo#", "xxx"] here instead.
    const names = ["Ärzte", "ärzte", "Sport", "foo#", "xxx"];
    expect(names.slice().sort(compareCategoryNames)).toEqual([
      "ärzte",
      "Ärzte",
      "foo#",
      "Sport",
      "xxx",
    ]);
  });
});

describe("categoryNameKey", () => {
  it("gives a decomposed name the same key as its composed twin", () => {
    // Zwei Schreibweisen desselben Wortes: das Ä einmal als ein Codepoint,
    // einmal als A plus kombinierendes Trema. Sie sehen identisch aus, also
    // muessen sie fuer die App derselbe Name sein.
    expect(NFD_AERZTE).not.toBe(NFC_AERZTE);
    expect(categoryNameKey(NFD_AERZTE)).toBe(categoryNameKey(NFC_AERZTE));
  });

  it("still folds case and whitespace", () => {
    expect(categoryNameKey("  ÄRZTE ")).toBe(categoryNameKey("ärzte"));
  });
});

describe("canonicalCategoryName", () => {
  it("stores the composed form", () => {
    expect(canonicalCategoryName(` ${NFD_AERZTE} `)).toBe(NFC_AERZTE);
  });
});

describe("sortCategories", () => {
  const cat = (id: number, name: string): Category => ({
    id,
    name,
    time_kind: "internal",
    color: "#111111",
    created_at: "2026-01-01T00:00:00Z",
  });

  it("orders categories the way compareCategoryNames orders their names", () => {
    const unsorted = [cat(1, "Sport"), cat(2, "Ärzte"), cat(3, "xxx"), cat(4, "ärzte"), cat(5, "foo#")];

    expect(sortCategories(unsorted).map((c) => c.name)).toEqual([
      "ärzte",
      "Ärzte",
      "foo#",
      "Sport",
      "xxx",
    ]);
  });

  it("leaves the given array untouched", () => {
    // Die Aufrufer reichen React-State herein; ein in-place-sort wuerde den
    // alten State veraendern und das Neuzeichnen verschlucken.
    const original = [cat(1, "Sport"), cat(2, "Ärzte")];

    sortCategories(original);

    expect(original.map((c) => c.name)).toEqual(["Sport", "Ärzte"]);
  });
});

describe("sortTodos", () => {
  const todo = (id: number, created_at: string): Todo => ({
    id,
    title: `Todo ${id}`,
    description: "",
    done: false,
    status: "todo",
    type: "task",
    tags: [],
    created_at,
    completed_at: null,
    due_date: null,
    category_id: null,
    category_name: null,
    category_color: null,
    board_order: 0,
    recurrence: null,
  });

  it("orders by created_at, newest first", () => {
    const unsorted = [
      todo(1, "2026-01-01T00:00:00Z"),
      todo(2, "2026-01-03T00:00:00Z"),
      todo(3, "2026-01-02T00:00:00Z"),
    ];

    expect(sortTodos(unsorted).map((t) => t.id)).toEqual([2, 3, 1]);
  });

  it("breaks ties on the same created_at by descending id", () => {
    const unsorted = [
      todo(1, "2026-01-01T00:00:00Z"),
      todo(3, "2026-01-01T00:00:00Z"),
      todo(2, "2026-01-01T00:00:00Z"),
    ];

    expect(sortTodos(unsorted).map((t) => t.id)).toEqual([3, 2, 1]);
  });

  it("leaves the given array untouched", () => {
    // Die Aufrufer reichen React-State herein; ein in-place-sort wuerde den
    // alten State veraendern und das Neuzeichnen verschlucken.
    const original = [todo(1, "2026-01-01T00:00:00Z"), todo(2, "2026-01-03T00:00:00Z")];

    sortTodos(original);

    expect(original.map((t) => t.id)).toEqual([1, 2]);
  });
});

describe("computeBoardOrder", () => {
  it("puts a card between its two neighbours", () => {
    expect(computeBoardOrder(2, 4)).toBe(3);
  });

  it("puts a card dropped at the top below nothing", () => {
    expect(computeBoardOrder(null, 4)).toBe(3);
  });

  it("puts a card dropped at the bottom above nothing", () => {
    expect(computeBoardOrder(2, null)).toBe(3);
  });

  it("starts an empty lane at zero", () => {
    expect(computeBoardOrder(null, null)).toBe(0);
  });

  it("keeps splitting equal neighbours apart", () => {
    // Zwei Karten mit demselben Wert -- der Normalfall, solange niemand
    // gezogen hat: DEFAULT 0. Der Drop dazwischen muss trotzdem einen Wert
    // liefern, der strikt zwischen beiden liegt, sonst haengt die Reihenfolge
    // am Tie-Breaker statt am Ziehen.
    expect(computeBoardOrder(0, 0)).toBe(0);
    expect(needsRebalance(0, 0)).toBe(true);
  });
});

describe("needsRebalance", () => {
  it("is false for neighbours far enough apart", () => {
    expect(needsRebalance(1, 2)).toBe(false);
  });

  it("is false at the ends of a lane", () => {
    expect(needsRebalance(null, 1)).toBe(false);
    expect(needsRebalance(1, null)).toBe(false);
    expect(needsRebalance(null, null)).toBe(false);
  });

  it("is true once the gap falls below the threshold", () => {
    expect(needsRebalance(1, 1 + 1e-7)).toBe(true);
  });
});

describe("rebalanceBoardOrders", () => {
  it("numbers the lane in its current order", () => {
    const lane = [
      { id: 5, board_order: 0 },
      { id: 6, board_order: 0 },
      { id: 7, board_order: 0.5 },
    ];
    expect(rebalanceBoardOrders(lane)).toEqual([
      { id: 5, board_order: 0 },
      { id: 6, board_order: 1 },
      { id: 7, board_order: 2 },
    ]);
  });
});

describe("sortBoardTodos", () => {
  const card = (over: Partial<Todo>): Todo => ({
    id: 1,
    title: "T",
    description: "",
    done: false,
    status: "todo",
    type: "task",
    tags: [],
    created_at: "2026-01-01T00:00:00.000Z",
    completed_at: null,
    due_date: null,
    category_id: null,
    category_name: null,
    category_color: null,
    board_order: 0,
    recurrence: null,
    ...over,
  });

  it("sorts by board_order, smallest first", () => {
    const sorted = sortBoardTodos([
      card({ id: 1, board_order: 2 }),
      card({ id: 2, board_order: -1 }),
      card({ id: 3, board_order: 0.5 }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual([2, 3, 1]);
  });

  it("falls back to the due date rule when the position is equal", () => {
    const sorted = sortBoardTodos([
      card({ id: 1, title: "Ohne Datum" }),
      card({ id: 2, title: "Spaet", due_date: "2026-12-01" }),
      card({ id: 3, title: "Frueh", due_date: "2026-01-15" }),
    ]);
    expect(sorted.map((t) => t.title)).toEqual(["Frueh", "Spaet", "Ohne Datum"]);
  });

  it("sortiert bei gleichem Platz und gleicher Faelligkeit nach dem Alter", () => {
    // Nach dem Wegfall der Prioritaet ist das Alter der letzte Tie-Breaker.
    const alt = card({ id: 1, created_at: "2026-01-01T00:00:00.000Z" });
    const neu = card({ id: 2, created_at: "2026-02-01T00:00:00.000Z" });
    expect(sortBoardTodos([alt, neu]).map((t) => t.id)).toEqual([2, 1]);
  });

  it("lets a dragged card beat the due date rule", () => {
    const sorted = sortBoardTodos([
      card({ id: 1, title: "Frueh", due_date: "2026-01-15" }),
      card({ id: 2, title: "Hochgezogen", due_date: "2026-12-01", board_order: -1 }),
    ]);
    expect(sorted.map((t) => t.title)).toEqual(["Hochgezogen", "Frueh"]);
  });

  it("does not sort the array it was given", () => {
    const lane = [card({ id: 1, board_order: 2 }), card({ id: 2, board_order: 1 })];
    sortBoardTodos(lane);
    expect(lane.map((t) => t.id)).toEqual([1, 2]);
  });
});

describe("fromCategoryRow", () => {
  const row = {
    id: 1,
    name: "Arbeit",
    color: "#7cc3f7",
    created_at: "2026-09-16T08:00:00.000Z",
  };

  it("nimmt time_kind aus der Zeile", () => {
    expect(fromCategoryRow({ ...row, time_kind: "external" }).time_kind).toBe("external");
  });

  it("faellt auf internal zurueck, wenn die Spalte fehlt", () => {
    expect(fromCategoryRow(row).time_kind).toBe("internal");
  });

  it("faellt auf internal zurueck, wenn der Wert unbekannt ist", () => {
    expect(fromCategoryRow({ ...row, time_kind: "quatsch" }).time_kind).toBe("internal");
  });
});

describe("toTodoType", () => {
  it("nimmt die drei bekannten Werte unveraendert", () => {
    expect(toTodoType("bug")).toBe("bug");
    expect(toTodoType("task")).toBe("task");
    expect(toTodoType("story")).toBe("story");
  });

  it("faellt auf task zurueck", () => {
    // Deckt beides ab: Eintraege aus der Zeit vor der Spalte und Muellwerte.
    expect(toTodoType(undefined)).toBe("task");
    expect(toTodoType(null)).toBe("task");
    expect(toTodoType("")).toBe("task");
    expect(toTodoType("epic")).toBe("task");
    expect(toTodoType("BUG")).toBe("task");
  });

  it("bietet die Typen in fester Reihenfolge mit ihren Beschriftungen an", () => {
    expect(TODO_TYPES).toEqual(["bug", "task", "story"]);
    expect(TODO_TYPE_LABELS).toEqual({ bug: "Bug", task: "Task", story: "Story" });
  });
});

describe("fromRow mit Typ", () => {
  it("uebernimmt den Typ aus der Zeile", () => {
    const row: TodoRow = {
      id: 1,
      title: "Login kaputt",
      done: 0,
      created_at: "2026-09-21T10:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
      type: "bug",
    };
    expect(fromRow(row).type).toBe("bug");
  });

  it("macht eine Zeile ohne Typ zur Aufgabe", () => {
    const row: TodoRow = {
      id: 2,
      title: "Alt",
      done: 0,
      created_at: "2026-09-21T10:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    };
    expect(fromRow(row).type).toBe("task");
  });
});

// Dieselbe Tabelle prueft src-tauri/src/tags.rs. Laeuft eine Seite weg,
// faellt ihr Test -- sonst normalisierten Oberflaeche und MCP verschieden.
const TAG_CASES = JSON.parse(
  readFileSync(new NodeURL("../src-tauri/src/tag_cases.json", import.meta.url), "utf8")
) as { input: string; output: string | null }[];

describe("normalizeTag", () => {
  it.each(TAG_CASES)("normalisiert $input", ({ input, output }) => {
    expect(normalizeTag(input)).toBe(output);
  });
});

// Dieselbe Tabelle prueft src-tauri/src/recurrence.rs -- Oberflaeche und MCP
// muessen dieselbe Folgeaufgabe erzeugen.
const RECURRENCE_CASES = JSON.parse(
  readFileSync(new NodeURL("../src-tauri/src/recurrence_cases.json", import.meta.url), "utf8")
) as {
  due: string | null;
  recurrence: string;
  anchor: number | null;
  today: string;
  next: string | null;
}[];

describe("nextDueDate", () => {
  it.each(RECURRENCE_CASES)(
    "$recurrence ab $due (Anker $anchor) am $today -> $next",
    ({ due, recurrence, anchor, today, next }) => {
      expect(nextDueDate(due, recurrence, today, anchor)).toBe(next);
    }
  );

  it("wandert mit Anker nicht zum Monatsende", () => {
    let due = "2026-01-31";
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      due = nextDueDate(due, "monthly", due, 31) as string;
      seen.push(due);
    }
    expect(seen).toEqual(["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
  });
});

describe("nextRecurrenceAnchor", () => {
  const plain = { due_date: "2026-01-31", recurrence: null };
  const monthly = { due_date: "2026-01-31", recurrence: "monthly" as const };

  it("setzt den Anker, wenn eine Wiederholung gesetzt wird", () => {
    expect(nextRecurrenceAnchor(plain, { recurrence: "monthly" })).toBe(31);
    expect(nextRecurrenceAnchor(plain, { recurrence: "monthly", dueDate: "2026-02-15" })).toBe(15);
  });

  it("folgt einer geaenderten Faelligkeit nur bei wiederkehrenden Aufgaben", () => {
    expect(nextRecurrenceAnchor(monthly, { dueDate: "2026-03-30" })).toBe(30);
    expect(nextRecurrenceAnchor(plain, { dueDate: "2026-03-30" })).toBeUndefined();
  });

  it("leert ihn mit der Wiederholung und laesst ihn sonst stehen", () => {
    expect(nextRecurrenceAnchor(monthly, { recurrence: null })).toBeNull();
    expect(nextRecurrenceAnchor(monthly, {})).toBeUndefined();
  });

  it("liest gespeicherte Werte streng", () => {
    expect(toRecurrenceAnchor(31)).toBe(31);
    expect(toRecurrenceAnchor(0)).toBeNull();
    expect(toRecurrenceAnchor(2.5)).toBeNull();
    expect(toRecurrenceAnchor("5")).toBeNull();
  });
});

describe("toRecurrence", () => {
  it("nimmt die fuenf Werte und macht alles andere einmalig", () => {
    expect(toRecurrence("weekly")).toBe("weekly");
    expect(toRecurrence("weekdays")).toBe("weekdays");
    expect(toRecurrence("hourly")).toBeNull();
    expect(toRecurrence(undefined)).toBeNull();
    expect(toRecurrence(null)).toBeNull();
  });

  it("fromRow liest einen alten Eintrag ohne Spalte als einmalig", () => {
    const row: TodoRow = {
      id: 1,
      title: "Alt",
      done: 0,
      created_at: "2026-01-01T00:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
    };
    expect(fromRow(row).recurrence).toBeNull();
    expect(fromRow({ ...row, recurrence: "monthly" }).recurrence).toBe("monthly");
  });
});

describe("normalizeTags", () => {
  it("normalisiert, entfernt Dubletten und Leeres, sortiert", () => {
    expect(normalizeTags(["Zebra", "  alpha", "ALPHA", " ", "ärger"])).toEqual([
      "alpha",
      "ärger",
      "zebra",
    ]);
  });
});

describe("parseTags", () => {
  it("liest die JSON-Spalte des SQL-Stores", () => {
    expect(parseTags('["b","a"]')).toEqual(["a", "b"]);
  });

  it("liest ein Array aus dem localStorage-Store", () => {
    expect(parseTags(["B", "a"])).toEqual(["a", "b"]);
  });

  it("liefert fuer Fehlendes und Kaputtes ein leeres Array", () => {
    expect(parseTags(undefined)).toEqual([]);
    expect(parseTags("kein json")).toEqual([]);
    expect(parseTags('{"a":1}')).toEqual([]);
    expect(parseTags([1, "ok", null])).toEqual(["ok"]);
  });
});

describe("fromRow tags", () => {
  it("setzt ohne Spalte ein leeres Array", () => {
    const todo = fromRow({
      id: 1, title: "Alt", done: 0, created_at: "2026-01-01T00:00:00.000Z",
      due_date: null, category_id: null, category_name: null, category_color: null,
    });
    expect(todo.tags).toEqual([]);
  });

  it("liest die Spalte", () => {
    const todo = fromRow({
      id: 1, title: "Neu", done: 0, created_at: "2026-01-01T00:00:00.000Z",
      due_date: null, category_id: null, category_name: null, category_color: null,
      tags: '["frontend"]',
    });
    expect(todo.tags).toEqual(["frontend"]);
  });
});

describe("matchesSearch", () => {
  const todo = {
    title: "Login hakt",
    description: "Nach dem **Update** kommt ein Fehler.",
    tags: ["bug", "frontend"],
  };

  it("trifft bei leerer oder nur aus Leerraum bestehender Anfrage alles", () => {
    expect(matchesSearch(todo, "")).toBe(true);
    expect(matchesSearch(todo, "   ")).toBe(true);
  });

  it("sucht im Titel ohne Ruecksicht auf Gross- und Kleinschreibung", () => {
    expect(matchesSearch(todo, "LOGIN")).toBe(true);
    expect(matchesSearch(todo, "hak")).toBe(true);
  });

  it("sucht in der Beschreibung", () => {
    expect(matchesSearch(todo, "update")).toBe(true);
    expect(matchesSearch(todo, "fehler")).toBe(true);
  });

  it("sucht in den Tags, auch als Teilstring", () => {
    expect(matchesSearch(todo, "Bug")).toBe(true);
    expect(matchesSearch(todo, "front")).toBe(true);
  });

  it("sucht die Anfrage als Ganzes, nicht Wort fuer Wort", () => {
    expect(matchesSearch(todo, "  login hakt ")).toBe(true);
    // "a" steckt in "hakt" -- trotzdem kein Treffer, weil "login a" nirgends steht.
    expect(matchesSearch(todo, "login a")).toBe(false);
    expect(matchesSearch(todo, "login bug")).toBe(false);
  });

  it("trifft nicht, wenn das Wort nirgends steht", () => {
    expect(matchesSearch(todo, "backend")).toBe(false);
    expect(matchesSearch({ title: "x", description: "", tags: [] }, "y")).toBe(false);
  });

  it("faltet Umlaute wie die Anzeige", () => {
    expect(matchesSearch({ title: "Ärzte anrufen", description: "", tags: [] }, "ärzte")).toBe(true);
  });
});

describe("Faelligkeit", () => {
  it("formt den lokalen Kalendertag wie due_date", () => {
    expect(todayStr(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });

  it("unterscheidet heute, ueberfaellig und kuenftig", () => {
    const today = "2026-11-30";
    expect(isDueToday("2026-11-30", today)).toBe(true);
    expect(isOverdue("2026-11-29", today)).toBe(true);
    expect(isOverdue("2026-11-30", today)).toBe(false);
    expect(isDueUpcoming("2026-12-01", today)).toBe(true);
    expect(isDueToday(null, today) || isOverdue(null, today) || isDueUpcoming(null, today)).toBe(false);
  });
});

// Dieselbe Tabelle prueft src-tauri/src/mcp/store.rs -- dort gegen den
// SQL-Ausdruck aus completed_at.sql in einer echten SQLite. Laeuft eine Seite
// weg, faellt ihr Test.
type CompletedCase = {
  before: TodoStatus;
  before_completed_at: string | null;
  after: TodoStatus;
  expected: "now" | "unchanged" | null;
};
const COMPLETED_CASES = JSON.parse(
  readFileSync(new NodeURL("../src-tauri/src/completed_cases.json", import.meta.url), "utf8")
) as CompletedCase[];

describe("nextCompletedAt", () => {
  const NOW = "2026-11-30T13:05:00.000Z";

  it.each(COMPLETED_CASES)(
    "$before ($before_completed_at) -> $after ergibt $expected",
    ({ before, before_completed_at, after, expected }) => {
      const result = nextCompletedAt({ status: before, completed_at: before_completed_at }, after, NOW);
      const want = expected === "now" ? NOW : expected === "unchanged" ? before_completed_at : null;
      expect(result).toBe(want);
    }
  );

  it("deckt jeden Status als Ziel ab", () => {
    const targets = new Set(COMPLETED_CASES.map((c) => c.after));
    expect([...targets].sort()).toEqual(["done", "in_progress", "todo", "waiting"]);
  });
});

describe("fromRow mit completed_at", () => {
  const base: TodoRow = {
    id: 1,
    title: "x",
    done: 1,
    status: "done",
    created_at: "2026-11-01T10:00:00.000Z",
    due_date: null,
    category_id: null,
    category_name: null,
    category_color: null,
  };

  it("setzt null fuer Eintraege aus der Zeit vor der Spalte", () => {
    expect(fromRow(base).completed_at).toBeNull();
  });

  it("uebernimmt einen gesetzten Zeitpunkt", () => {
    expect(fromRow({ ...base, completed_at: "2026-11-30T13:05:00.000Z" }).completed_at).toBe(
      "2026-11-30T13:05:00.000Z"
    );
  });
});

describe("completedDayKey", () => {
  it("liefert den lokalen Kalendertag", () => {
    // Aus lokalen Bestandteilen gebaut, damit der Test in jeder Zeitzone gilt.
    const lateEvening = new Date(2026, 10, 30, 23, 30).toISOString();
    expect(completedDayKey(lateEvening)).toBe("2026-11-30");
    const earlyMorning = new Date(2026, 11, 1, 0, 15).toISOString();
    expect(completedDayKey(earlyMorning)).toBe("2026-12-01");
  });

  it("liefert null ohne Zeitpunkt oder bei Unlesbarem", () => {
    expect(completedDayKey(null)).toBeNull();
    expect(completedDayKey("")).toBeNull();
    expect(completedDayKey("gestern")).toBeNull();
  });
});

describe("formatCompletedAt", () => {
  it("schreibt Datum und Uhrzeit in lokaler Zeit", () => {
    expect(formatCompletedAt(new Date(2026, 10, 3, 9, 5).toISOString())).toBe("03.11.2026, 09:05");
  });

  it("liefert null ohne Zeitpunkt", () => {
    expect(formatCompletedAt(null)).toBeNull();
    expect(formatCompletedAt("kaputt")).toBeNull();
  });
});

describe("isVisibleOnBoard", () => {
  const today = "2026-11-30";
  // Lokale Zeitpunkte, damit der Test in jeder Zeitzone gilt.
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();

  it("zeigt nicht erledigte Aufgaben immer", () => {
    for (const status of ["waiting", "todo", "in_progress"] as const) {
      expect(isVisibleOnBoard({ status, completed_at: null }, today)).toBe(true);
    }
  });

  it("zeigt Erledigtes der letzten sieben Kalendertage, heute eingeschlossen", () => {
    expect(BOARD_DONE_DAYS).toBe(7);
    expect(isVisibleOnBoard({ status: "done", completed_at: at(2026, 11, 30, 8) }, today)).toBe(true);
    expect(isVisibleOnBoard({ status: "done", completed_at: at(2026, 11, 24, 0) }, today)).toBe(true);
    expect(isVisibleOnBoard({ status: "done", completed_at: at(2026, 11, 23, 23) }, today)).toBe(false);
  });

  it("rechnet ueber den Monatswechsel", () => {
    expect(isVisibleOnBoard({ status: "done", completed_at: at(2026, 11, 26) }, "2026-12-02")).toBe(true);
    expect(isVisibleOnBoard({ status: "done", completed_at: at(2026, 11, 25) }, "2026-12-02")).toBe(false);
  });

  it("blendet Erledigtes ohne Zeitpunkt aus", () => {
    expect(isVisibleOnBoard({ status: "done", completed_at: null }, today)).toBe(false);
    expect(isVisibleOnBoard({ status: "done", completed_at: "kaputt" }, today)).toBe(false);
  });
});

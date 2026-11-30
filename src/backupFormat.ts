// Das Dateiformat von Export und Import: Aufbau, Serialisierung und die
// Pruefung einer eingelesenen Datei. Rein, ohne Speicher -- die Stores liefern
// und nehmen `BackupData`, diese Datei entscheidet, was eine gueltige Datei ist.
//
// Wer eine Spalte hinzufuegt, zieht sie hier mit (siehe AGENTS.md): im Typ, in
// `parseBackup` als *optionales* Feld mit dem Vorgabewert der Spalte (sonst ist
// jede bisherige Datei unlesbar), in beiden Stores und im Rust-Command
// `import_backup` (src-tauri/src/restore.rs).

import {
  Recurrence,
  RECURRENCES,
  TimeKind,
  TodoStatus,
  TodoType,
  TIME_KINDS,
  TODO_TYPES,
  canonicalCategoryName,
  categoryNameKey,
  normalizeTag,
  normalizeTags,
  toRecurrenceAnchor,
} from "./types";
import { MAX_TARGET_SLOTS, SLOTS_PER_DAY } from "./timeSlots";

/** Kennung im Feld `format`; eine andere Datei ist keine Sicherung dieser App. */
export const BACKUP_FORMAT = "todolist-backup";

/**
 * Steigt nur bei einem Bruch. Neue Felder sind kein Bruch: unbekannte Felder
 * werden ignoriert, fehlende neue Felder bekommen ihren Vorgabewert.
 */
export const BACKUP_FORMAT_VERSION = 1;

const STATUSES: readonly TodoStatus[] = ["waiting", "todo", "in_progress", "done"];

export interface BackupCategory {
  id: number;
  name: string;
  color: string;
  created_at: string;
  time_kind: TimeKind;
}

/**
 * Eine Aufgabe in der Datei. Ohne `done` (folgt aus `status`) und ohne
 * `category_name`/`category_color` (folgen aus der Kategorie).
 */
export interface BackupTodo {
  id: number;
  title: string;
  description: string;
  status: TodoStatus;
  type: TodoType;
  tags: string[];
  created_at: string;
  due_date: string | null;
  category_id: number | null;
  board_order: number;
  /** Gesetzt heisst: liegt im Papierkorb, seit diesem Zeitpunkt. */
  deleted_at: string | null;
  /** Wann die Aufgabe zuletzt nach "done" ging (UTC-ISO), sonst null. */
  completed_at: string | null;
  /** Wiederholung; nur zusammen mit `due_date`. */
  recurrence: Recurrence | null;
  /** Ankertag 1-31 einer Wiederholung; null heisst "Tag der Faelligkeit". */
  recurrence_anchor: number | null;
}

export interface BackupTimeSlot {
  date: string;
  slot: number;
  /** Darf auf eine geloeschte Kategorie zeigen -- das Datenmodell erlaubt das. */
  category_id: number;
  note: string;
  /** Die Aufgabe, auf die gebucht wurde. Darf auf eine geloeschte zeigen --
   *  eine Buchung ueberlebt ihre Aufgabe, wie in der Datenbank. */
  todo_id: number | null;
}

export interface BackupTimeSettings {
  target_slots_per_day: number;
  show_weekend: boolean;
}

/** Was die Stores liefern und nehmen: alle Daten, ohne Kopf. */
export interface BackupData {
  categories: BackupCategory[];
  todos: BackupTodo[];
  time_slots: BackupTimeSlot[];
  time_settings: BackupTimeSettings;
}

/** Die Datei: die Daten mit Kopf. */
export interface BackupFile extends BackupData {
  format: typeof BACKUP_FORMAT;
  format_version: number;
  app_version: string;
  exported_at: string;
}

/** Meldung fuer die Nutzerin; die Oberflaeche zeigt `message` unveraendert. */
export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupFormatError";
  }
}

export function buildBackupFile(data: BackupData, appVersion: string, now: Date): BackupFile {
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    app_version: appVersion,
    exported_at: now.toISOString(),
    ...data,
  };
}

/** Eingerueckt: die Datei soll sich zur Not auch von Hand lesen lassen. */
export function serializeBackup(file: BackupFile): string {
  return JSON.stringify(file, null, 2) + "\n";
}

/** Ortszeit, wie die Tagesgrenze der Zeiterfassung. */
export function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Ortszeit mit Sekunden, fuer den Namen der Sicherung vor einem Import. */
export function localStampKey(date: Date): string {
  const h = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  const s = String(date.getSeconds()).padStart(2, "0");
  return `${localDateKey(date)}-${h}${min}${s}`;
}

export function exportFileName(now: Date): string {
  return `todolist-export-${localDateKey(now)}.json`;
}

/** Wie viel eine Datei enthaelt -- fuer die Bestaetigung vor dem Import. */
export function summarizeBackup(data: BackupData): {
  todos: number;
  trashed: number;
  categories: number;
  timeSlots: number;
} {
  const trashed = data.todos.filter((t) => t.deleted_at !== null).length;
  return {
    todos: data.todos.length - trashed,
    trashed,
    categories: data.categories.length,
    timeSlots: data.time_slots.length,
  };
}

// ── Pruefung ─────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new BackupFormatError(message);
}

function isObject(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function quoted(value: unknown): string {
  return typeof value === "string" ? `"${value}"` : JSON.stringify(value) ?? String(value);
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` und ein Tag, den es gibt -- ohne Date-Parser, der still verschiebt. */
function isDateKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** Liest Felder eines Objekts mit Ortsangabe fuer die Meldung. */
class Fields {
  constructor(
    private readonly obj: Obj,
    private readonly where: string
  ) {}

  private value(key: string): unknown {
    return this.obj[key];
  }

  id(key: string): number {
    const v = this.value(key);
    if (typeof v !== "number" || !Number.isSafeInteger(v)) {
      fail(`${this.where}: "${key}" muss eine ganze Zahl sein, ist aber ${quoted(v)}.`);
    }
    return v;
  }

  optionalId(key: string): number | null {
    const v = this.value(key);
    return v === undefined || v === null ? null : this.id(key);
  }

  text(key: string): string {
    const v = this.value(key);
    if (typeof v !== "string") {
      fail(`${this.where}: "${key}" muss ein Text sein, ist aber ${quoted(v)}.`);
    }
    return v;
  }

  optionalText(key: string, fallback: string): string {
    return this.value(key) === undefined ? fallback : this.text(key);
  }

  nullableText(key: string): string | null {
    const v = this.value(key);
    return v === undefined || v === null ? null : this.text(key);
  }

  number(key: string, fallback: number): number {
    const v = this.value(key);
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      fail(`${this.where}: "${key}" muss eine Zahl sein, ist aber ${quoted(v)}.`);
    }
    return v;
  }

  oneOf<T extends string>(key: string, allowed: readonly T[], fallback: T | undefined): T {
    const v = this.value(key);
    if (v === undefined && fallback !== undefined) return fallback;
    if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
      fail(
        `${this.where}: "${key}" ist ${quoted(v)}; erlaubt sind ${allowed.join(", ")}.`
      );
    }
    return v as T;
  }
}

function list(root: Obj, key: string, label: string): unknown[] {
  const v = root[key];
  if (!Array.isArray(v)) fail(`Der Abschnitt "${key}" (${label}) fehlt oder ist keine Liste.`);
  return v;
}

function entry(value: unknown, where: string): Fields {
  if (!isObject(value)) fail(`${where} ist kein Objekt.`);
  return new Fields(value, where);
}

function parseCategories(root: Obj): BackupCategory[] {
  const ids = new Set<number>();
  const keys = new Map<string, string>();
  return list(root, "categories", "Kategorien").map((raw, index) => {
    const where = `Kategorie ${index + 1}`;
    const f = entry(raw, where);
    const id = f.id("id");
    if (ids.has(id)) fail(`${where}: die Id ${id} kommt mehrfach vor.`);
    ids.add(id);
    const name = canonicalCategoryName(f.text("name"));
    if (name === "") fail(`${where}: der Name ist leer.`);
    const key = categoryNameKey(name);
    const twin = keys.get(key);
    if (twin !== undefined) {
      fail(`${where}: die Kategorie "${name}" gibt es schon als "${twin}".`);
    }
    keys.set(key, name);
    return {
      id,
      name,
      color: f.text("color"),
      created_at: f.text("created_at"),
      time_kind: f.oneOf("time_kind", TIME_KINDS, "internal"),
    };
  });
}

function parseTagList(raw: unknown, where: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`${where}: "tags" muss eine Liste sein.`);
  for (const tag of raw) {
    if (typeof tag !== "string") fail(`${where}: das Tag ${quoted(tag)} ist kein Text.`);
    if (normalizeTag(tag) === null) {
      fail(`${where}: ${quoted(tag)} ist kein gültiges Tag (leer oder länger als 40 Zeichen).`);
    }
  }
  return normalizeTags(raw as string[]);
}

function parseTodos(root: Obj, categoryIds: Set<number>): BackupTodo[] {
  const ids = new Set<number>();
  return list(root, "todos", "Aufgaben").map((raw, index) => {
    const where = `Aufgabe ${index + 1}`;
    const f = entry(raw, where);
    const id = f.id("id");
    if (ids.has(id)) fail(`${where}: die Id ${id} kommt mehrfach vor.`);
    ids.add(id);
    const due_date = f.nullableText("due_date");
    if (due_date !== null && !isDateKey(due_date)) {
      fail(`${where}: Fälligkeit ${quoted(due_date)} ist kein Datum im Format JJJJ-MM-TT.`);
    }
    // Neue Felder sind optional (Vorgabe null), damit Exporte aus 0.22
    // lesbar bleiben. Anders als `toRecurrence` kein stilles null fuer einen
    // unbekannten Wert.
    const recurrence =
      (raw as Obj).recurrence === undefined || (raw as Obj).recurrence === null
        ? null
        : f.oneOf("recurrence", RECURRENCES, undefined);
    if (recurrence !== null && due_date === null) {
      fail(`${where}: eine wiederkehrende Aufgabe braucht eine Fälligkeit.`);
    }
    // Ankertag: optional wie recurrence, sonst eine ganze Zahl 1-31.
    const rawAnchor = (raw as Obj).recurrence_anchor;
    const recurrence_anchor =
      rawAnchor === undefined || rawAnchor === null ? null : toRecurrenceAnchor(rawAnchor);
    if (rawAnchor !== undefined && rawAnchor !== null && recurrence_anchor === null) {
      fail(`${where}: "recurrence_anchor" muss ein Tag zwischen 1 und 31 sein.`);
    }
    const category_id = f.optionalId("category_id");
    if (category_id !== null && !categoryIds.has(category_id)) {
      fail(`${where}: verweist auf die Kategorie ${category_id}, die in der Datei fehlt.`);
    }
    return {
      id,
      title: f.text("title"),
      description: f.optionalText("description", ""),
      status: f.oneOf("status", STATUSES, undefined),
      type: f.oneOf("type", TODO_TYPES, "task"),
      tags: parseTagList((raw as Obj).tags, where),
      created_at: f.text("created_at"),
      due_date,
      category_id,
      board_order: f.number("board_order", 0),
      deleted_at: f.nullableText("deleted_at"),
      completed_at: f.nullableText("completed_at"),
      recurrence,
      recurrence_anchor,
    };
  });
}

function parseTimeSlots(root: Obj): BackupTimeSlot[] {
  const seen = new Set<string>();
  return list(root, "time_slots", "Zeitbuchungen").map((raw, index) => {
    const where = `Zeitbuchung ${index + 1}`;
    const f = entry(raw, where);
    const date = f.text("date");
    if (!isDateKey(date)) fail(`${where}: ${quoted(date)} ist kein Datum im Format JJJJ-MM-TT.`);
    const slot = f.id("slot");
    if (slot < 0 || slot >= SLOTS_PER_DAY) {
      fail(`${where}: Viertelstunde ${slot} liegt nicht zwischen 0 und ${SLOTS_PER_DAY - 1}.`);
    }
    const key = `${date}#${slot}`;
    if (seen.has(key)) fail(`${where}: ${date}, Viertelstunde ${slot} ist doppelt gebucht.`);
    seen.add(key);
    return {
      date,
      slot,
      category_id: f.id("category_id"),
      note: f.optionalText("note", ""),
      todo_id: f.optionalId("todo_id"),
    };
  });
}

function parseTimeSettings(root: Obj): BackupTimeSettings {
  const raw = root.time_settings;
  if (raw === undefined) return { target_slots_per_day: 32, show_weekend: false };
  const f = entry(raw, "Die Zeit-Einstellungen");
  const target = f.number("target_slots_per_day", 32);
  // Ablehnen statt `clampTarget`: der Import-Command in Rust lehnt dasselbe ab,
  // und eine still gekappte Sollzeit faellt niemandem auf.
  if (!Number.isInteger(target) || target < 0 || target > MAX_TARGET_SLOTS) {
    fail(
      `Die Zeit-Einstellungen: Sollzeit ${target} ist keine ganze Zahl zwischen 0 und ` +
        `${MAX_TARGET_SLOTS} Viertelstunden.`
    );
  }
  const weekend = (raw as Obj).show_weekend;
  if (weekend !== undefined && typeof weekend !== "boolean") {
    fail(`Die Zeit-Einstellungen: "show_weekend" muss true oder false sein.`);
  }
  return { target_slots_per_day: target, show_weekend: weekend === true };
}

/**
 * Prueft eine eingelesene Datei vollstaendig und liefert die bereinigten Daten.
 * Wirft `BackupFormatError` beim ersten Fehler -- es wird nie ein Teil
 * uebernommen. Unbekannte Felder werden ignoriert.
 */
export function parseBackup(text: string): BackupData {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    fail("Die Datei ist kein gültiges JSON.");
  }
  if (!isObject(root) || root.format !== BACKUP_FORMAT) {
    fail("Die Datei ist keine Datensicherung dieser App.");
  }
  const version = root.format_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    fail("Die Datei nennt keine gültige Formatversion.");
  }
  if (version > BACKUP_FORMAT_VERSION) {
    fail(
      `Die Datei stammt aus einer neueren Version der App (Format ${version}). ` +
        `Bitte zuerst die App aktualisieren.`
    );
  }
  const categories = parseCategories(root);
  const todos = parseTodos(root, new Set(categories.map((c) => c.id)));
  return {
    categories,
    todos,
    time_slots: parseTimeSlots(root),
    time_settings: parseTimeSettings(root),
  };
}

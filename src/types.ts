/** "waiting" heisst: blockiert, wartet auf jemand anderen -- offen, aber nicht
 *  in Arbeit. Zaehlt wie "todo" und "in_progress" als nicht erledigt. */
export type TodoStatus = "waiting" | "todo" | "in_progress" | "done";

/**
 * Was fuer eine Art Arbeit eine Aufgabe ist -- unabhaengig von ihrer Kategorie.
 * Drei feste Werte, kein Stammdatum: waere der Typ frei definierbar, waere er
 * eine zweite Kategorie.
 */
export type TodoType = "bug" | "task" | "story";

/** Die Typen in der Reihenfolge, in der die Oberflaeche sie anbietet: nach
 *  Dringlichkeit, nicht mit der Vorgabe zuerst -- ein Fehler steht oben. */
export const TODO_TYPES: TodoType[] = ["bug", "task", "story"];

/** Beschriftungen der Typen fuer die Oberflaeche. */
export const TODO_TYPE_LABELS: Record<TodoType, string> = {
  bug: "Bug",
  task: "Task",
  story: "Story",
};

/**
 * Liest einen gespeicherten Wert als Typ, mit "task" als Rueckfall.
 *
 * Gebaut wie `toTimeKind`: der Rueckfall trifft zwei Faelle zugleich --
 * Eintraege aus der Zeit vor der Spalte (localStorage-Speicher) und Werte, die
 * nicht zu den drei bekannten gehoeren. "task" ist die Vorgabe, weil die
 * grosse Mehrheit der Aufgaben weder Fehler noch Anforderung ist.
 */
export function toTodoType(value: string | null | undefined): TodoType {
  return value === "bug" || value === "story" ? value : "task";
}

/**
 * Wie oft sich eine Aufgabe wiederholt. Fuenf feste Werte, kein freies
 * Intervall; `null` am Todo heisst "einmalig". Was beim Erledigen passiert,
 * steht bei `nextDueDate` und in storeTypes.ts.
 */
export type Recurrence = "daily" | "weekdays" | "weekly" | "monthly" | "yearly";

/** Die Wiederholungen in der Reihenfolge, in der die Oberflaeche sie anbietet. */
export const RECURRENCES: Recurrence[] = ["daily", "weekdays", "weekly", "monthly", "yearly"];

/** Beschriftungen fuer die Auswahl im Detailfenster. */
export const RECURRENCE_LABELS: Record<Recurrence, string> = {
  daily: "Täglich",
  weekdays: "Werktags",
  weekly: "Wöchentlich",
  monthly: "Monatlich",
  yearly: "Jährlich",
};

/**
 * Liest einen gespeicherten Wert als Wiederholung. Anders als `toTodoType`
 * faellt Unbekanntes nicht auf eine Vorgabe, sondern auf `null` (einmalig):
 * eine erfundene Wiederholung wuerde beim Erledigen Aufgaben erzeugen, die
 * niemand bestellt hat. Trifft auch Eintraege aus der Zeit vor der Spalte.
 */
export function toRecurrence(value: unknown): Recurrence | null {
  return typeof value === "string" && (RECURRENCES as string[]).includes(value)
    ? (value as Recurrence)
    : null;
}

interface CivilDate {
  y: number;
  m: number;
  d: number;
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Tage im Monat `m` (1-12). Ganzzahlig statt ueber Date.UTC, das die Jahre
 *  0-99 als 1900-1999 liest. */
function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/** "2026-11-30" streng gelesen: falsches Format oder ein 30. Februar ist `null`. */
function parseDateKey(key: string): CivilDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function formatDateKey({ y, m, d }: CivilDate): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Tage seit 1970-01-01 (Howard Hinnant, `days_from_civil`) -- dieselbe
 *  Ganzzahl-Rechnung wie in src-tauri/src/recurrence.rs. */
function daysFromCivil({ y, m, d }: CivilDate): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): CivilDate {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

function addCivilDays(date: CivilDate, days: number): CivilDate {
  return civilFromDays(daysFromCivil(date) + days);
}

/** 0 = Sonntag ... 6 = Samstag, wie `Date.getDay` -- der 1.1.1970 war ein Donnerstag. */
function weekdayOf(date: CivilDate): number {
  return (((daysFromCivil(date) + 4) % 7) + 7) % 7;
}

/** Monate weiter; der Tag ist der Ankertag, geklemmt auf den Zielmonat. */
function addCivilMonths(date: CivilDate, months: number, anchor: number): CivilDate {
  const index = date.y * 12 + (date.m - 1) + months;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  return { y, m, d: Math.min(anchor, daysInMonth(y, m)) };
}

function stepRecurrence(date: CivilDate, recurrence: Recurrence, anchor: number): CivilDate {
  switch (recurrence) {
    case "daily":
      return addCivilDays(date, 1);
    case "weekdays": {
      let next = addCivilDays(date, 1);
      while (weekdayOf(next) === 0 || weekdayOf(next) === 6) next = addCivilDays(next, 1);
      return next;
    }
    case "weekly":
      return addCivilDays(date, 7);
    case "monthly":
      return addCivilMonths(date, 1, anchor);
    case "yearly":
      return addCivilMonths(date, 12, anchor);
  }
}

/**
 * Liest einen gespeicherten Ankertag: eine ganze Zahl 1-31, sonst `null`
 * (Altbestand ohne Spalte, kaputter Wert). `null` heisst beim Rechnen: der
 * Tag der aktuellen Faelligkeit.
 */
export function toRecurrenceAnchor(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 31
    ? value
    : null;
}

/** Der Ankertag zu einer Faelligkeit: ihr Tag im Monat, `null` ohne (gueltige) Faelligkeit. */
export function anchorOf(due: string | null): number | null {
  return due === null ? null : parseDateKey(due)?.d ?? null;
}

/**
 * Der Ankertag nach einer Aenderung -- die eine Regel, wann er neu gesetzt
 * wird: wenn eine Wiederholung gesetzt wird und wenn sich die Faelligkeit
 * einer (danach) wiederkehrenden Aufgabe aendert, jeweils auf den Tag der
 * Faelligkeit; wird die Wiederholung geleert, ist er `null`. `undefined`
 * heisst: bleibt, wie er ist. Gespiegelt im SQL-Store (`updateTodoFields`)
 * und im MCP-Store (`update_todo_reporting`).
 */
export function nextRecurrenceAnchor(
  before: { due_date: string | null; recurrence: Recurrence | null },
  patch: { dueDate?: string | null; recurrence?: Recurrence | null }
): number | null | undefined {
  if (patch.recurrence === null) return null;
  const recurring = patch.recurrence !== undefined ? patch.recurrence : before.recurrence;
  if (recurring === null) return undefined;
  if (patch.recurrence === undefined && patch.dueDate === undefined) return undefined;
  return anchorOf(patch.dueDate !== undefined ? patch.dueDate : before.due_date);
}

/** Obergrenze fuer das Weiterschalten -- ein taeglicher Termin aus dem Jahr
 *  1900 laeuft sonst lange, ein kaputter Wert nie ins Ziel. */
const MAX_RECURRENCE_STEPS = 100_000;

/**
 * Die Faelligkeit der Folgeaufgabe, wenn eine wiederkehrende Aufgabe erledigt
 * wird. Die eine Regel dafuer; `recurrence::next_due_date` in Rust (MCP und der
 * Tauri-Command `complete_todo`) prueft sich gegen dieselbe Tabelle
 * `src-tauri/src/recurrence_cases.json`.
 *
 * Vom bisherigen Termin aus wird mindestens einmal um ein Intervall
 * weitergeschaltet und dann so lange, bis der Termin nicht mehr vor `today`
 * liegt -- verpasste Termine werden nicht nachgeholt. Ohne bisherigen Termin
 * zaehlt `today`. `monthly` und `yearly` landen auf dem Ankertag, geklemmt auf
 * den Zielmonat (31.01. -> 28.02. -> 31.03.; 29.02.2028 -> 28.02.2029 -> ...
 * -> 29.02.2032). Ohne gueltigen Anker gilt der Tag des bisherigen Termins.
 * `null`, wenn ein Datum kaputt oder die Wiederholung unbekannt ist -- dann
 * entsteht keine Folgeaufgabe, und die erledigte verliert ihre Wiederholung.
 */
export function nextDueDate(
  due: string | null,
  recurrence: string,
  today: string,
  anchor: number | null = null
): string | null {
  const rule = toRecurrence(recurrence);
  const now = parseDateKey(today);
  const start = due === null ? now : parseDateKey(due);
  if (rule === null || now === null || start === null) return null;
  const day = toRecurrenceAnchor(anchor) ?? start.d;
  const todayKey = formatDateKey(now);
  let next = stepRecurrence(start, rule, day);
  for (let i = 0; formatDateKey(next) < todayKey; i++) {
    if (i >= MAX_RECURRENCE_STEPS) return null;
    next = stepRecurrence(next, rule, day);
  }
  return formatDateKey(next);
}

export interface Todo {
  id: number;
  title: string;
  /** Frei formulierter Text zur Aufgabe; leerer String heisst "keine Beschreibung". */
  description: string;
  done: boolean;
  status: TodoStatus;
  type: TodoType;
  /** Freie Schlagworte, immer normalisiert (`normalizeTag`) und sortiert.
   *  Leeres Array heisst "keine Tags". */
  tags: string[];
  created_at: string;
  /** Wann die Aufgabe erledigt wurde, UTC-ISO wie `created_at`. `null` heisst
   *  offen -- oder erledigt, bevor es diese Spalte gab (Zeitpunkt unbekannt).
   *  Gepflegt ueber `nextCompletedAt`, nie von Hand. */
  completed_at: string | null;
  due_date: string | null;
  category_id: number | null;
  category_name: string | null;
  category_color: string | null;
  /** Platz der Karte in ihrer Brett-Spalte; kleiner Wert heisst weiter oben.
   *  0 heisst "noch nie gezogen" -- alle unberuehrten Karten teilen sich den
   *  Wert und sortieren sich untereinander nach der Faelligkeitsregel. */
  board_order: number;
  /** Wie oft sich die Aufgabe wiederholt; `null` heisst einmalig. Setzt eine
   *  Faelligkeit voraus (Oberflaeche und MCP-Grenze sorgen dafuer). */
  recurrence: Recurrence | null;
}

export interface TodoRow {
  id: number;
  title: string;
  /** Optional, weil der localStorage-Speicher Eintraege aus der Zeit vor
   *  dieser Spalte liefert; `fromRow` setzt dann den leeren String. */
  description?: string;
  done: number;
  created_at: string;
  due_date: string | null;
  category_id: number | null;
  category_name: string | null;
  category_color: string | null;
  status?: TodoStatus;
  /** Optional, weil der localStorage-Speicher Eintraege aus der Zeit vor
   *  dieser Spalte liefert; `toTodoType` setzt dann "task". */
  type?: string;
  /** Der SQL-Store liefert die Tags als JSON-Text (json_group_array), der
   *  localStorage-Store als Array; Eintraege aus der Zeit davor gar nicht.
   *  `parseTags` nimmt alle drei. */
  tags?: string | string[];
  board_order?: number;
  /** Optional, weil der localStorage-Speicher Eintraege aus der Zeit vor
   *  dieser Spalte liefert; `fromRow` setzt dann `null`. */
  completed_at?: string | null;
  /** Optional, weil der localStorage-Speicher Eintraege aus der Zeit vor
   *  dieser Spalte liefert; `toRecurrence` setzt dann `null`. */
  recurrence?: string | null;
}

/**
 * Der neue Wert von `completed_at`, wenn eine Aufgabe in `next` wechselt.
 *
 * - nicht erledigt -> erledigt: `now`
 * - erledigt -> erledigt: unveraendert -- ein erneutes Setzen verschiebt den
 *   Zeitpunkt nicht, und eine vor der Spalte erledigte Aufgabe (`null`) bekommt
 *   keinen geratenen
 * - alles -> nicht erledigt: `null` (wieder geoeffnet)
 *
 * `now` kommt vom Aufrufer (UTC-ISO wie `created_at`), damit die Regel ohne Uhr
 * testbar bleibt. Dieselbe Regel steht als SQL in
 * `src-tauri/src/completed_at.sql`; beide pruefen sich gegen
 * `src-tauri/src/completed_cases.json`.
 */
export function nextCompletedAt(
  before: { status: TodoStatus; completed_at: string | null },
  next: TodoStatus,
  now: string
): string | null {
  if (next !== "done") return null;
  return before.status === "done" ? before.completed_at : now;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Der lokale Kalendertag ("2026-11-30") eines `completed_at`. Lokal und nicht
 * UTC: eine um 23:30 abgehakte Aufgabe gehoert zu diesem Tag. Dieselbe
 * Auslegung wie `date(completed_at, 'localtime')` im MCP-Filter. `null` fuer
 * `null` und fuer einen Wert, der sich nicht als Zeitpunkt lesen laesst.
 */
export function completedDayKey(completedAt: string | null): string | null {
  if (!completedAt) return null;
  const date = new Date(completedAt);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** "30.11.2026, 14:05" in lokaler Zeit; `null`, wenn kein Zeitpunkt da ist. */
export function formatCompletedAt(completedAt: string | null): string | null {
  if (!completedAt) return null;
  const date = new Date(completedAt);
  if (Number.isNaN(date.getTime())) return null;
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}.${date.getFullYear()}, ${pad2(
    date.getHours()
  )}:${pad2(date.getMinutes())}`;
}

export function fromRow(row: TodoRow): Todo {
  const status = row.status ?? (row.done === 1 ? "done" : "todo");
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? "",
    done: status === "done",
    status,
    type: toTodoType(row.type),
    tags: parseTags(row.tags),
    created_at: row.created_at,
    completed_at: row.completed_at ?? null,
    due_date: row.due_date,
    category_id: row.category_id,
    category_name: row.category_name,
    category_color: row.category_color,
    board_order: row.board_order ?? 0,
    recurrence: toRecurrence(row.recurrence),
  };
}

/**
 * Was eine Kategorie fuer die Zeiterfassung bedeutet.
 *
 * "none" ist keine Arbeitszeit (Pause, Privat) und zaehlt nie gegen das Soll;
 * "internal" und "external" sind beide Arbeitszeit und trennen nur, wie sie
 * gebucht wird. Ein Feld statt zweier Flags, damit es die Kombination
 * "keine Arbeitszeit, extern abgerechnet" gar nicht erst gibt.
 */
export type TimeKind = "none" | "internal" | "external";

/** Die Zeitarten in der Reihenfolge, in der die Oberflaeche sie anbietet. */
export const TIME_KINDS: TimeKind[] = ["none", "internal", "external"];

/** Deutsche Beschriftungen der Zeitarten fuer die Oberflaeche. */
export const TIME_KIND_LABELS: Record<TimeKind, string> = {
  none: "Keine",
  internal: "Intern",
  external: "Extern",
};

/**
 * Liest einen gespeicherten Wert als Zeitart, mit "internal" als Rueckfall.
 *
 * Der Rueckfall trifft zwei Faelle zugleich: Eintraege aus der Zeit vor der
 * Spalte (localStorage-Speicher) und Werte, die nicht zu den drei bekannten
 * gehoeren. Beide werden Arbeitszeit, weil das die grosse Mehrheit trifft und
 * eine stillschweigend aus dem Soll fallende Buchung der teurere Irrtum waere.
 */
export function toTimeKind(value: string | null | undefined): TimeKind {
  return value === "none" || value === "external" ? value : "internal";
}

export interface Category {
  id: number;
  name: string;
  color: string;
  created_at: string;
  time_kind: TimeKind;
}

export interface CategoryRow {
  id: number;
  name: string;
  color: string;
  created_at: string;
  /** Optional und breit getypt, weil der localStorage-Speicher Eintraege aus
   *  der Zeit vor dieser Spalte liefert; `toTimeKind` faengt beides ab. */
  time_kind?: string;
}

export function fromCategoryRow(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    created_at: row.created_at,
    time_kind: toTimeKind(row.time_kind),
  };
}

/**
 * The canonical stored form of a category name: composed (NFC) and trimmed.
 *
 * Applied when a name is written, so the database never holds two spellings of
 * the same word. `categoryNameKey` normalises on the way out too, so names
 * stored before this existed still compare correctly.
 */
export function canonicalCategoryName(name: string): string {
  return name.normalize("NFC").trim();
}

/**
 * Normalises a category name to the key that decides whether two names "are
 * the same" — for both sorting and uniqueness. Composes to NFC, trims
 * whitespace and lowercases with the German locale, so "Ärzte", " ärzte " and
 * "ärzte" all collapse to one key. Both `compareCategoryNames` and the
 * duplicate checks in the stores build on this single definition, so ordering
 * and uniqueness can never disagree about what counts as the same name.
 *
 * The NFC step is not cosmetic: "Ä" can be one codepoint or an "A" followed by
 * a combining diaeresis. The two render identically, so without composing them
 * first the app would happily create two categories a reader cannot tell
 * apart — the same duplicate-category bug the case folding already closes,
 * arriving through a different door.
 */
export function categoryNameKey(name: string): string {
  return canonicalCategoryName(name).toLocaleLowerCase("de");
}

/**
 * Sorts category names the way German readers expect, and identically across
 * both storage backends (localStorage and SQLite).
 *
 * A bare `a.localeCompare(b, "de")` is not enough: WebKitGTK (the engine
 * behind the desktop Tauri build) weighs case at the *primary* collation
 * level, so it groups every uppercase-initial name before every
 * lowercase-initial one ("Ärzte, Sport, ärzte, foo#, xxx") — Node and
 * Chromium weigh case at the tertiary level instead, giving the ordering a
 * German reader actually expects ("ärzte, Ärzte, foo#, Sport, xxx"). Both
 * engines agree that "Ärzte" < "B" and both resolve the "de" locale; the
 * divergence is only in how case is weighted.
 *
 * Comparing the lowercased keys first keeps case out of the primary
 * comparison entirely, so both engines land on the same order; the second
 * `localeCompare` only breaks ties between names that differ solely in case.
 */
export function compareCategoryNames(a: string, b: string): number {
  return categoryNameKey(a).localeCompare(categoryNameKey(b), "de") || a.localeCompare(b, "de");
}

/** Laenger darf ein Tag nach der Normalisierung nicht sein. Dieselbe Grenze
 *  steht als MAX_TAG_CHARS in src-tauri/src/tags.rs. */
export const MAX_TAG_CHARS = 40;

/**
 * Die eine Regel, was ein Tag ist: NFC, getrimmt, kleingeschrieben, jede
 * Folge von Leerraum im Inneren ein "-". Leer oder laenger als
 * MAX_TAG_CHARS heisst: kein Tag (`null`).
 *
 * Leerraum ist hier genau Unicodes White_Space, damit Rust (`char::is_whitespace`)
 * dasselbe sieht: JS' `\s` kennt zusaetzlich U+FEFF (BOM), aber nicht U+0085
 * (NEL). Darum wird U+FEFF vorab ueberall entfernt -- vor dem NFC, damit er
 * keine Zeichenfolge auseinanderhaelt -- und U+0085 zaehlt ausdruecklich als
 * Leerraum.
 *
 * `toLowerCase` statt SQLites `NOCASE`, das nur ASCII faltet -- sonst waeren
 * "Ärzte" und "ärzte" zwei Tags. Die Rust-Seite (`tags::normalize_tag`) prueft
 * sich gegen dieselbe Tabelle `src-tauri/src/tag_cases.json`.
 */
export function normalizeTag(raw: string): string | null {
  const tag = raw
    .replace(/\uFEFF/g, "")
    .normalize("NFC")
    .toLowerCase()
    .split(/[\s\u0085]+/)
    .filter((part) => part !== "")
    .join("-");
  if (tag === "" || [...tag].length > MAX_TAG_CHARS) return null;
  return tag;
}

/** Normalisiert eine Menge Tags: Unbrauchbares faellt weg, Dubletten auch,
 *  sortiert wird wie bei Kategorien. */
export function normalizeTags(raw: readonly string[]): string[] {
  const tags = new Set<string>();
  for (const value of raw) {
    const tag = normalizeTag(value);
    if (tag !== null) tags.add(tag);
  }
  return [...tags].sort(compareCategoryNames);
}

/**
 * Die Tags, die ein getippter Entwurf ergaebe: eingefuegtes "a, b" sind zwei
 * Tags, nicht einer mit Komma. Unbrauchbare Teile (leer, zu lang) fallen weg.
 * Hier und nicht in TagInput.tsx, weil das Detailfenster ihn ebenfalls braucht.
 */
export function draftTags(draft: string): string[] {
  return draft
    .split(",")
    .map(normalizeTag)
    .filter((tag): tag is string => tag !== null);
}

/** Liest Tags aus einer Speicherquelle: JSON-Text, Array oder nichts. */
export function parseTags(value: unknown): string[] {
  let list: unknown = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return normalizeTags(list.filter((item): item is string => typeof item === "string"));
}

export const CATEGORY_COLORS = [
  "#7cc3f7",
  "#efaee6",
  "#ffd43b",
  "#6fcf7f",
  "#e5401a",
  "#b9a4f0",
  "#f9a03f",
  "#7fd8d0",
];

/**
 * Die eine Reihenfolge, in der Kategorien ueberall auftauchen — in den
 * Speichern und in der optimistisch aktualisierten Liste der App.
 *
 * Eigene Funktion, weil ein blankes `a.name.localeCompare(b.name)` an der
 * Oberflaeche genau die Divergenz zurueckholt, die `compareCategoryNames`
 * schliesst: WebKitGTK wuerde die frisch angelegte Kategorie anders einsortieren
 * als der Speicher sie beim naechsten Laden liefert.
 *
 * Sortiert auf einer Kopie: die Aufrufer reichen React-State herein.
 */
export function sortCategories(categories: Category[]): Category[] {
  return categories.slice().sort((a, b) => compareCategoryNames(a.name, b.name));
}

/**
 * Die eine Reihenfolge der Aufgabenliste: neueste zuerst, bei gleichem
 * Zeitpunkt die groessere Id zuerst. Genau das, was `listTodos` laut
 * storeTypes.ts zusichert -- und was die optimistisch aktualisierte Liste in
 * App.tsx einhalten muss, damit eine zurueckgeholte Aufgabe dort landet, wo
 * sie nach einem Neustart auch stuende.
 *
 * Sortiert auf einer Kopie: die Aufrufer reichen React-State herein.
 */
export function sortTodos(todos: Todo[]): Todo[] {
  return todos.slice().sort((a, b) => {
    const dateCmp = b.created_at.localeCompare(a.created_at);
    return dateCmp !== 0 ? dateCmp : b.id - a.id;
  });
}

/**
 * Ab welchem Abstand zweier Nachbarn eine Bruchzahl dazwischen nicht mehr
 * verlaesslich ist. Doubles halten rund fuenfzig Halbierungen an derselben
 * Stelle aus; diese Schwelle greift lange davor.
 */
const BOARD_ORDER_EPSILON = 1e-6;

/**
 * Der Platz, den eine Karte zwischen ihren beiden kuenftigen Nachbarn bekommt.
 * `null` heisst "kein Nachbar auf dieser Seite", also Anfang bzw. Ende der
 * Spalte.
 *
 * Eine Bruchzahl statt einer Durchnummerierung, weil ein Drop genau ein UPDATE
 * ausloesen darf: `tauri-plugin-sql` kennt keine Transaktion ueber mehrere
 * Aufrufe (siehe AGENTS.md), eine halb geschriebene Neunummerierung liesse die
 * Spalte in einem Zustand zurueck, den niemand gewollt hat.
 *
 * Liegen beide Nachbarn zu dicht beieinander, liefert das Ergebnis keine echte
 * Trennung mehr -- dafuer fragt der Aufrufer vorher `needsRebalance`.
 */
export function computeBoardOrder(before: number | null, after: number | null): number {
  if (before === null && after === null) return 0;
  if (before === null) return (after as number) - 1;
  if (after === null) return before + 1;
  return (before + after) / 2;
}

/**
 * Ob zwischen diese beiden Nachbarn keine Bruchzahl mehr passt, die Ziehende
 * als Reihenfolge wahrnehmen. Trifft vor allem den Alltagsfall zweier noch nie
 * gezogener Karten (beide 0) und -- theoretisch -- viele Drops auf dieselbe
 * Stelle. Der Aufrufer verteilt die Spalte dann einmal neu.
 */
export function needsRebalance(before: number | null, after: number | null): boolean {
  if (before === null || after === null) return false;
  return Math.abs(after - before) < BOARD_ORDER_EPSILON;
}

/**
 * Die Spalte neu durchnummeriert, in genau der Reihenfolge, in der sie
 * hereingereicht wurde: 0, 1, 2, ... Der Aufrufer schreibt die Werte
 * anschliessend einzeln.
 */
export function rebalanceBoardOrders<T extends { id: number; board_order: number }>(
  lane: T[]
): { id: number; board_order: number }[] {
  return lane.map((todo, index) => ({ id: todo.id, board_order: index }));
}

/**
 * Die Reihenfolge einer Brett-Spalte: erst der gezogene Platz, dann -- bei
 * Gleichstand -- die Faelligkeit und zuletzt das Alter.
 *
 * Der Tie-Breaker ist kein Beiwerk: solange niemand gezogen hat, stehen alle
 * Karten auf 0, und dann ist er die ganze Sortierung.
 *
 * Sortiert auf einer Kopie: die Aufrufer reichen React-State herein.
 */
export function sortBoardTodos(todos: Todo[]): Todo[] {
  return todos.slice().sort((a, b) => {
    if (a.board_order !== b.board_order) return a.board_order - b.board_order;
    if (a.due_date !== b.due_date) {
      if (!a.due_date) return 1;
      if (!b.due_date) return -1;
      return a.due_date.localeCompare(b.due_date);
    }
    return b.created_at.localeCompare(a.created_at);
  });
}

/**
 * Die Suche von Liste und Brett: trifft, wenn die Anfrage als Ganzes in Titel,
 * Beschreibung oder einem Tag vorkommt -- Teilstring, ohne Ruecksicht auf
 * Gross- und Kleinschreibung, Leerraum an den Raendern zaehlt nicht. Eine
 * leere Anfrage trifft alles.
 *
 * Bewusst keine Zerlegung in Woerter: "Task A" traefe sonst jede Aufgabe mit
 * "Task" im Titel, weil das einzelne "a" ueberall steckt. Kein eigenes `#tag`:
 * dafuer gibt es den Tag-Filter. Begruendung in
 * docs/superpowers/specs/2026-11-30-suche-tastenkuerzel-design.md.
 */
export function matchesSearch(
  todo: Pick<Todo, "title" | "description" | "tags">,
  query: string
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === "") return true;
  return [todo.title, todo.description, ...todo.tags].some((field) =>
    field.toLocaleLowerCase().includes(needle)
  );
}

// --- Faelligkeit ---------------------------------------------------------
//
// Was "heute faellig" und "ueberfaellig" heisst, steht hier und nur hier: die
// Liste, das Brett und die Erinnerung (`dueReminder.ts`) fragen dieselben
// Funktionen. `today` ist ein Parameter, damit Tests und die Erinnerung einen
// festen Tag hineinreichen koennen; die Vorgabe ist der lokale Kalendertag.

/** Der Kalendertag von `date` in Ortszeit als `YYYY-MM-DD` -- dieselbe Form
 *  wie `due_date`, also per Stringvergleich vergleichbar. */
export function todayStr(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function isDueToday(dueDate: string | null, today: string = todayStr()): boolean {
  if (!dueDate) return false;
  return dueDate === today;
}

/** Nur das Datum; ob die Aufgabe offen ist, prueft der Aufrufer. */
export function isOverdue(dueDate: string | null, today: string = todayStr()): boolean {
  if (!dueDate) return false;
  return dueDate < today;
}

export function isDueUpcoming(dueDate: string | null, today: string = todayStr()): boolean {
  if (!dueDate) return false;
  return dueDate > today;
}

// --- Brett: Spalte "Erledigt" ---------------------------------------------

/** Wie viele Kalendertage erledigte Aufgaben im Brett stehen bleiben, heute
 *  eingeschlossen. */
export const BOARD_DONE_DAYS = 7;

/**
 * Steht eine Aufgabe im Brett? Nicht erledigte immer. Erledigte nur, wenn ihr
 * Erledigt-Tag (lokal, `completedDayKey`) in den letzten `BOARD_DONE_DAYS`
 * Kalendertagen liegt -- sonst waechst die Spalte endlos. Ohne Zeitpunkt (vor
 * 0.23.0 erledigt, unbekannt wann) faellt sie ebenfalls heraus. In der Liste,
 * im Rueckblick und ueber MCP bleiben alle sichtbar; das hier ist nur Ansicht.
 */
export function isVisibleOnBoard(
  todo: Pick<Todo, "status" | "completed_at">,
  today: string = todayStr()
): boolean {
  if (todo.status !== "done") return true;
  const day = completedDayKey(todo.completed_at);
  if (day === null) return false;
  const [y, m, d] = today.split("-").map(Number);
  const firstDay = todayStr(new Date(y, m - 1, d - (BOARD_DONE_DAYS - 1)));
  return day >= firstDay;
}

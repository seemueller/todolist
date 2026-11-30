// Die Erinnerung an faellige Aufgaben als reine Logik: welche Aufgaben, welcher
// Text, und ob heute schon gemeldet wurde. Ohne React, ohne Tauri, ohne
// localStorage -- das alles steckt im Hook `useDueReminder.ts`, damit die
// Regeln hier ohne Fake-Timer und ohne Plugin pruefbar bleiben.
//
// Was "heute faellig" und "ueberfaellig" heisst, kommt aus `types.ts` -- also
// genau dieselbe Regel, nach der Liste und Brett ihre Badges faerben.

import { isDueToday, isOverdue, todayStr, type Todo } from "./types";

/** Ab dieser Stunde (Ortszeit) meldet die laufende App einen neuen Tag. */
export const REMINDER_HOUR = 9;

/** So viele Titel stehen hoechstens im Text der Benachrichtigung. */
export const REMINDER_MAX_TITLES = 3;

export interface DueSelection {
  /** Offen und heute faellig, nach Titel sortiert. */
  dueToday: Todo[];
  /** Offen und ueberfaellig, das aelteste Datum zuerst. */
  overdue: Todo[];
}

/** Die offenen Aufgaben, die heute faellig oder ueberfaellig sind. */
export function selectDueTodos(todos: readonly Todo[], today: string): DueSelection {
  const open = todos.filter((todo) => !todo.done);
  const byTitle = (a: Todo, b: Todo) => a.title.localeCompare(b.title);
  return {
    dueToday: open.filter((todo) => isDueToday(todo.due_date, today)).sort(byTitle),
    overdue: open
      .filter((todo) => isOverdue(todo.due_date, today))
      // due_date ist hier nie null -- isOverdue haette sonst false geliefert.
      .sort((a, b) => (a.due_date ?? "").localeCompare(b.due_date ?? "") || byTitle(a, b)),
  };
}

export interface ReminderMessage {
  title: string;
  body: string;
}

function countText(count: number, what: string): string {
  return `${count} ${count === 1 ? "Aufgabe" : "Aufgaben"} ${what}`;
}

/**
 * Titel und Text der einen Benachrichtigung, oder `null`, wenn nichts faellig
 * ist. Die Ueberschrift zaehlt ("3 Aufgaben heute fällig, 1 überfällig"), der
 * Text nennt bis zu drei Titel -- Ueberfaelliges zuerst, weil es dringender
 * ist -- und den Rest als "und N weitere".
 */
export function buildReminder(selection: DueSelection): ReminderMessage | null {
  const { dueToday, overdue } = selection;
  const total = dueToday.length + overdue.length;
  if (total === 0) return null;

  let title: string;
  if (dueToday.length > 0 && overdue.length > 0) {
    title = `${countText(dueToday.length, "heute fällig")}, ${overdue.length} überfällig`;
  } else if (dueToday.length > 0) {
    title = countText(dueToday.length, "heute fällig");
  } else {
    title = countText(overdue.length, "überfällig");
  }

  const titles = [...overdue, ...dueToday]
    .slice(0, REMINDER_MAX_TITLES)
    .map((todo) => todo.title);
  const rest = total - titles.length;
  if (rest > 0) titles.push(`und ${rest} weitere`);

  return { title, body: titles.join("\n") };
}

/**
 * Ist jetzt eine Pruefung faellig? Hoechstens eine pro Kalendertag
 * (`lastDay`). Beim Start der App wird sofort geprueft, egal zu welcher
 * Stunde; danach -- die App laeuft ueber Mitternacht weiter -- erst wieder ab
 * `REMINDER_HOUR` des neuen Tages, damit niemand um 00:01 geweckt wird.
 */
export function isReminderDue(now: Date, lastDay: string | null, atStart: boolean): boolean {
  if (lastDay === todayStr(now)) return false;
  return atStart || now.getHours() >= REMINDER_HOUR;
}

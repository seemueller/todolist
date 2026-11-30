// Das Protokoll der Faelligkeits-Erinnerungen fuer Leser ausserhalb der App
// (claude-sessions). Jede Erinnerung, bei der etwas faellig war, wird zu einer
// Zeile in `reminders.jsonl` neben der Datenbank -- geschrieben vom
// Tauri-Command `record_reminder` (`src-tauri/src/reminders.rs`), der auch
// alte Zeilen abraeumt. Format und Regeln stehen dort.
//
// Bewusst kein Store aus `storeTypes.ts`: das Protokoll ist kein Fachdatum,
// sondern eine Ausgabe fuer externe Leser des Desktop-Builds, und die gibt es
// im Browser nicht. Darum ein Aufruf, der ausserhalb von Tauri nichts tut --
// gebaut wie `notify.ts`.

import { invoke } from "@tauri-apps/api/core";
import type { ReminderTodo } from "./dueReminder";
import { isTauri } from "./sqlClient";

export type RecordReminder = (day: string, todos: ReminderTodo[]) => Promise<void>;

/**
 * Schreibt das Ereignis fuer `day` (`YYYY-MM-DD`, Ortszeit) mit den dabei
 * faelligen Aufgaben. Ein Fehler wird nur protokolliert: die Erinnerung
 * selbst darf daran nicht scheitern.
 */
export const recordReminder: RecordReminder = async (day, todos) => {
  if (!isTauri()) return;
  try {
    await invoke("record_reminder", { day, todos });
  } catch (error) {
    console.warn("Erinnerung nicht protokolliert:", error);
  }
};

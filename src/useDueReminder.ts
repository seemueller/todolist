// Der Zeitplan der Erinnerung an faellige Aufgaben. Die Regeln (welche
// Aufgaben, welcher Text, wann) stehen in `dueReminder.ts`; dieser Hook sorgt
// nur dafuer, dass sie beim Start und danach jede Minute gefragt werden,
// solange die App laeuft.
//
// Beide Merker -- Schalter und "heute schon geprueft" -- liegen in
// localStorage (`listPrefs.ts`) und werden bei jeder Pruefung frisch gelesen.
// So wirkt der Schalter im Einstellungs-Popup sofort, ohne dass sein Zustand
// bis hierher durchgereicht werden muss.

import { useEffect, useRef } from "react";
import { buildReminder, isReminderDue, selectDueTodos } from "./dueReminder";
import {
  loadDueReminderEnabled,
  loadDueReminderLastDay,
  saveDueReminderLastDay,
} from "./listPrefs";
import { sendSystemNotification } from "./notify";
import { todayStr, type Todo } from "./types";

/** Takt der Pruefung. Eine Minute reicht, damit 09:00 nicht verschlafen wird. */
export const REMINDER_INTERVAL_MS = 60_000;

export type Notify = (title: string, body: string) => Promise<boolean>;

/**
 * @param todos die aktuellen Aufgaben, `null` solange sie noch laden -- vor
 *   dem ersten Ergebnis wird nicht geprueft, sonst galte "noch nichts geladen"
 *   als "nichts faellig" und der Tag waere verbraucht.
 * @param notify fuer Tests austauschbar; Vorgabe ist die Systembenachrichtigung.
 */
export function useDueReminder(todos: readonly Todo[] | null, notify: Notify = sendSystemNotification) {
  // Die Liste aendert sich staendig; der Takt soll davon nicht neu starten.
  const todosRef = useRef(todos);
  useEffect(() => {
    todosRef.current = todos;
  }, [todos]);

  const ready = todos !== null;

  useEffect(() => {
    if (!ready) return;

    const check = (atStart: boolean) => {
      const current = todosRef.current;
      if (current === null || !loadDueReminderEnabled()) return;
      const now = new Date();
      if (!isReminderDue(now, loadDueReminderLastDay(), atStart)) return;
      // Der Tag gilt als geprueft, auch wenn nichts faellig ist oder die
      // Erlaubnis fehlt: "hoechstens einmal" heisst auch, dass eine spaeter
      // angelegte, heute faellige Aufgabe keine zweite Meldung ausloest.
      // Vor dem Senden gesetzt, damit kein zweiter Takt dazwischenfunkt.
      const today = todayStr(now);
      saveDueReminderLastDay(today);
      const message = buildReminder(selectDueTodos(current, today));
      if (message) void notify(message.title, message.body);
    };

    check(true);
    const timer = setInterval(() => check(false), REMINDER_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [ready, notify]);
}

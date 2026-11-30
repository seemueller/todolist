// Der Wochen-Rueckblick: pro Tag, was erledigt wurde und wie viel Arbeitszeit
// gebucht ist. Rein und ohne React -- die Komponente ReviewModal.tsx laedt nur
// und zeichnet.
//
// Die Tagesgrenze ist die lokale (completedDayKey in types.ts), dieselbe, die
// der MCP-Filter completed_since/completed_until ueber
// date(completed_at, 'localtime') zieht. Die Arbeitszeit rechnet wie die
// Wochensumme der Zeiterfassung: Zeitart "none" zaehlt nicht, eine geloeschte
// Kategorie zaehlt -- das entscheidet der hereingereichte `kindOf`.

import { TimeKind, Todo, completedDayKey } from "./types";
import { splitByWorkTime, sumByCategory, sumSlots, weekDays } from "./timeSlots";
import { TimeSlotRecord } from "./timeTypes";

/** Ein Tag des Rueckblicks. */
export interface ReviewDay {
  /** "2026-11-30" */
  date: string;
  /** An diesem Tag erledigt, in der Reihenfolge des Abhakens. */
  todos: Todo[];
  /** Gebuchte Arbeitszeit des Tages in Viertelstunden. */
  workSlots: number;
}

/**
 * Die Tage von `monday` bis Sonntag, die etwas zu zeigen haben: mindestens eine
 * erledigte Aufgabe oder gebuchte Arbeitszeit. Samstag und Sonntag zaehlen
 * immer mit, unabhaengig vom Wochenend-Schalter -- wie in der Auswertung.
 *
 * Aufgaben ohne `completed_at` (offen oder vor der Spalte erledigt) kommen
 * nicht vor; ihren Tag kennt niemand.
 */
export function buildWeekReview(
  monday: string,
  todos: Todo[],
  records: TimeSlotRecord[],
  kindOf: (categoryId: number) => TimeKind
): ReviewDay[] {
  const todosByDay = new Map<string, Todo[]>();
  for (const todo of todos) {
    if (!todo.done) continue;
    const day = completedDayKey(todo.completed_at);
    if (day === null) continue;
    todosByDay.set(day, [...(todosByDay.get(day) ?? []), todo]);
  }

  const recordsByDay = new Map<string, TimeSlotRecord[]>();
  for (const record of records) {
    recordsByDay.set(record.date, [...(recordsByDay.get(record.date) ?? []), record]);
  }

  return weekDays(monday, true)
    .map((date) => {
      const dayTodos = (todosByDay.get(date) ?? [])
        .slice()
        .sort(
          (a, b) =>
            (a.completed_at ?? "").localeCompare(b.completed_at ?? "") || a.id - b.id
        );
      const { work } = splitByWorkTime(sumByCategory(recordsByDay.get(date) ?? []), kindOf);
      return { date, todos: dayTodos, workSlots: sumSlots(work) };
    })
    .filter((day) => day.todos.length > 0 || day.workSlots > 0);
}

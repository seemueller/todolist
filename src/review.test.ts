import { describe, it, expect } from "vitest";
import { buildWeekReview } from "./review";
import { TimeKind, Todo } from "./types";
import { TimeSlotRecord } from "./timeTypes";

const MONDAY = "2026-11-23";

/** Ein Zeitpunkt aus lokalen Bestandteilen -- der Test gilt so in jeder Zeitzone. */
function at(day: number, hour: number, minute = 0): string {
  return new Date(2026, 10, day, hour, minute).toISOString();
}

function todo(id: number, over: Partial<Todo> = {}): Todo {
  return {
    id,
    title: `Aufgabe ${id}`,
    description: "",
    done: true,
    status: "done",
    type: "task",
    tags: [],
    created_at: "2026-11-01T10:00:00.000Z",
    completed_at: null,
    due_date: null,
    category_id: null,
    category_name: null,
    category_color: null,
    board_order: 0,
    recurrence: null,
    ...over,
  };
}

function slots(date: string, categoryId: number, count: number): TimeSlotRecord[] {
  return Array.from({ length: count }, (_, i) => ({
    date,
    slot: 36 + i,
    category_id: categoryId,
    note: "",
    todo_id: null,
  }));
}

// Kategorie 1 ist Arbeit, 2 ist Pause, 99 gibt es nicht mehr.
const kindOf = (id: number): TimeKind => (id === 2 ? "none" : "internal");

describe("buildWeekReview", () => {
  it("ordnet erledigte Aufgaben ihrem lokalen Tag zu, in der Reihenfolge des Abhakens", () => {
    const review = buildWeekReview(
      MONDAY,
      [
        todo(1, { completed_at: at(24, 16) }),
        todo(2, { completed_at: at(24, 9) }),
        // 23:30 gehoert noch zum Dienstag, auch wenn es in UTC schon Mittwoch ist.
        todo(3, { completed_at: at(24, 23, 30) }),
        todo(4, { completed_at: at(26, 11) }),
      ],
      [],
      kindOf
    );

    expect(review.map((d) => d.date)).toEqual(["2026-11-24", "2026-11-26"]);
    expect(review[0].todos.map((t) => t.id)).toEqual([2, 1, 3]);
    expect(review[1].todos.map((t) => t.id)).toEqual([4]);
  });

  it("laesst Aufgaben ohne Zeitpunkt, offene und solche ausserhalb der Woche weg", () => {
    const review = buildWeekReview(
      MONDAY,
      [
        todo(1, { completed_at: null }),
        todo(2, { done: false, status: "todo", completed_at: null }),
        // Inkonsistent, darf trotzdem nicht auftauchen: offen ist offen.
        todo(3, { done: false, status: "in_progress", completed_at: at(24, 10) }),
        todo(4, { completed_at: at(22, 10) }),
        todo(5, { completed_at: at(30, 10) }),
      ],
      [],
      kindOf
    );

    expect(review).toEqual([]);
  });

  it("summiert nur Arbeitszeit; eine geloeschte Kategorie zaehlt mit", () => {
    const review = buildWeekReview(
      MONDAY,
      [],
      [...slots("2026-11-23", 1, 8), ...slots("2026-11-23", 2, 4), ...slots("2026-11-25", 99, 2)],
      kindOf
    );

    expect(review).toEqual([
      { date: "2026-11-23", todos: [], workSlots: 8 },
      { date: "2026-11-25", todos: [], workSlots: 2 },
    ]);
  });

  it("blendet einen Tag aus, an dem nur Pause gebucht ist", () => {
    const review = buildWeekReview(MONDAY, [], slots("2026-11-24", 2, 4), kindOf);
    expect(review).toEqual([]);
  });

  it("zeigt das Wochenende, wenn dort etwas ist", () => {
    const review = buildWeekReview(
      MONDAY,
      [todo(1, { completed_at: at(29, 12) })],
      slots("2026-11-28", 1, 4),
      kindOf
    );

    expect(review.map((d) => [d.date, d.todos.length, d.workSlots])).toEqual([
      ["2026-11-28", 0, 4],
      ["2026-11-29", 1, 0],
    ]);
  });

  it("verbindet Aufgaben und Arbeitszeit desselben Tages", () => {
    const review = buildWeekReview(
      MONDAY,
      [todo(1, { completed_at: at(27, 15) })],
      slots("2026-11-27", 1, 6),
      kindOf
    );

    expect(review).toHaveLength(1);
    expect(review[0].date).toBe("2026-11-27");
    expect(review[0].todos.map((t) => t.id)).toEqual([1]);
    expect(review[0].workSlots).toBe(6);
  });
});

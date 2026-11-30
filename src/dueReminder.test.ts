import { describe, expect, it } from "vitest";
import { buildReminder, isReminderDue, reminderTodos, selectDueTodos } from "./dueReminder";
import type { Todo } from "./types";

const TODAY = "2026-11-30";

let nextId = 1;
function todo(title: string, due_date: string | null, done = false): Todo {
  return {
    id: nextId++,
    title,
    description: "",
    done,
    status: done ? "done" : "todo",
    type: "task",
    tags: [],
    created_at: "2026-11-01 08:00:00",
    completed_at: null,
    due_date,
    category_id: null,
    category_name: null,
    category_color: null,
    board_order: 0,
    recurrence: null,
  };
}

describe("selectDueTodos", () => {
  it("nimmt nur offene Aufgaben, die heute faellig oder ueberfaellig sind", () => {
    const todos = [
      todo("Heute", TODAY),
      todo("Gestern", "2026-11-29"),
      todo("Morgen", "2026-12-01"),
      todo("Ohne Datum", null),
      todo("Heute, erledigt", TODAY, true),
      todo("Gestern, erledigt", "2026-11-29", true),
    ];

    const { dueToday, overdue } = selectDueTodos(todos, TODAY);

    expect(dueToday.map((t) => t.title)).toEqual(["Heute"]);
    expect(overdue.map((t) => t.title)).toEqual(["Gestern"]);
  });

  it("sortiert Ueberfaelliges nach Datum, das aelteste zuerst", () => {
    const todos = [todo("B", "2026-11-28"), todo("A", "2026-11-01"), todo("C", "2026-11-28")];
    expect(selectDueTodos(todos, TODAY).overdue.map((t) => t.title)).toEqual(["A", "B", "C"]);
  });
});

describe("buildReminder", () => {
  it("meldet nichts, wenn nichts faellig ist", () => {
    expect(buildReminder({ dueToday: [], overdue: [] })).toBeNull();
  });

  it("zaehlt heute Faelliges und Ueberfaelliges in der Ueberschrift", () => {
    const message = buildReminder({
      dueToday: [todo("A", TODAY), todo("B", TODAY), todo("C", TODAY)],
      overdue: [todo("Alt", "2026-11-20")],
    });
    expect(message?.title).toBe("3 Aufgaben heute fällig, 1 überfällig");
  });

  it("schreibt die Einzahl", () => {
    expect(buildReminder({ dueToday: [todo("A", TODAY)], overdue: [] })?.title).toBe(
      "1 Aufgabe heute fällig",
    );
    expect(buildReminder({ dueToday: [], overdue: [todo("A", "2026-11-01")] })?.title).toBe(
      "1 Aufgabe überfällig",
    );
  });

  it("nennt hoechstens drei Titel, Ueberfaelliges zuerst, und zaehlt den Rest", () => {
    const message = buildReminder({
      dueToday: [todo("Heute 1", TODAY), todo("Heute 2", TODAY), todo("Heute 3", TODAY)],
      overdue: [todo("Alt 1", "2026-11-01"), todo("Alt 2", "2026-11-02")],
    });
    expect(message?.body).toBe("Alt 1\nAlt 2\nHeute 1\nund 2 weitere");
  });

  it("haengt keinen Rest an, wenn alle Titel passen", () => {
    const message = buildReminder({ dueToday: [todo("A", TODAY), todo("B", TODAY)], overdue: [] });
    expect(message?.body).toBe("A\nB");
  });
});

describe("isReminderDue", () => {
  const at = (hour: number, minute = 0) => new Date(2026, 10, 30, hour, minute);

  it("prueft beim Start sofort, auch vor neun Uhr", () => {
    expect(isReminderDue(at(7), null, true)).toBe(true);
    expect(isReminderDue(at(7), "2026-11-29", true)).toBe(true);
  });

  it("prueft im laufenden Betrieb erst ab neun Uhr", () => {
    expect(isReminderDue(at(8, 59), "2026-11-29", false)).toBe(false);
    expect(isReminderDue(at(9), "2026-11-29", false)).toBe(true);
  });

  it("meldet pro Kalendertag hoechstens einmal", () => {
    expect(isReminderDue(at(7), TODAY, true)).toBe(false);
    expect(isReminderDue(at(15), TODAY, false)).toBe(false);
  });
});

describe("reminderTodos", () => {
  it("nimmt Ueberfaelliges zuerst und genau die Felder des Protokolls", () => {
    const steuer = {
      ...todo("Steuer", "2026-11-28"),
      status: "waiting" as const,
      category_id: 3,
      category_name: "Privat",
      category_color: "#123456",
      recurrence: "monthly" as const,
      description: "cwd: ~/git/finanzen\nErklaerung",
      tags: ["amt"],
    };
    const rechnung = todo("Rechnung", TODAY);

    const result = reminderTodos(selectDueTodos([rechnung, steuer], TODAY));

    expect(result).toEqual([
      {
        id: steuer.id,
        title: "Steuer",
        category: "Privat",
        status: "waiting",
        recurrence: "monthly",
        due_date: "2026-11-28",
        description: "cwd: ~/git/finanzen\nErklaerung",
      },
      {
        id: rechnung.id,
        title: "Rechnung",
        category: null,
        status: "todo",
        recurrence: null,
        due_date: TODAY,
        description: "",
      },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { DELETED_TODO_LABEL, todoLabel, todoOptions } from "./timeTodos";
import type { Todo } from "./types";

function todo(id: number, title: string, overrides: Partial<Todo> = {}): Todo {
  return {
    id,
    title,
    description: "",
    done: false,
    status: "todo",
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
    ...overrides,
  };
}

describe("todoLabel", () => {
  const live = [todo(1, "Login reparieren")];
  const trashed = [todo(2, "Altlast")];

  it("nennt eine lebende Aufgabe beim Titel", () => {
    expect(todoLabel(1, live, trashed)).toBe("Login reparieren");
  });

  it("kennzeichnet eine Aufgabe im Papierkorb", () => {
    expect(todoLabel(2, live, trashed)).toBe("Altlast (Papierkorb)");
  });

  it("nennt eine endgueltig geloeschte Aufgabe so", () => {
    expect(todoLabel(3, live, trashed)).toBe(DELETED_TODO_LABEL);
  });
});

describe("todoOptions", () => {
  const live = [
    todo(1, "zebra", { category_id: 7 }),
    todo(2, "Alpha", { category_id: 7 }),
    todo(3, "Beta", { category_id: 9 }),
    todo(4, "Ohne Kategorie"),
    todo(5, "Fertig", { category_id: 7, status: "done", done: true }),
  ];

  it("bietet zuerst die offenen Aufgaben der Block-Kategorie an, nach Titel", () => {
    const options = todoOptions(live, [], 7, null);
    expect(options.sameCategory.map((o) => o.id)).toEqual([2, 1]);
    expect(options.others.map((o) => o.id)).toEqual([3, 4]);
    expect(options.current).toBeNull();
  });

  it("laesst erledigte Aufgaben weg", () => {
    const options = todoOptions(live, [], 7, null);
    const ids = [...options.sameCategory, ...options.others].map((o) => o.id);
    expect(ids).not.toContain(5);
  });

  it("fuehrt eine zugeordnete erledigte Aufgabe gesondert auf", () => {
    expect(todoOptions(live, [], 7, 5).current).toEqual({ id: 5, label: "Fertig (erledigt)" });
  });

  it("fuehrt eine zugeordnete Aufgabe aus dem Papierkorb gesondert auf", () => {
    expect(todoOptions(live, [todo(8, "Weg")], 7, 8).current).toEqual({
      id: 8,
      label: "Weg (Papierkorb)",
    });
  });

  it("fuehrt eine geloeschte Aufgabe gesondert auf", () => {
    expect(todoOptions(live, [], 7, 99).current).toEqual({ id: 99, label: DELETED_TODO_LABEL });
  });

  it("braucht keinen Sondereintrag fuer eine offene zugeordnete Aufgabe", () => {
    expect(todoOptions(live, [], 7, 3).current).toBeNull();
  });
});

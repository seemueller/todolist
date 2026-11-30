import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewModal } from "./ReviewModal";
import type { Category, Todo } from "./types";
import type { TimeSlotRecord } from "./timeTypes";

// Nur die Speicher sind ausgetauscht; review.ts und timeSlots bleiben echt.
const records: TimeSlotRecord[] = [];
let todos: Todo[] = [];
const listRange = vi.fn((from: string, to: string) =>
  Promise.resolve(records.filter((r) => r.date >= from && r.date <= to))
);

vi.mock("./timeDb", () => ({
  listRange: (from: string, to: string) => listRange(from, to),
}));

vi.mock("./db", () => ({
  listTodos: () => Promise.resolve(todos),
}));

const categories: Category[] = [
  { id: 1, name: "Projekt A", color: "#ff0000", created_at: "", time_kind: "external" },
  { id: 3, name: "Pause", color: "#0000ff", created_at: "", time_kind: "none" },
];

/** Ein Zeitpunkt aus lokalen Bestandteilen -- der Test gilt so in jeder Zeitzone. */
function at(day: number, hour: number): string {
  return new Date(2026, 10, day, hour).toISOString();
}

function todo(id: number, over: Partial<Todo>): Todo {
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

function seed(date: string, categoryId: number, count: number) {
  for (let index = 0; index < count; index++) {
    records.push({ date, slot: 32 + index, category_id: categoryId, note: "", todo_id: null });
  }
}

function renderModal() {
  return render(<ReviewModal categories={categories} monday="2026-11-23" onClose={() => {}} />);
}

describe("ReviewModal", () => {
  beforeEach(() => {
    records.length = 0;
    todos = [];
    listRange.mockClear();
  });

  it("zeigt je Tag die erledigten Aufgaben mit Kategorie und Typ und die Arbeitszeit", async () => {
    todos = [
      todo(1, {
        title: "Angebot geschrieben",
        completed_at: at(24, 10),
        category_id: 1,
        category_name: "Projekt A",
        category_color: "#ff0000",
        type: "story",
      }),
      todo(2, { title: "Login repariert", completed_at: at(24, 15), type: "bug" }),
    ];
    seed("2026-11-24", 1, 6);
    seed("2026-11-24", 3, 2); // Pause zaehlt nicht

    renderModal();

    const day = await screen.findByRole("region", { name: "Di 24.11." });
    expect(within(day).getByText("1:30")).toBeInTheDocument();
    const items = within(day).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".review-title")?.textContent)).toEqual([
      "Angebot geschrieben",
      "Login repariert",
    ]);
    expect(within(items[0]).getByText("Projekt A")).toHaveClass("category-badge");
    expect(within(items[0]).getByText("Story")).toHaveClass("type-badge--story");
    expect(within(items[1]).getByText("Bug")).toHaveClass("type-badge--bug");
  });

  it("laedt die ganze Woche samt Wochenende", async () => {
    renderModal();
    await waitFor(() => expect(listRange).toHaveBeenCalledWith("2026-11-23", "2026-11-29"));
  });

  it("zeigt einen Tag nur mit Arbeitszeit und blendet leere Tage aus", async () => {
    seed("2026-11-26", 1, 4);

    renderModal();

    const day = await screen.findByRole("region", { name: "Do 26.11." });
    expect(within(day).getByText("1:00")).toBeInTheDocument();
    expect(within(day).getByText("Nichts erledigt.")).toBeInTheDocument();
    expect(screen.getAllByRole("region")).toHaveLength(1);
  });

  it("nennt den Leerzustand und den Hinweis auf Altbestand", async () => {
    // Erledigt, aber ohne Zeitpunkt: taucht nicht auf.
    todos = [todo(1, { completed_at: null })];

    renderModal();

    expect(
      await screen.findByText("In dieser Woche wurde nichts erledigt und keine Arbeitszeit gebucht.")
    ).toBeInTheDocument();
    expect(screen.getByText(/vor diesem Update erledigt/)).toBeInTheDocument();
  });
});

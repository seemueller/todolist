import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimeTrackingView } from "./TimeTrackingView";
import type { Category } from "./types";

// Eigene Datei, weil die Markierung an der Uhr haengt: hier steht sie still.
let showWeekend = false;
vi.mock("./timeDb", () => ({
  DEFAULT_SETTINGS: { targetSlotsPerDay: 32, showWeekend: false },
  getSettings: () => Promise.resolve({ targetSlotsPerDay: 32, showWeekend }),
  listSlots: () => Promise.resolve([]),
}));
vi.mock("./db", () => ({ listDeletedTodos: () => Promise.resolve([]) }));
vi.mock("./sqlClient", () => ({ isTauri: () => false }));

const categories: Category[] = [
  { id: 7, name: "Alpha", color: "#7cc3f7", created_at: "2026-09-01T08:00:00.000Z", time_kind: "internal" },
];

/** Rendert die Ansicht zu einer festen Ortszeit; der 16.12.2026 ist ein Mittwoch. */
async function renderAt(day: number, hour: number, minute: number, second = 0) {
  vi.setSystemTime(new Date(2026, 11, day, hour, minute, second));
  render(<TimeTrackingView categories={categories} todos={[]} onManageCategories={() => {}} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

const marker = () => screen.queryByRole("img", { name: /^Jetzt/ });
const markedHour = () => document.querySelector(".time-hour-label.now")?.textContent;

describe("Jetzt-Markierung", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    showWeekend = false;
  });
  afterEach(() => vi.useRealTimers());

  it("steht in der Spalte von heute auf der Minute und hebt die Stunde hervor", async () => {
    await renderAt(16, 14, 45);
    expect(marker()).toHaveAccessibleName("Jetzt 14:45");
    expect(marker()).toHaveTextContent("14:45");
    // Mittwoch ist der dritte Tag: Stundenspalte, dann zwei Tage zu vier Feldern.
    expect(marker()?.style.gridColumn).toBe("10 / span 4");
    expect(document.querySelector<HTMLElement>(".time-now-line")?.style.left).toBe("75%");
    expect(markedHour()).toBe("14");
  });

  it("rueckt zum Minutenwechsel weiter, auch in die naechste Stunde", async () => {
    await renderAt(16, 14, 59, 50);
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(marker()).toHaveTextContent("14:59");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(marker()).toHaveTextContent("15:00");
    expect(markedHour()).toBe("15");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(marker()).toHaveTextContent("15:01");
  });

  it("erscheint nur in der aktuellen Woche", async () => {
    await renderAt(16, 14, 37);
    fireEvent.click(screen.getByLabelText("Vorherige Woche"));
    expect(marker()).toBeNull();
    expect(markedHour()).toBeUndefined();
    fireEvent.click(screen.getByText("Diese Woche"));
    expect(marker()).not.toBeNull();
  });

  it("fehlt ausserhalb der angezeigten Stunden", async () => {
    await renderAt(16, 5, 59);
    expect(marker()).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(marker()).toHaveTextContent("06:00");
  });

  it("zeigt sich am Wochenende nur mit eingeblendetem Wochenende", async () => {
    await renderAt(19, 10, 0);
    expect(marker()).toBeNull();
    expect(markedHour()).toBeUndefined();
  });

  it("steht am Samstag in dessen Spalte, wenn das Wochenende angezeigt wird", async () => {
    showWeekend = true;
    await renderAt(19, 10, 0);
    expect(marker()?.style.gridColumn).toBe("22 / span 4");
  });

  it("laesst heute ueber Mitternacht mitwandern", async () => {
    await renderAt(16, 23, 59);
    expect(document.querySelector(".time-day-label.today")).toHaveTextContent("Mi 16.12.");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(document.querySelector(".time-day-label.today")).toHaveTextContent("Do 17.12.");
  });
});

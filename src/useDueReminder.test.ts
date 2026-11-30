import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { REMINDER_INTERVAL_MS, useDueReminder } from "./useDueReminder";
import {
  loadDueReminderLastDay,
  loadDueReminderRecordedDay,
  saveDueReminderEnabled,
  saveDueReminderLastDay,
} from "./listPrefs";
import type { Todo } from "./types";

function todo(title: string, due_date: string | null, done = false): Todo {
  return {
    id: Math.floor(Math.random() * 1e9),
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

const DUE = [todo("Rechnung", "2026-11-30"), todo("Steuer", "2026-11-28")];

describe("useDueReminder", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("meldet beim Start einmal, auch vor neun Uhr", () => {
    vi.setSystemTime(new Date(2026, 10, 30, 7, 30));
    const notify = vi.fn().mockResolvedValue(true);

    renderHook(() => useDueReminder(DUE, notify));

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("1 Aufgabe heute fällig, 1 überfällig", "Steuer\nRechnung");
    expect(loadDueReminderLastDay()).toBe("2026-11-30");

    vi.advanceTimersByTime(5 * REMINDER_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("wartet, bis die Aufgaben geladen sind", () => {
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0));
    const notify = vi.fn().mockResolvedValue(true);

    const { rerender } = renderHook(({ todos }) => useDueReminder(todos, notify), {
      initialProps: { todos: null as Todo[] | null },
    });
    vi.advanceTimersByTime(3 * REMINDER_INTERVAL_MS);
    expect(notify).not.toHaveBeenCalled();
    expect(loadDueReminderLastDay()).toBeNull();

    rerender({ todos: DUE });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("meldet nicht noch einmal, wenn heute schon gemeldet wurde", () => {
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0));
    saveDueReminderLastDay("2026-11-30");
    const notify = vi.fn().mockResolvedValue(true);

    renderHook(() => useDueReminder(DUE, notify));
    vi.advanceTimersByTime(10 * REMINDER_INTERVAL_MS);

    expect(notify).not.toHaveBeenCalled();
  });

  it("meldet ueber Nacht laufend erst ab neun Uhr des neuen Tages", () => {
    vi.setSystemTime(new Date(2026, 10, 29, 23, 0));
    const tomorrow = [todo("Rechnung", "2026-11-30")];
    const notify = vi.fn().mockResolvedValue(true);

    renderHook(() => useDueReminder(tomorrow, notify));
    // Am Start ist am 29. noch nichts faellig: geprueft, nichts gemeldet.
    expect(notify).not.toHaveBeenCalled();
    expect(loadDueReminderLastDay()).toBe("2026-11-29");

    // Bis 08:59 am 30. bleibt es still.
    vi.advanceTimersByTime(9 * 60 * REMINDER_INTERVAL_MS + 59 * REMINDER_INTERVAL_MS);
    expect(notify).not.toHaveBeenCalled();

    vi.advanceTimersByTime(REMINDER_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("1 Aufgabe heute fällig", "Rechnung");
  });

  it("meldet nichts und verbraucht den Tag nicht, wenn abgeschaltet", () => {
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0));
    saveDueReminderEnabled(false);
    const notify = vi.fn().mockResolvedValue(true);

    renderHook(() => useDueReminder(DUE, notify));
    vi.advanceTimersByTime(3 * REMINDER_INTERVAL_MS);
    expect(notify).not.toHaveBeenCalled();
    expect(loadDueReminderLastDay()).toBeNull();

    // Wieder eingeschaltet: der naechste Takt meldet.
    saveDueReminderEnabled(true);
    vi.advanceTimersByTime(REMINDER_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("nimmt die aktuelle Liste, ohne den Takt neu zu starten", () => {
    vi.setSystemTime(new Date(2026, 10, 29, 23, 0));
    const notify = vi.fn().mockResolvedValue(true);

    const { rerender } = renderHook(({ todos }) => useDueReminder(todos, notify), {
      initialProps: { todos: [] as Todo[] },
    });
    rerender({ todos: [todo("Neu", "2026-11-30")] });

    vi.advanceTimersByTime(10 * 60 * REMINDER_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("1 Aufgabe heute fällig", "Neu");
  });

  it("raeumt den Takt beim Abbau ab", () => {
    vi.setSystemTime(new Date(2026, 10, 29, 23, 0));
    const notify = vi.fn().mockResolvedValue(true);

    const { unmount } = renderHook(() => useDueReminder([todo("A", "2026-11-30")], notify));
    unmount();
    vi.advanceTimersByTime(12 * 60 * REMINDER_INTERVAL_MS);

    expect(notify).not.toHaveBeenCalled();
  });

  describe("Ereignis fuer externe Leser", () => {
    it("schreibt beim Start die faelligen Aufgaben, Ueberfaelliges zuerst", () => {
      vi.setSystemTime(new Date(2026, 10, 30, 7, 30));
      const [rechnung, steuer] = DUE;
      const record = vi.fn().mockResolvedValue(undefined);

      const todos = [...DUE, todo("Erledigt", "2026-11-29", true), todo("Morgen", "2026-12-01")];

      renderHook(() => useDueReminder(todos, vi.fn().mockResolvedValue(true), record));

      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith("2026-11-30", [
        expect.objectContaining({ id: steuer.id, title: "Steuer" }),
        expect.objectContaining({ id: rechnung.id, title: "Rechnung" }),
      ]);
      expect(loadDueReminderRecordedDay()).toBe("2026-11-30");

      vi.advanceTimersByTime(5 * REMINDER_INTERVAL_MS);
      expect(record).toHaveBeenCalledTimes(1);
    });

    it("schreibt auch, wenn die Benachrichtigung abgeschaltet ist", () => {
      vi.setSystemTime(new Date(2026, 10, 30, 10, 0));
      saveDueReminderEnabled(false);
      const notify = vi.fn().mockResolvedValue(true);
      const record = vi.fn().mockResolvedValue(undefined);

      renderHook(() => useDueReminder(DUE, notify, record));

      expect(notify).not.toHaveBeenCalled();
      expect(record).toHaveBeenCalledTimes(1);
      // Der Merker der Benachrichtigung bleibt unberuehrt.
      expect(loadDueReminderLastDay()).toBeNull();
    });

    it("schreibt nichts an einem Tag ohne Faelliges, verbraucht ihn aber", () => {
      vi.setSystemTime(new Date(2026, 10, 30, 10, 0));
      const record = vi.fn().mockResolvedValue(undefined);

      const notify = vi.fn().mockResolvedValue(true);
      const { rerender } = renderHook(({ todos }) => useDueReminder(todos, notify, record), {
        initialProps: { todos: [todo("Morgen", "2026-12-01")] },
      });
      rerender({ todos: DUE });
      vi.advanceTimersByTime(3 * REMINDER_INTERVAL_MS);

      expect(record).not.toHaveBeenCalled();
      expect(loadDueReminderRecordedDay()).toBe("2026-11-30");
    });

    it("schreibt ueber Nacht laufend erst ab neun Uhr, zusammen mit der Meldung", () => {
      vi.setSystemTime(new Date(2026, 10, 29, 23, 0));
      const notify = vi.fn().mockResolvedValue(true);
      const record = vi.fn().mockResolvedValue(undefined);

      renderHook(() => useDueReminder([todo("Rechnung", "2026-11-30")], notify, record));
      vi.advanceTimersByTime(9 * 60 * REMINDER_INTERVAL_MS + 59 * REMINDER_INTERVAL_MS);
      expect(record).not.toHaveBeenCalled();

      vi.advanceTimersByTime(REMINDER_INTERVAL_MS);
      expect(record).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledTimes(1);
    });
  });
});

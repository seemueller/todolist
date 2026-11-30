import { describe, it, expect, beforeEach, vi } from "vitest";

const select = vi.fn();
const execute = vi.fn();
const invoke = vi.fn();
const getDb = vi.fn(() => Promise.resolve({ select, execute }));

vi.mock("./sqlClient", () => ({
  getDb: () => getDb(),
  isTauri: () => true,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { sqlTimeStore } from "./timeStoreSql";
import { DEFAULT_SETTINGS } from "./timeTypes";
import type { DaySlot } from "./timeSlots";

describe("sqlTimeStore", () => {
  beforeEach(() => {
    select.mockReset();
    execute.mockReset();
    execute.mockResolvedValue({ rowsAffected: 1 });
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    getDb.mockClear();
    getDb.mockImplementation(() => Promise.resolve({ select, execute }));
  });

  it("falls back to the defaults when no settings row exists", async () => {
    select.mockResolvedValue([]);
    await expect(sqlTimeStore.getSettings()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it("reads the stored settings", async () => {
    select.mockResolvedValue([{ target_slots_per_day: 30, show_weekend: 1 }]);
    await expect(sqlTimeStore.getSettings()).resolves.toEqual({
      targetSlotsPerDay: 30,
      showWeekend: true,
    });
  });

  it("clamps an absurd target before storing it", async () => {
    const stored = await sqlTimeStore.saveSettings({ targetSlotsPerDay: 999, showWeekend: false });
    expect(stored.targetSlotsPerDay).toBe(64);
    expect(execute.mock.calls[0][1]).toEqual([64, 0]);
  });

  it("reads a day sorted by slot", async () => {
    select.mockResolvedValue([
      { slot: 36, category_id: 2, note: "Meeting" },
      { slot: 37, category_id: 2, note: "Meeting" },
    ]);
    const slots = await sqlTimeStore.listSlots("2026-09-03");

    expect(select.mock.calls[0][0]).toContain("ORDER BY slot");
    expect(select.mock.calls[0][1]).toEqual(["2026-09-03"]);
    expect(slots).toHaveLength(2);
  });

  it("replaces a day via the replace_time_day command", async () => {
    await sqlTimeStore.saveDay("2026-09-03", [
      { slot: 36, category_id: 2, note: "Meeting", todo_id: 5 },
      { slot: 37, category_id: 2, note: "", todo_id: null },
    ]);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("replace_time_day", {
      date: "2026-09-03",
      slots: [
        { slot: 36, category_id: 2, note: "Meeting", todo_id: 5 },
        { slot: 37, category_id: 2, note: "", todo_id: null },
      ],
    });
  });

  it("resolves the database connection before invoking the command", async () => {
    await sqlTimeStore.saveDay("2026-09-03", [
      { slot: 36, category_id: 2, note: "", todo_id: null },
    ]);

    expect(getDb).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalled();
    expect(getDb.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[0]);
  });

  it("defaults a slot's note to an empty string and its todo to null when it carries none", async () => {
    await sqlTimeStore.saveDay("2026-09-03", [{ slot: 36, category_id: 2 } as unknown as DaySlot]);

    expect(invoke).toHaveBeenCalledWith("replace_time_day", {
      date: "2026-09-03",
      slots: [{ slot: 36, category_id: 2, note: "", todo_id: null }],
    });
  });

  it("liest die Aufgabe eines Slots mit und macht aus einem fehlenden Wert null", async () => {
    select.mockResolvedValue([
      { slot: 36, category_id: 2, note: "", todo_id: 5 },
      { slot: 37, category_id: 2, note: "", todo_id: null },
    ]);
    const slots = await sqlTimeStore.listSlots("2026-09-03");
    expect(select.mock.calls[0][0]).toContain("todo_id");
    expect(slots.map((s) => s.todo_id)).toEqual([5, null]);
  });

  it("setzt die Aufgabe eines Blocks und speichert den Tag ueber den Command", async () => {
    select.mockResolvedValue([
      { slot: 36, category_id: 2, note: "", todo_id: null },
      { slot: 37, category_id: 2, note: "", todo_id: null },
    ]);
    const saved = await sqlTimeStore.setBlockTodo("2026-09-03", 37, 5);
    expect(saved.map((s) => s.todo_id)).toEqual([5, 5]);
    expect(invoke).toHaveBeenCalledWith("replace_time_day", {
      date: "2026-09-03",
      slots: [
        { slot: 36, category_id: 2, note: "", todo_id: 5 },
        { slot: 37, category_id: 2, note: "", todo_id: 5 },
      ],
    });
  });

  it("zaehlt die Viertelstunden einer Aufgabe in einer Abfrage", async () => {
    select.mockResolvedValue([{ count: 9 }]);
    await expect(sqlTimeStore.countTodoSlots(5)).resolves.toBe(9);
    const [sql, params] = select.mock.calls[0];
    expect(sql).toContain("WHERE todo_id = $1");
    expect(params).toEqual([5]);
  });

  it("liest einen Zeitraum in einer Abfrage, nach Datum und Slot sortiert", async () => {
    select.mockResolvedValue([
      { date: "2026-09-01", slot: 32, category_id: 1, note: "a" },
      { date: "2026-09-03", slot: 20, category_id: 2, note: "" },
    ]);

    const records = await sqlTimeStore.listRange("2026-09-01", "2026-09-30");

    expect(select).toHaveBeenCalledTimes(1);
    const [sql, params] = select.mock.calls[0];
    expect(sql).toContain("date >= $1");
    expect(sql).toContain("date <= $2");
    expect(sql).toContain("ORDER BY date ASC, slot ASC");
    expect(params).toEqual(["2026-09-01", "2026-09-30"]);
    expect(records).toEqual([
      { date: "2026-09-01", slot: 32, category_id: 1, note: "a" },
      { date: "2026-09-03", slot: 20, category_id: 2, note: "" },
    ]);
  });

  it("clears a block by painting it with no category", async () => {
    select.mockResolvedValue([
      { slot: 36, category_id: 2, note: "Meeting" },
      { slot: 37, category_id: 2, note: "Meeting" },
    ]);
    const remaining = await sqlTimeStore.clearBlock("2026-09-03", 36, 38);
    expect(remaining).toEqual([]);
  });
});

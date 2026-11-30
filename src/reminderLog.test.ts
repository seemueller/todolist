import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ value: false }));
const invoke = vi.hoisted(() => vi.fn());

vi.mock("./sqlClient", () => ({ isTauri: () => tauri.value }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { recordReminder } from "./reminderLog";
import type { ReminderTodo } from "./dueReminder";

const TODO: ReminderTodo = {
  id: 4711,
  title: "Rechnung",
  category: "Privat",
  status: "todo",
  recurrence: "monthly",
  due_date: "2026-11-30",
  description: "",
};

describe("recordReminder", () => {
  beforeEach(() => {
    tauri.value = true;
    invoke.mockReset();
  });

  it("tut im Browser nichts", async () => {
    tauri.value = false;
    await recordReminder("2026-11-30", [TODO]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("ruft den Command mit Tag und Aufgaben", async () => {
    invoke.mockResolvedValue(7);
    await recordReminder("2026-11-30", [TODO]);
    expect(invoke).toHaveBeenCalledWith("record_reminder", {
      day: "2026-11-30",
      todos: [TODO],
    });
  });

  it("schluckt einen Fehler des Commands", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValue("kaputt");
    await expect(recordReminder("2026-11-30", [TODO])).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

import { describe, it, expect, beforeEach, vi } from "vitest";

const select = vi.fn();
vi.mock("./sqlClient", () => ({
  isTauri: () => true,
  getDb: () => Promise.resolve({ select }),
}));

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

import { sqlBackupStore } from "./backupStoreSql";
import { BackupData } from "./backupFormat";

/** Antwortet je nach Abfrage mit den passenden Zeilen. */
function answer(rows: {
  categories?: unknown[];
  todos?: unknown[];
  slots?: unknown[];
  settings?: unknown[];
}) {
  select.mockImplementation((sql: string) => {
    if (sql.includes("FROM categories")) return Promise.resolve(rows.categories ?? []);
    if (sql.includes("FROM todos")) return Promise.resolve(rows.todos ?? []);
    if (sql.includes("FROM time_slots")) return Promise.resolve(rows.slots ?? []);
    if (sql.includes("FROM time_settings")) return Promise.resolve(rows.settings ?? []);
    return Promise.reject(new Error(`unerwartete Abfrage ${sql}`));
  });
}

describe("sqlBackupStore", () => {
  beforeEach(() => {
    select.mockReset();
    invoke.mockReset();
  });

  it("exportiert alle Tabellen samt Papierkorb und Tags", async () => {
    answer({
      categories: [{ id: 1, name: "Kunde", color: "#111111", created_at: "c", time_kind: "external" }],
      todos: [
        {
          id: 10,
          title: "A",
          description: "d",
          status: "todo",
          type: "story",
          tags: '["zebra","Alpha"]',
          created_at: "t",
          due_date: null,
          category_id: 1,
          board_order: 1.5,
          deleted_at: "2026-11-01T00:00:00.000Z",
          completed_at: "2026-10-01T00:00:00.000Z",
          recurrence: null,
          recurrence_anchor: null,
        },
      ],
      slots: [{ date: "2026-11-30", slot: 4, category_id: 1, note: "n", todo_id: 10 }],
      settings: [{ target_slots_per_day: 28, show_weekend: 1 }],
    });

    const data = await sqlBackupStore.exportData();

    expect(data).toEqual<BackupData>({
      categories: [{ id: 1, name: "Kunde", color: "#111111", created_at: "c", time_kind: "external" }],
      todos: [
        {
          id: 10,
          title: "A",
          description: "d",
          status: "todo",
          type: "story",
          tags: ["alpha", "zebra"],
          created_at: "t",
          due_date: null,
          category_id: 1,
          board_order: 1.5,
          deleted_at: "2026-11-01T00:00:00.000Z",
          completed_at: "2026-10-01T00:00:00.000Z",
          recurrence: null,
          recurrence_anchor: null,
        },
      ],
      time_slots: [{ date: "2026-11-30", slot: 4, category_id: 1, note: "n", todo_id: 10 }],
      time_settings: { target_slots_per_day: 28, show_weekend: true },
    });
    const todoQuery = select.mock.calls.map(([sql]) => sql as string).find((sql) => sql.includes("FROM todos"));
    expect(todoQuery).not.toContain("deleted_at IS NULL");
  });

  it("liest keinen Token mit", async () => {
    answer({});
    await sqlBackupStore.exportData();
    for (const [sql] of select.mock.calls) expect(sql).not.toContain("app_settings");
  });

  it("schreibt Unbekanntes so, wie die App es zeigt", async () => {
    answer({
      categories: [{ id: 1, name: "K", color: "#111111", created_at: "c", time_kind: null }],
      todos: [
        {
          id: 1, title: "A", description: null, status: "todo", type: "epic", tags: null,
          created_at: "t", due_date: null, category_id: null, board_order: null, deleted_at: null,
        },
      ],
    });
    const data = await sqlBackupStore.exportData();
    expect(data.categories[0].time_kind).toBe("internal");
    expect(data.todos[0]).toMatchObject({
      type: "task",
      description: "",
      tags: [],
      board_order: 0,
      completed_at: null,
      recurrence: null,
      recurrence_anchor: null,
    });
  });

  it("importiert ueber den Tauri-Command, mit Zeitstempel fuer die Sicherung", async () => {
    invoke.mockResolvedValue(undefined);
    const data: BackupData = {
      categories: [],
      todos: [],
      time_slots: [],
      time_settings: { target_slots_per_day: 32, show_weekend: false },
    };

    await sqlBackupStore.importData(data);

    expect(invoke).toHaveBeenCalledWith("import_backup", {
      data,
      stamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}-\d{6}$/),
    });
  });

  it("reicht einen Fehler des Commands weiter", async () => {
    invoke.mockRejectedValue("Sicherung vor dem Import fehlgeschlagen");
    await expect(
      sqlBackupStore.importData({
        categories: [],
        todos: [],
        time_slots: [],
        time_settings: { target_slots_per_day: 32, show_weekend: false },
      })
    ).rejects.toBe("Sicherung vor dem Import fehlgeschlagen");
  });
});

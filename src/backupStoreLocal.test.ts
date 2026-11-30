import { describe, it, expect, beforeEach, vi } from "vitest";
import { localBackupStore } from "./backupStoreLocal";
import { localTodoStore } from "./todoStoreLocal";
import { localTimeStore } from "./timeStoreLocal";
import { BackupData, parseBackup, serializeBackup, buildBackupFile } from "./backupFormat";

function data(): BackupData {
  return {
    categories: [
      { id: 1, name: "Kunde", color: "#7cc3f7", created_at: "c1", time_kind: "external" },
    ],
    todos: [
      {
        id: 10,
        title: "Offen",
        description: "Text",
        status: "done",
        type: "bug",
        tags: ["a", "b"],
        created_at: "2026-02-01T00:00:00.000Z",
        due_date: "2026-12-24",
        category_id: 1,
        board_order: 2,
        deleted_at: null,
        completed_at: "2026-11-29T08:00:00.000Z",
        recurrence: "monthly",
        recurrence_anchor: null,
      },
      {
        id: 11,
        title: "Im Papierkorb",
        description: "",
        status: "todo",
        type: "task",
        tags: [],
        created_at: "2026-02-02T00:00:00.000Z",
        due_date: null,
        category_id: null,
        board_order: 0,
        deleted_at: "2026-11-01T10:00:00.000Z",
        completed_at: null,
        recurrence: null,
        recurrence_anchor: null,
      },
    ],
    time_slots: [{ date: "2026-11-30", slot: 32, category_id: 1, note: "Call", todo_id: 11 }],
    time_settings: { target_slots_per_day: 30, show_weekend: true },
  };
}

describe("localBackupStore", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("ersetzt den ganzen Bestand und die Stores lesen ihn danach", async () => {
    await localTodoStore.addCategory("Alt", "#000000");
    await localTodoStore.addTodo("Alte Aufgabe", null, null);
    await localTimeStore.saveDay("2026-01-01", [{ slot: 1, category_id: 1, note: "", todo_id: null }]);

    await localBackupStore.importData(data());

    const todos = await localTodoStore.listTodos();
    expect(todos).toHaveLength(1);
    expect(todos[0]).toMatchObject({
      id: 10,
      title: "Offen",
      done: true,
      status: "done",
      type: "bug",
      tags: ["a", "b"],
      category_name: "Kunde",
      category_color: "#7cc3f7",
      completed_at: "2026-11-29T08:00:00.000Z",
      recurrence: "monthly",
    });
    const trash = await localTodoStore.listDeletedTodos();
    expect(trash.map((t) => t.id)).toEqual([11]);
    expect((await localTodoStore.listCategories()).map((c) => c.name)).toEqual(["Kunde"]);
    expect(await localTimeStore.listSlots("2026-01-01")).toEqual([]);
    expect(await localTimeStore.listSlots("2026-11-30")).toEqual([
      { slot: 32, category_id: 1, note: "Call", todo_id: 11 },
    ]);
    expect(await localTimeStore.getSettings()).toEqual({ targetSlotsPerDay: 30, showWeekend: true });
  });

  it("exportiert, was es importiert hat -- samt Papierkorb-Zeitstempel", async () => {
    await localBackupStore.importData(data());
    expect(await localBackupStore.exportData()).toEqual(data());
  });

  it("traegt den Ankertag durch Import und Export", async () => {
    const withAnchor = data();
    withAnchor.todos[0].recurrence_anchor = 31;
    await localBackupStore.importData(withAnchor);
    expect((await localBackupStore.exportData()).todos[0].recurrence_anchor).toBe(31);
  });

  it("exportiert eine Wiederholung ohne Faelligkeit nicht -- wie der SQL-Export", async () => {
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 1, title: "Ohne Datum", done: false, status: "todo", created_at: "2026-01-01T00:00:00.000Z",
          due_date: null, category_id: null, category_name: null, category_color: null,
          recurrence: "weekly", recurrence_anchor: 4,
        },
      ])
    );
    const exported = await localBackupStore.exportData();
    expect(exported.todos[0]).toMatchObject({ recurrence: null, recurrence_anchor: null });
    // Sonst lehnte der eigene Import die Datei ab.
    const text = serializeBackup(buildBackupFile(exported, "test", new Date()));
    expect(parseBackup(text).todos[0].recurrence).toBeNull();
  });

  it("liefert eine Datei, die der eigene Import annimmt", async () => {
    await localTodoStore.addCategory("Kunde", "#7cc3f7", "external");
    const cat = (await localTodoStore.listCategories())[0];
    const todo = await localTodoStore.addTodo("Neu", "2026-12-01", cat.id, "x", "story");
    await localTodoStore.updateTodoFields(todo.id, { tags: ["Wichtig"] });
    const gone = await localTodoStore.addTodo("Weg", null, null);
    await localTodoStore.deleteTodo(gone.id);

    const exported = await localBackupStore.exportData();
    const text = serializeBackup(buildBackupFile(exported, "test", new Date()));

    expect(parseBackup(text)).toEqual(exported);
    expect(exported.todos.find((t) => t.id === gone.id)?.deleted_at).toEqual(expect.any(String));
  });

  it("schreibt den alten Stand zurueck, wenn ein Schreiben scheitert", async () => {
    await localTodoStore.addTodo("Bleibt", null, null);
    const before = { ...localStorage };
    const setItem = Storage.prototype.setItem;
    let calls = 0;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      calls += 1;
      // Das dritte Schreiben des Imports scheitert; das Zurueckschreiben
      // danach muss wieder gehen.
      if (calls === 3) throw new Error("QuotaExceededError");
      return setItem.call(this, key, value);
    });

    await expect(localBackupStore.importData(data())).rejects.toThrow("QuotaExceededError");

    vi.restoreAllMocks();
    expect({ ...localStorage }).toEqual(before);
    expect((await localTodoStore.listTodos()).map((t) => t.title)).toEqual(["Bleibt"]);
  });
});

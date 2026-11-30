import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
// Aliased wie in migrations.test.ts: jsdom ersetzt das globale URL.
import { URL as NodeURL } from "node:url";
import { localTodoStore } from "./todoStoreLocal";
import { localTimeStore } from "./timeStoreLocal";
import type { TodoStatus } from "./types";

describe("localTodoStore", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stores a todo and reads it back", async () => {
    const created = await localTodoStore.addTodo("Schreiben", null, null);
    expect(created.title).toBe("Schreiben");
    expect(created.status).toBe("todo");
    expect(created.done).toBe(false);

    const all = await localTodoStore.listTodos();
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(created.id);
  });

  it("keeps done and status consistent", async () => {
    const created = await localTodoStore.addTodo("Testen", null, null);
    const updated = await localTodoStore.updateTodoStatus(created.id, "done");
    expect(updated.done).toBe(true);

    const back = await localTodoStore.updateTodoStatus(created.id, "in_progress");
    expect(back.done).toBe(false);
  });

  it("denormalises the category name onto the todo", async () => {
    const cat = await localTodoStore.addCategory("Kunde", "#a78bfa");
    const todo = await localTodoStore.addTodo("Meeting", null, cat.id);
    expect(todo.category_name).toBe("Kunde");
    expect(todo.category_color).toBe("#a78bfa");
  });

  it("clears the category off a todo when its category is deleted", async () => {
    const cat = await localTodoStore.addCategory("Kunde", "#a78bfa");
    const todo = await localTodoStore.addTodo("Meeting", null, cat.id);

    await localTodoStore.deleteCategory(cat.id);

    const [reloaded] = await localTodoStore.listTodos();
    expect(reloaded.id).toBe(todo.id);
    expect(reloaded.category_id).toBeNull();
    expect(reloaded.category_name).toBeNull();
    expect(reloaded.category_color).toBeNull();
  });

  it("keeps time bookings when their category is deleted", async () => {
    const cat = await localTodoStore.addCategory("Kunde", "#a78bfa");
    await localTimeStore.paintSlots("2026-09-03", [32, 33], cat.id);
    await localTimeStore.setBlockNote("2026-09-03", 32, "Meeting");

    await localTodoStore.deleteCategory(cat.id);

    // Die Buchung ueberlebt mitsamt ihrer jetzt ins Leere zeigenden
    // category_id; die Wochenansicht beschriftet sie mit "Geloeschte
    // Kategorie". Der Desktop-Build muss das seit Migration 9 genauso tun.
    const day = await localTimeStore.listSlots("2026-09-03");
    expect(day).toEqual([
      { slot: 32, category_id: cat.id, note: "Meeting", todo_id: null },
      { slot: 33, category_id: cat.id, note: "Meeting", todo_id: null },
    ]);
  });

  it("keeps time bookings and their todo_id when the todo is purged", async () => {
    const cat = await localTodoStore.addCategory("Kunde", "#a78bfa");
    const todo = await localTodoStore.addTodo("Login", null, cat.id);
    await localTimeStore.paintSlots("2026-09-03", [32, 33], cat.id);
    await localTimeStore.setBlockTodo("2026-09-03", 32, todo.id);

    await localTodoStore.deleteTodo(todo.id);
    await localTodoStore.purgeTodo(todo.id);

    // Wie bei der Kategorie: die Buchung ueberlebt ihre Aufgabe, die Ansicht
    // nennt sie "Geloeschte Aufgabe". Migration 18 hat darum keinen
    // Fremdschluessel.
    const day = await localTimeStore.listSlots("2026-09-03");
    expect(day.map((s) => s.todo_id)).toEqual([todo.id, todo.id]);
    expect(await localTimeStore.countTodoSlots(todo.id)).toBe(2);
  });

  it("sorts categories the way German readers expect", async () => {
    await localTodoStore.addCategory("Zebra", "#000000");
    await localTodoStore.addCategory("Apfel", "#000000");
    await localTodoStore.addCategory("Ärzte", "#000000");

    const names = (await localTodoStore.listCategories()).map((c) => c.name);
    expect(names).toEqual(["Apfel", "Ärzte", "Zebra"]);
  });

  it("sorts case-insensitively across mixed initial case, not just by locale", async () => {
    // A bare localeCompare would pass with Apfel/Ärzte/Zebra above but still
    // fail here: WebKitGTK groups every uppercase-initial name before every
    // lowercase-initial one, so "Ärzte" (uppercase) would sort before
    // "apfel" and "sport" (lowercase) instead of between them.
    await localTodoStore.addCategory("Zebra", "#000000");
    await localTodoStore.addCategory("apfel", "#000000");
    await localTodoStore.addCategory("Ärzte", "#000000");
    await localTodoStore.addCategory("sport", "#000000");

    const names = (await localTodoStore.listCategories()).map((c) => c.name);
    expect(names).toEqual(["apfel", "Ärzte", "sport", "Zebra"]);
  });

  it("rejects creating a category whose name collides case-insensitively", async () => {
    await localTodoStore.addCategory("Ärzte", "#000000");

    await expect(localTodoStore.addCategory("ärzte", "#111111")).rejects.toThrow(
      'Es gibt bereits eine Kategorie "Ärzte".'
    );

    const names = (await localTodoStore.listCategories()).map((c) => c.name);
    expect(names).toEqual(["Ärzte"]);
  });

  it("allows creating a genuinely new category name", async () => {
    await localTodoStore.addCategory("Ärzte", "#000000");
    const created = await localTodoStore.addCategory("Sport", "#111111");
    expect(created.name).toBe("Sport");
  });

  it("allows renaming a category to its own current name in a different case", async () => {
    const cat = await localTodoStore.addCategory("Ärzte", "#000000");
    const updated = await localTodoStore.updateCategory(cat.id, "ärzte", "#111111", "internal");
    expect(updated.name).toBe("ärzte");
    expect(updated.color).toBe("#111111");
  });

  it("rejects renaming a category to another category's name", async () => {
    await localTodoStore.addCategory("Ärzte", "#000000");
    const sport = await localTodoStore.addCategory("Sport", "#111111");

    await expect(localTodoStore.updateCategory(sport.id, "ärzte", "#222222", "internal")).rejects.toThrow(
      'Es gibt bereits eine Kategorie "Ärzte".'
    );

    const reloaded = await localTodoStore.listCategories();
    expect(reloaded.find((c) => c.id === sport.id)?.name).toBe("Sport");
  });

  it("does not let leading or trailing whitespace slip a duplicate past the check", async () => {
    await localTodoStore.addCategory("Ärzte", "#000000");

    await expect(localTodoStore.addCategory("  ärzte  ", "#111111")).rejects.toThrow(
      'Es gibt bereits eine Kategorie "Ärzte".'
    );
  });

  it("does not let a decomposed umlaut slip a duplicate past the check", async () => {
    // "A" plus kombinierendes Trema sieht aus wie "Ä", ist aber eine andere
    // Zeichenfolge. Ohne Normalisierung entstuenden zwei Kategorien, die in der
    // Oberflaeche identisch aussehen.
    await localTodoStore.addCategory("Ärzte", "#000000");

    await expect(localTodoStore.addCategory("A\u0308rzte", "#111111")).rejects.toThrow(
      'Es gibt bereits eine Kategorie "Ärzte".'
    );
  });

  it("stores a decomposed name in its composed form", async () => {
    const created = await localTodoStore.addCategory("A\u0308rzte", "#000000");
    expect(created.name).toBe("Ärzte");
    expect(await localTodoStore.addCategory("Ärzte", "#111111").catch((e) => e.message)).toBe(
      'Es gibt bereits eine Kategorie "Ärzte".'
    );
  });

  it("legt mit time_kind an", async () => {
    const cat = await localTodoStore.addCategory("Kunde X", "#7cc3f7", "external");
    expect(cat.time_kind).toBe("external");
    expect((await localTodoStore.listCategories())[0].time_kind).toBe("external");
  });

  it("legt ohne Angabe als internal an", async () => {
    expect((await localTodoStore.addCategory("Arbeit", "#7cc3f7")).time_kind).toBe("internal");
  });

  it("aendert time_kind", async () => {
    const cat = await localTodoStore.addCategory("Pause", "#7cc3f7");
    const updated = await localTodoStore.updateCategory(cat.id, "Pause", "#7cc3f7", "none");
    expect(updated.time_kind).toBe("none");
    expect((await localTodoStore.listCategories())[0].time_kind).toBe("none");
  });

  it("liest Altbestand ohne time_kind als internal", async () => {
    localStorage.setItem(
      "todolist_categories",
      JSON.stringify([
        { id: 1, name: "Arbeit", color: "#7cc3f7", created_at: "2026-09-16T08:00:00.000Z" },
      ])
    );

    expect((await localTodoStore.listCategories())[0].time_kind).toBe("internal");
  });

  it("creates a todo without a description by default", async () => {
    const todo = await localTodoStore.addTodo("Ohne Text", null);

    expect(todo.description).toBe("");
  });

  it("stores a description given at creation time", async () => {
    const todo = await localTodoStore.addTodo("Mit Text", null, null, "Zeile eins\nZeile zwei");

    expect(todo.description).toBe("Zeile eins\nZeile zwei");
    const [listed] = await localTodoStore.listTodos();
    expect(listed.description).toBe("Zeile eins\nZeile zwei");
  });

  it("reads a legacy entry without the field as an empty description", async () => {
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 1,
          title: "Alt",
          done: false,
          status: "todo",
          priority: "medium",
          created_at: "2026-01-01T00:00:00.000Z",
          due_date: null,
          category_id: null,
          category_name: null,
          category_color: null,
        },
      ]),
    );

    const [todo] = await localTodoStore.listTodos();

    expect(todo.description).toBe("");
  });

  describe("updateTodoFields", () => {
    it("changes a single field and leaves the rest alone", async () => {
      const todo = await localTodoStore.addTodo("Titel", "2026-09-20");

      const updated = await localTodoStore.updateTodoFields(todo.id, {
        description: "Neuer Text",
      });

      expect(updated.description).toBe("Neuer Text");
      expect(updated.title).toBe("Titel");
      expect(updated.due_date).toBe("2026-09-20");
    });

    it("changes several fields at once", async () => {
      const todo = await localTodoStore.addTodo("Alt", null);

      const updated = await localTodoStore.updateTodoFields(todo.id, {
        title: "Neu",
        description: "Text",
        dueDate: "2026-10-01",
      });

      expect(updated).toMatchObject({
        title: "Neu",
        description: "Text",
        due_date: "2026-10-01",
      });
    });

    it("clears the due date and the category with null", async () => {
      const category = await localTodoStore.addCategory("Arbeit", "#7cc3f7");
      const todo = await localTodoStore.addTodo("Titel", "2026-09-20", category.id);

      const updated = await localTodoStore.updateTodoFields(todo.id, {
        dueDate: null,
        categoryId: null,
      });

      expect(updated.due_date).toBeNull();
      expect(updated.category_id).toBeNull();
      expect(updated.category_name).toBeNull();
      expect(updated.category_color).toBeNull();
    });

    it("denormalises name and colour when the category changes", async () => {
      const category = await localTodoStore.addCategory("Arbeit", "#7cc3f7");
      const todo = await localTodoStore.addTodo("Titel", null);

      const updated = await localTodoStore.updateTodoFields(todo.id, {
        categoryId: category.id,
      });

      expect(updated.category_name).toBe("Arbeit");
      expect(updated.category_color).toBe("#7cc3f7");
    });

    it("clears a description with the empty string rather than skipping the field", async () => {
      const todo = await localTodoStore.addTodo("Titel", null);
      await localTodoStore.updateTodoFields(todo.id, { description: "Text" });

      const updated = await localTodoStore.updateTodoFields(todo.id, { description: "" });

      expect(updated.description).toBe("");
    });

    it("returns the todo unchanged for an empty patch", async () => {
      const todo = await localTodoStore.addTodo("Titel", null);

      const updated = await localTodoStore.updateTodoFields(todo.id, {});

      expect(updated).toEqual(todo);
    });

    it("rejects an unknown id", async () => {
      await expect(localTodoStore.updateTodoFields(999, { title: "Neu" })).rejects.toThrow(
        "Todo 999 not found",
      );
    });
  });

  describe("der Papierkorb im localStorage-Store", () => {
    it("nimmt eine gelöschte Aufgabe aus der Liste, behält sie aber gespeichert", async () => {
      const todo = await localTodoStore.addTodo("Weg damit", null);

      await localTodoStore.deleteTodo(todo.id);

      expect(await localTodoStore.listTodos()).toEqual([]);
      const raw = JSON.parse(localStorage.getItem("todolist_todos") ?? "[]");
      expect(raw).toHaveLength(1);
      expect(raw[0].deleted_at).toEqual(expect.any(String));
    });

    it("gibt eine Aufgabe ohne den internen Zeitstempel heraus", async () => {
      const todo = await localTodoStore.addTodo("Bleibt", null);

      const [listed] = await localTodoStore.listTodos();

      expect(listed).toEqual(todo);
      expect("deleted_at" in listed).toBe(false);
    });

    it("nimmt auch einer Aufgabe im Papierkorb die gelöschte Kategorie", async () => {
      const kategorie = await localTodoStore.addCategory("Kunde", "#111111");
      const todo = await localTodoStore.addTodo("Weg damit", null, kategorie.id);
      await localTodoStore.deleteTodo(todo.id);

      await localTodoStore.deleteCategory(kategorie.id);

      const raw = JSON.parse(localStorage.getItem("todolist_todos") ?? "[]");
      expect(raw[0].category_id).toBeNull();
      expect(raw[0].deleted_at).toEqual(expect.any(String));
    });

    it("behandelt eine Aufgabe im Papierkorb wie eine unbekannte Id", async () => {
      const todo = await localTodoStore.addTodo("Weg damit", null);
      await localTodoStore.deleteTodo(todo.id);

      await expect(localTodoStore.toggleTodoDone(todo.id, true)).rejects.toThrow(
        `Todo ${todo.id} not found`
      );
      await expect(localTodoStore.updateTodoDueDate(todo.id, "2026-10-01")).rejects.toThrow(
        `Todo ${todo.id} not found`
      );
    });
  });

  describe("listDeletedTodos und restoreTodo im localStorage-Store", () => {
    it("zeigt zuletzt Gelöschtes zuerst", async () => {
      const erste = await localTodoStore.addTodo("Erste", null);
      const zweite = await localTodoStore.addTodo("Zweite", null);

      await localTodoStore.deleteTodo(erste.id);
      await localTodoStore.deleteTodo(zweite.id);

      const trash = await localTodoStore.listDeletedTodos();
      expect(trash.map((t) => t.title)).toEqual(["Zweite", "Erste"]);
      expect("deleted_at" in trash[0]).toBe(false);
    });

    it("holt eine Aufgabe zurück in die Liste", async () => {
      const todo = await localTodoStore.addTodo("Zurück", null);
      await localTodoStore.deleteTodo(todo.id);

      const restored = await localTodoStore.restoreTodo(todo.id);

      expect(restored).toEqual(todo);
      expect(await localTodoStore.listTodos()).toEqual([todo]);
      expect(await localTodoStore.listDeletedTodos()).toEqual([]);
    });

    it("lehnt das Wiederherstellen einer nicht gelöschten Aufgabe ab", async () => {
      const todo = await localTodoStore.addTodo("Lebt", null);

      await expect(localTodoStore.restoreTodo(todo.id)).rejects.toThrow(
        `Todo ${todo.id} not found`
      );
    });
  });

  describe("purgeTodo und purgeDeletedBefore im localStorage-Store", () => {
    it("entfernt eine Aufgabe unwiederbringlich", async () => {
      const todo = await localTodoStore.addTodo("Endgültig", null);
      await localTodoStore.deleteTodo(todo.id);

      await localTodoStore.purgeTodo(todo.id);

      expect(await localTodoStore.listDeletedTodos()).toEqual([]);
      expect(JSON.parse(localStorage.getItem("todolist_todos") ?? "[]")).toEqual([]);
    });

    it("entfernt nur, was vor dem Stichtag gelöscht wurde", async () => {
      // Zwei Aufgaben von Hand in den Speicher legen, damit die Zeitstempel fest
      // stehen: der Store bekommt den Stichtag herein, er kennt keine Uhr.
      localStorage.setItem(
        "todolist_todos",
        JSON.stringify([
          { id: 1, title: "Alt", description: "", done: false, status: "todo", priority: "medium", created_at: "2026-01-01T00:00:00Z", due_date: null, category_id: null, category_name: null, category_color: null, deleted_at: "2026-01-02T00:00:00Z" },
          { id: 2, title: "Neu", description: "", done: false, status: "todo", priority: "medium", created_at: "2026-01-01T00:00:00Z", due_date: null, category_id: null, category_name: null, category_color: null, deleted_at: "2026-03-01T00:00:00Z" },
        ])
      );

      const removed = await localTodoStore.purgeDeletedBefore("2026-02-01T00:00:00Z");

      expect(removed).toBe(1);
      expect((await localTodoStore.listDeletedTodos()).map((t) => t.title)).toEqual(["Neu"]);
    });

    it("schreibt deleted_at in der Form von toISOString() und vergleicht darüber richtig gegen den Stichtag", async () => {
      // Ein echtes deleteTodo statt eines von Hand gesetzten Zeitstempels:
      // dieser Test soll pruefen, was `now()` in todoStoreLocal.ts tatsaechlich
      // schreibt, nicht nur, dass purgeDeletedBefore mit irgendeiner Form
      // umgehen kann.
      const todo = await localTodoStore.addTodo("Weg damit", null);
      await localTodoStore.deleteTodo(todo.id);

      const raw = JSON.parse(localStorage.getItem("todolist_todos") ?? "[]");
      const deletedAt: string = raw[0].deleted_at;

      // Form von toISOString(): "YYYY-MM-DDTHH:MM:SS.sssZ", 24 Zeichen.
      expect(deletedAt).toHaveLength(24);
      expect(deletedAt[10]).toBe("T");
      expect(deletedAt[19]).toBe(".");
      expect(deletedAt.at(-1)).toBe("Z");

      const anHourLater = new Date(Date.parse(deletedAt) + 60 * 60 * 1000).toISOString();
      const anHourEarlier = new Date(Date.parse(deletedAt) - 60 * 60 * 1000).toISOString();

      expect(await localTodoStore.purgeDeletedBefore(anHourEarlier)).toBe(0);
      expect(await localTodoStore.listDeletedTodos()).toHaveLength(1);

      expect(await localTodoStore.purgeDeletedBefore(anHourLater)).toBe(1);
      expect(await localTodoStore.listDeletedTodos()).toEqual([]);
    });

    it("lässt eine nicht gelöschte Aufgabe vom Stichtag unberührt", async () => {
      const todo = await localTodoStore.addTodo("Lebt", null);

      const removed = await localTodoStore.purgeDeletedBefore("2099-01-01T00:00:00Z");

      expect(removed).toBe(0);
      expect(await localTodoStore.listTodos()).toEqual([todo]);
    });

    it("lässt eine lebende Aufgabe unberührt, statt sie zu entfernen", async () => {
      const todo = await localTodoStore.addTodo("Lebt noch", null);

      await localTodoStore.purgeTodo(todo.id);

      expect(await localTodoStore.listTodos()).toEqual([todo]);
    });

    it("bleibt bei einer unbekannten Id folgenlos", async () => {
      const todo = await localTodoStore.addTodo("Unberührt", null);

      await localTodoStore.purgeTodo(999999);

      expect(await localTodoStore.listTodos()).toEqual([todo]);
    });
  });

  it("starts a new todo at position zero", async () => {
    const created = await localTodoStore.addTodo("Schreiben", null, null);
    expect(created.board_order).toBe(0);
  });

  it("defaults the position of entries written before the column", async () => {
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 1,
          title: "Alt",
          done: false,
          status: "todo",
          priority: "medium",
          created_at: "2026-01-01T00:00:00.000Z",
          due_date: null,
          category_id: null,
          category_name: null,
          category_color: null,
        },
      ])
    );

    const [todo] = await localTodoStore.listTodos();
    expect(todo.board_order).toBe(0);
  });

  it("ignoriert eine gespeicherte Prioritaet aus der Zeit davor", () => {
    // Altbestand traegt das Feld noch; es darf weder stoeren noch
    // durchgereicht werden.
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 9,
          title: "Alt",
          description: "",
          done: false,
          status: "todo",
          type: "task",
          priority: "high",
          created_at: "2026-01-01T00:00:00.000Z",
          due_date: null,
          category_id: null,
          category_name: null,
          category_color: null,
          board_order: 0,
        },
      ])
    );
    return localTodoStore.listTodos().then(([listed]) => {
      expect(listed).not.toHaveProperty("priority");
      expect(listed.title).toBe("Alt");
    });
  });

  it("moves a card inside its lane without touching the status", async () => {
    const created = await localTodoStore.addTodo("Schreiben", null, null);
    const moved = await localTodoStore.updateTodoBoardOrder(created.id, -1.5);

    expect(moved.board_order).toBe(-1.5);
    expect(moved.status).toBe("todo");

    const [reloaded] = await localTodoStore.listTodos();
    expect(reloaded.board_order).toBe(-1.5);
  });

  it("sets status, done and position together", async () => {
    const created = await localTodoStore.addTodo("Schreiben", null, null);
    const moved = await localTodoStore.updateTodoStatusAndOrder(created.id, "done", 2);

    expect(moved.status).toBe("done");
    expect(moved.done).toBe(true);
    expect(moved.board_order).toBe(2);
  });

  it("rejects an unknown id on both new writes", async () => {
    await expect(localTodoStore.updateTodoBoardOrder(99, 1)).rejects.toThrow("Todo 99 not found");
    await expect(localTodoStore.updateTodoStatusAndOrder(99, "todo", 1)).rejects.toThrow(
      "Todo 99 not found"
    );
  });
});

describe("Aufgabentyp", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("legt ohne Angabe eine Aufgabe vom Typ task an", async () => {
    const todo = await localTodoStore.addTodo("Ohne Typ", null);
    expect(todo.type).toBe("task");
  });

  it("legt mit Angabe den gewuenschten Typ an", async () => {
    const todo = await localTodoStore.addTodo("Login kaputt", null, null, "", "bug");
    expect(todo.type).toBe("bug");
    const [listed] = await localTodoStore.listTodos();
    expect(listed.type).toBe("bug");
  });

  it("aendert den Typ ueber den Patch", async () => {
    const todo = await localTodoStore.addTodo("Wird Story", null);
    const updated = await localTodoStore.updateTodoFields(todo.id, { type: "story" });
    expect(updated.type).toBe("story");
    const [listed] = await localTodoStore.listTodos();
    expect(listed.type).toBe("story");
  });

  it("laesst den Typ stehen, wenn der Patch ihn nicht nennt", async () => {
    const todo = await localTodoStore.addTodo("Bleibt Bug", null, null, "", "bug");
    const updated = await localTodoStore.updateTodoFields(todo.id, { title: "Neuer Titel" });
    expect(updated.type).toBe("bug");
  });

  it("macht einen Altbestand ohne Typ zur Aufgabe", async () => {
    // Eintrag aus der Zeit vor der Spalte, direkt in den Speicher geschrieben.
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 7,
          title: "Alt",
          description: "",
          done: false,
          status: "todo",
          priority: "medium",
          created_at: "2026-01-01T00:00:00.000Z",
          due_date: null,
          category_id: null,
          category_name: null,
          category_color: null,
          board_order: 0,
        },
      ])
    );
    const [listed] = await localTodoStore.listTodos();
    expect(listed.type).toBe("task");
  });

  it("macht einen unbekannten Typ zur Aufgabe", async () => {
    // Von Hand geschriebener localStorage -- der Wert gehoert zu keinem der
    // drei Typen. Ohne Rueckfall liefe "epic" bis in die Oberflaeche durch.
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 8,
          title: "Krumm",
          description: "",
          done: false,
          status: "todo",
          type: "epic",
          priority: "medium",
          created_at: "2026-01-01T00:00:00.000Z",
          due_date: null,
          category_id: null,
          category_name: null,
          category_color: null,
          board_order: 0,
        },
      ])
    );
    const [listed] = await localTodoStore.listTodos();
    expect(listed.type).toBe("task");
  });
});

describe("localTodoStore tags", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("starts a new todo without tags", async () => {
    const todo = await localTodoStore.addTodo("A", null);
    expect(todo.tags).toEqual([]);
  });

  it("replaces the tags through updateTodoFields, normalized and sorted", async () => {
    const todo = await localTodoStore.addTodo("A", null);
    const updated = await localTodoStore.updateTodoFields(todo.id, {
      tags: ["Zebra", " alpha ", "ALPHA"],
    });
    expect(updated.tags).toEqual(["alpha", "zebra"]);
    const [listed] = await localTodoStore.listTodos();
    expect(listed.tags).toEqual(["alpha", "zebra"]);
  });

  it("leaves the tags alone when the patch does not name them", async () => {
    const todo = await localTodoStore.addTodo("A", null);
    await localTodoStore.updateTodoFields(todo.id, { tags: ["frontend"] });
    const updated = await localTodoStore.updateTodoFields(todo.id, { title: "B" });
    expect(updated.tags).toEqual(["frontend"]);
  });

  it("clears the tags with an empty list", async () => {
    const todo = await localTodoStore.addTodo("A", null);
    await localTodoStore.updateTodoFields(todo.id, { tags: ["frontend"] });
    const updated = await localTodoStore.updateTodoFields(todo.id, { tags: [] });
    expect(updated.tags).toEqual([]);
  });

  it("keeps the tags through trash and restore", async () => {
    const todo = await localTodoStore.addTodo("A", null);
    await localTodoStore.updateTodoFields(todo.id, { tags: ["frontend"] });
    await localTodoStore.deleteTodo(todo.id);
    const restored = await localTodoStore.restoreTodo(todo.id);
    expect(restored.tags).toEqual(["frontend"]);
  });

  it("lists tags of todos in the trash, but not of purged ones", async () => {
    const a = await localTodoStore.addTodo("A", null);
    await localTodoStore.updateTodoFields(a.id, { tags: ["frontend"] });
    const b = await localTodoStore.addTodo("B", null);
    await localTodoStore.updateTodoFields(b.id, { tags: ["alt", "frontend"] });
    await localTodoStore.deleteTodo(b.id);

    expect(await localTodoStore.listTags()).toEqual(["alt", "frontend"]);

    await localTodoStore.purgeTodo(b.id);
    expect(await localTodoStore.listTags()).toEqual(["frontend"]);
  });

  it("reads an entry written before tags existed as untagged", async () => {
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 1, title: "Alt", done: false, created_at: "2026-01-01T00:00:00.000Z",
          due_date: null, category_id: null, category_name: null, category_color: null,
        },
      ])
    );
    const [todo] = await localTodoStore.listTodos();
    expect(todo.tags).toEqual([]);
  });
});

describe("localTodoStore completed_at", () => {
  const NOW = "2026-11-30T13:05:00.000Z";

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function seed(status: TodoStatus, completedAt: string | null | undefined): void {
    const record: Record<string, unknown> = {
      id: 1,
      title: "Alt",
      description: "",
      done: status === "done",
      status,
      type: "task",
      tags: [],
      created_at: "2026-11-01T10:00:00.000Z",
      due_date: null,
      category_id: null,
      category_name: null,
      category_color: null,
      board_order: 0,
    };
    if (completedAt !== undefined) record.completed_at = completedAt;
    localStorage.setItem("todolist_todos", JSON.stringify([record]));
  }

  // Dieselbe Tabelle wie in types.test.ts und src-tauri/src/mcp/store.rs.
  const CASES = JSON.parse(
    readFileSync(new NodeURL("../src-tauri/src/completed_cases.json", import.meta.url), "utf8")
  ) as {
    before: TodoStatus;
    before_completed_at: string | null;
    after: TodoStatus;
    expected: "now" | "unchanged" | null;
  }[];

  it.each(CASES)(
    "updateTodoStatus: $before ($before_completed_at) -> $after ergibt $expected",
    async ({ before, before_completed_at, after, expected }) => {
      seed(before, before_completed_at);
      const updated = await localTodoStore.updateTodoStatus(1, after);
      const want = expected === "now" ? NOW : expected === "unchanged" ? before_completed_at : null;
      expect(updated.completed_at).toBe(want);
      const [stored] = await localTodoStore.listTodos();
      expect(stored.completed_at).toBe(want);
    }
  );

  it("legt neue Aufgaben ohne Zeitpunkt an", async () => {
    const todo = await localTodoStore.addTodo("Neu", null);
    expect(todo.completed_at).toBeNull();
  });

  it("toggleTodoDone setzt beim Abhaken und leert beim Wiederoeffnen", async () => {
    seed("todo", null);
    expect((await localTodoStore.toggleTodoDone(1, true)).completed_at).toBe(NOW);
    expect((await localTodoStore.toggleTodoDone(1, false)).completed_at).toBeNull();
  });

  it("updateTodoStatusAndOrder folgt derselben Regel", async () => {
    seed("in_progress", null);
    const done = await localTodoStore.updateTodoStatusAndOrder(1, "done", 3);
    expect(done.completed_at).toBe(NOW);
    expect(done.board_order).toBe(3);

    // Ein Zug innerhalb der Erledigt-Spalte verschiebt den Zeitpunkt nicht.
    vi.setSystemTime(new Date("2026-12-01T09:00:00.000Z"));
    const moved = await localTodoStore.updateTodoStatusAndOrder(1, "done", 1);
    expect(moved.completed_at).toBe(NOW);
  });

  it("liest Eintraege aus der Zeit vor der Spalte als ohne Zeitpunkt", async () => {
    seed("done", undefined);
    const [todo] = await localTodoStore.listTodos();
    expect(todo.done).toBe(true);
    expect(todo.completed_at).toBeNull();
  });

  it("updateTodoFields laesst den Zeitpunkt stehen", async () => {
    seed("done", "2026-11-02T08:15:00.000Z");
    const updated = await localTodoStore.updateTodoFields(1, { title: "Neu" });
    expect(updated.completed_at).toBe("2026-11-02T08:15:00.000Z");
  });

  it("Papierkorb und Wiederherstellen lassen den Zeitpunkt stehen", async () => {
    seed("done", "2026-11-02T08:15:00.000Z");
    await localTodoStore.deleteTodo(1);
    const restored = await localTodoStore.restoreTodo(1);
    expect(restored.completed_at).toBe("2026-11-02T08:15:00.000Z");
  });
});

describe("wiederkehrende Aufgaben im localStorage-Store", () => {
  beforeEach(() => {
    localStorage.clear();
    // Nur Date faken: die Faelligkeit der Folgeaufgabe haengt am lokalen Heute.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 30, 9, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function recurring(recurrence: "weekly" | "monthly" = "weekly") {
    const cat = await localTodoStore.addCategory("Büro", "#7cc3f7");
    const todo = await localTodoStore.addTodo("Timesheet", "2026-11-30", cat.id, "Stunden", "story");
    return localTodoStore.updateTodoFields(todo.id, { tags: ["zeit"], recurrence });
  }

  it("liest einen alten Eintrag ohne recurrence als einmalig", async () => {
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 1, title: "Alt", done: false, created_at: "2026-01-01T00:00:00.000Z",
          due_date: null, category_id: null, category_name: null, category_color: null,
        },
      ])
    );
    const [todo] = await localTodoStore.listTodos();
    expect(todo.recurrence).toBeNull();
  });

  it("setzt und leert die Wiederholung ueber updateTodoFields", async () => {
    const todo = await recurring();
    expect(todo.recurrence).toBe("weekly");
    const cleared = await localTodoStore.updateTodoFields(todo.id, { recurrence: null });
    expect(cleared.recurrence).toBeNull();
  });

  it("legt beim Abhaken die Folgeaufgabe an und meldet sie", async () => {
    const todo = await recurring();
    // Die Uhr steht -- ohne Vorruecken entschiede bei gleichem created_at die
    // zufaellige Id ueber die Reihenfolge.
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0));
    const result = await localTodoStore.toggleTodoDone(todo.id, true);

    expect(result.status).toBe("done");
    expect(result.recurrence).toBeNull();
    expect(result.completed_at).toBe(new Date(2026, 10, 30, 10, 0).toISOString());
    const followUp = result.followUp;
    expect(followUp).toMatchObject({
      completed_at: null,
      title: "Timesheet",
      description: "Stunden",
      type: "story",
      tags: ["zeit"],
      status: "todo",
      done: false,
      due_date: "2026-12-07",
      category_id: todo.category_id,
      category_name: "Büro",
      recurrence: "weekly",
      board_order: 0,
    });
    expect(followUp?.id).not.toBe(todo.id);

    const all = await localTodoStore.listTodos();
    expect(all.map((t) => t.id)).toEqual([followUp?.id, todo.id]);
    // Was der Store zurueckgibt, ist auch das, was er beim Laden liefert.
    expect(all[0]).toEqual(followUp);
  });

  it("erzeugt die Folgeaufgabe auch ueber das Brett und updateTodoStatus", async () => {
    const a = await recurring("monthly");
    const viaBoard = await localTodoStore.updateTodoStatusAndOrder(a.id, "done", 3);
    expect(viaBoard.board_order).toBe(3);
    // Ankertag 30 (Tag der Faelligkeit beim Setzen der Wiederholung).
    expect(viaBoard.followUp?.due_date).toBe("2026-12-30");
    expect(viaBoard.followUp?.board_order).toBe(0);

    const b = await localTodoStore.addTodo("B", "2026-11-01", null);
    await localTodoStore.updateTodoFields(b.id, { recurrence: "weekly" });
    const viaStatus = await localTodoStore.updateTodoStatus(b.id, "done");
    // Verpasste Termine werden nicht nachgeholt: der naechste ab heute.
    expect(viaStatus.followUp?.due_date).toBe("2026-12-06");
  });

  it("erzeugt beim Wieder-Oeffnen und erneuten Erledigen keine zweite Folgeaufgabe", async () => {
    const todo = await recurring();
    await localTodoStore.toggleTodoDone(todo.id, true);
    await localTodoStore.toggleTodoDone(todo.id, false);
    const again = await localTodoStore.toggleTodoDone(todo.id, true);

    expect(again.followUp).toBeUndefined();
    expect(await localTodoStore.listTodos()).toHaveLength(2);
  });

  it("vergibt der Folgeaufgabe eine eigene Id, auch in derselben Millisekunde", async () => {
    // Zeit steht still, der Zufall liefert immer 0: frueher bekamen Aufgabe
    // und Folgeaufgabe dann dieselbe Id.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const todo = await recurring();
      const done = await localTodoStore.toggleTodoDone(todo.id, true);
      expect(done.followUp?.id).toBeDefined();
      expect(done.followUp?.id).not.toBe(todo.id);
      const ids = (await localTodoStore.listTodos()).map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      random.mockRestore();
    }
  });

  it("erzeugt nichts, wenn eine schon erledigte Aufgabe erneut erledigt wird", async () => {
    const todo = await localTodoStore.addTodo("Fertig", "2026-11-30", null);
    await localTodoStore.updateTodoStatus(todo.id, "done");
    await localTodoStore.updateTodoFields(todo.id, { recurrence: "daily" });
    const again = await localTodoStore.updateTodoStatus(todo.id, "done");
    expect(again.followUp).toBeUndefined();
    expect(again.recurrence).toBe("daily");
  });

  it("haelt mit dem Ankertag das Monatsende ueber den Februar", async () => {
    vi.setSystemTime(new Date(2026, 0, 31, 9, 0));
    const todo = await localTodoStore.addTodo("Reisekosten", "2026-01-31", null);
    await localTodoStore.updateTodoFields(todo.id, { recurrence: "monthly" });
    const dues: string[] = [];
    let id = todo.id;
    for (const day of [31, 28 + 28, 28 + 31 + 31]) {
      vi.setSystemTime(new Date(2026, 0, day, 10, 0));
      const result = await localTodoStore.toggleTodoDone(id, true);
      dues.push(result.followUp?.due_date ?? "keine");
      id = result.followUp?.id ?? id;
    }
    expect(dues).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"]);
  });

  it("verschiebt den Anker mit der Faelligkeit einer wiederkehrenden Aufgabe", async () => {
    const todo = await localTodoStore.addTodo("Miete", "2026-11-30", null);
    await localTodoStore.updateTodoFields(todo.id, { recurrence: "monthly" });
    await localTodoStore.updateTodoFields(todo.id, { dueDate: "2026-11-15" });
    const result = await localTodoStore.toggleTodoDone(todo.id, true);
    expect(result.followUp?.due_date).toBe("2026-12-15");
  });

  it("gibt den Anker nicht nach aussen", async () => {
    const todo = await recurring("monthly");
    expect("recurrence_anchor" in todo).toBe(false);
    const [listed] = await localTodoStore.listTodos();
    expect("recurrence_anchor" in listed).toBe(false);
  });

  it("erledigt bei kaputter Faelligkeit ohne Folgeaufgabe und ohne Wiederholung", async () => {
    localStorage.setItem(
      "todolist_todos",
      JSON.stringify([
        {
          id: 1, title: "Kaputt", done: false, status: "todo", created_at: "2026-01-01T00:00:00.000Z",
          due_date: "2026-02-30", category_id: null, category_name: null, category_color: null,
          recurrence: "monthly",
        },
      ])
    );
    const result = await localTodoStore.toggleTodoDone(1, true);
    expect(result.followUp).toBeUndefined();
    expect(result.status).toBe("done");
    expect(result.recurrence).toBeNull();
    expect(await localTodoStore.listTodos()).toHaveLength(1);
  });

  it("laesst das Ergebnis ohne followUp-Schluessel, wenn nichts entsteht", async () => {
    const todo = await localTodoStore.addTodo("Einmalig", null, null);
    const result = await localTodoStore.toggleTodoDone(todo.id, true);
    expect("followUp" in result).toBe(false);
  });
});

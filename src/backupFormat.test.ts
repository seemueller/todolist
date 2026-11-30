import { describe, it, expect } from "vitest";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BackupData,
  BackupFormatError,
  buildBackupFile,
  exportFileName,
  localStampKey,
  parseBackup,
  serializeBackup,
  summarizeBackup,
} from "./backupFormat";

function sample(): BackupData {
  return {
    categories: [
      { id: 1, name: "Kunde", color: "#7cc3f7", created_at: "2026-01-01T00:00:00.000Z", time_kind: "external" },
      { id: 2, name: "Ärzte", color: "#ffd43b", created_at: "2026-01-02T00:00:00.000Z", time_kind: "none" },
    ],
    todos: [
      {
        id: 10,
        title: "Angebot schreiben",
        description: "Zeile 1\nZeile 2",
        status: "in_progress",
        type: "story",
        tags: ["kunde-a", "wichtig"],
        created_at: "2026-02-01T00:00:00.000Z",
        due_date: "2026-12-24",
        category_id: 1,
        board_order: 1.5,
        deleted_at: null,
        completed_at: null,
        recurrence: "weekly",
        recurrence_anchor: null,
      },
      {
        id: 11,
        title: "Alt",
        description: "",
        status: "done",
        type: "bug",
        tags: [],
        created_at: "2026-02-02T00:00:00.000Z",
        due_date: null,
        category_id: null,
        board_order: 0,
        deleted_at: "2026-11-01T10:00:00.000Z",
        completed_at: "2026-10-31T09:00:00.000Z",
        recurrence: null,
        recurrence_anchor: null,
      },
    ],
    time_slots: [
      { date: "2026-11-30", slot: 32, category_id: 1, note: "Call", todo_id: 10 },
      // Zeigt auf eine geloeschte Kategorie und eine geloeschte Aufgabe -- erlaubt.
      { date: "2026-11-30", slot: 33, category_id: 99, note: "", todo_id: 777 },
    ],
    time_settings: { target_slots_per_day: 30, show_weekend: true },
  };
}

function fileText(data: BackupData = sample(), extra: Record<string, unknown> = {}): string {
  return serializeBackup({
    ...buildBackupFile(data, "0.22.2", new Date("2026-11-30T10:00:00.000Z")),
    ...extra,
  } as never);
}

/** Ein Rohobjekt, das sich gezielt kaputt machen laesst. */
function rawFile(): Record<string, unknown> {
  return JSON.parse(fileText());
}

function expectError(text: string, needle: RegExp) {
  try {
    parseBackup(text);
  } catch (error) {
    expect(error).toBeInstanceOf(BackupFormatError);
    expect((error as Error).message).toMatch(needle);
    return;
  }
  throw new Error("parseBackup should have thrown");
}

describe("buildBackupFile / serializeBackup", () => {
  it("traegt Format, Version, App-Version und Zeitpunkt", () => {
    const file = JSON.parse(fileText());
    expect(file.format).toBe(BACKUP_FORMAT);
    expect(file.format_version).toBe(BACKUP_FORMAT_VERSION);
    expect(file.app_version).toBe("0.22.2");
    expect(file.exported_at).toBe("2026-11-30T10:00:00.000Z");
  });

  it("enthaelt keinen MCP-Token und keine abgeleiteten Felder", () => {
    const text = fileText();
    expect(text).not.toContain("mcp_token");
    expect(text).not.toContain("category_name");
    expect(text).not.toContain("\"done\":");
  });
});

describe("parseBackup", () => {
  it("liest eine exportierte Datei unveraendert zurueck", () => {
    expect(parseBackup(fileText())).toEqual(sample());
  });

  it("ignoriert unbekannte Felder auf jeder Ebene", () => {
    const raw = rawFile();
    raw.kommt_spaeter = { x: 1 };
    (raw.todos as Record<string, unknown>[])[0].noch_unbekannt = "2026-11-30T00:00:00Z";
    (raw.todos as Record<string, unknown>[])[0].kuenftig = { every: "week" };
    (raw.time_slots as Record<string, unknown>[])[0].kommt_auch = 10;
    (raw.categories as Record<string, unknown>[])[0].icon = "stern";
    expect(parseBackup(JSON.stringify(raw))).toEqual(sample());
  });

  it("setzt fehlende Felder mit Vorgabewert auf den Wert der Spalte", () => {
    const raw = rawFile();
    const todo = (raw.todos as Record<string, unknown>[])[0];
    delete todo.description;
    delete todo.type;
    delete todo.tags;
    delete todo.board_order;
    delete todo.deleted_at;
    delete todo.due_date;
    delete todo.completed_at;
    delete todo.recurrence;
    delete (raw.time_slots as Record<string, unknown>[])[0].todo_id;
    delete (raw.categories as Record<string, unknown>[])[0].time_kind;
    delete (raw.time_slots as Record<string, unknown>[])[0].note;
    delete raw.time_settings;
    const data = parseBackup(JSON.stringify(raw));
    expect(data.todos[0]).toMatchObject({
      description: "",
      type: "task",
      tags: [],
      board_order: 0,
      deleted_at: null,
      due_date: null,
      completed_at: null,
      recurrence: null,
      recurrence_anchor: null,
    });
    expect(data.time_slots[0].todo_id).toBeNull();
    expect(data.categories[0].time_kind).toBe("internal");
    expect(data.time_slots[0].note).toBe("");
    expect(data.time_settings).toEqual({ target_slots_per_day: 32, show_weekend: false });
  });

  it("normalisiert Tags und Kategorienamen", () => {
    const raw = rawFile();
    (raw.todos as Record<string, unknown>[])[0].tags = ["  Kunde A ", "WICHTIG", "wichtig"];
    (raw.categories as Record<string, unknown>[])[0].name = "  Kunde  ";
    const data = parseBackup(JSON.stringify(raw));
    expect(data.todos[0].tags).toEqual(["kunde-a", "wichtig"]);
    expect(data.categories[0].name).toBe("Kunde");
  });

  it("liest einen Export aus 0.22 ohne completed_at, recurrence und todo_id", () => {
    const raw = rawFile();
    for (const todo of raw.todos as Record<string, unknown>[]) {
      delete todo.completed_at;
      delete todo.recurrence;
    }
    for (const slot of raw.time_slots as Record<string, unknown>[]) delete slot.todo_id;
    const data = parseBackup(JSON.stringify(raw));
    expect(data.todos.map((t) => [t.completed_at, t.recurrence])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(data.time_slots.map((s) => s.todo_id)).toEqual([null, null]);
  });

  it("lehnt eine unbekannte Wiederholung und eine ohne Faelligkeit ab", () => {
    const a = rawFile();
    (a.todos as Record<string, unknown>[])[0].recurrence = "hourly";
    expectError(JSON.stringify(a), /Aufgabe 1: "recurrence" ist "hourly"; erlaubt sind daily/);
    const b = rawFile();
    (b.todos as Record<string, unknown>[])[0].due_date = null;
    expectError(JSON.stringify(b), /Aufgabe 1: eine wiederkehrende Aufgabe braucht eine Fälligkeit/);
  });

  it("liest den Ankertag und lehnt einen ausserhalb von 1-31 ab", () => {
    const a = rawFile();
    (a.todos as Record<string, unknown>[])[0].recurrence_anchor = 31;
    expect(parseBackup(JSON.stringify(a)).todos[0].recurrence_anchor).toBe(31);
    const b = rawFile();
    (b.todos as Record<string, unknown>[])[0].recurrence_anchor = 32;
    expectError(JSON.stringify(b), /Aufgabe 1: "recurrence_anchor" muss ein Tag zwischen 1 und 31 sein/);
  });

  it("lehnt kaputtes JSON ab", () => {
    expectError("{nicht json", /kein gültiges JSON/);
  });

  it("lehnt eine fremde Datei ab", () => {
    expectError(JSON.stringify({ todos: [] }), /keine Datensicherung/);
  });

  it("lehnt eine neuere Formatversion ab", () => {
    expectError(fileText(sample(), { format_version: 2 }), /neueren Version.*Format 2/);
  });

  it("lehnt einen fehlenden Abschnitt ab", () => {
    const raw = rawFile();
    delete raw.todos;
    expectError(JSON.stringify(raw), /"todos".*fehlt/);
  });

  it("lehnt einen unbekannten Status ab und nennt die Stelle", () => {
    const raw = rawFile();
    (raw.todos as Record<string, unknown>[])[1].status = "fertig";
    expectError(JSON.stringify(raw), /Aufgabe 2: "status" ist "fertig"; erlaubt sind waiting, todo/);
  });

  it("lehnt einen unbekannten Typ und eine unbekannte Zeitart ab", () => {
    const a = rawFile();
    (a.todos as Record<string, unknown>[])[0].type = "epic";
    expectError(JSON.stringify(a), /"type" ist "epic"/);
    const b = rawFile();
    (b.categories as Record<string, unknown>[])[0].time_kind = "billable";
    expectError(JSON.stringify(b), /Kategorie 1: "time_kind"/);
  });

  it("lehnt ein Tag ab, das verworfen wuerde", () => {
    const raw = rawFile();
    (raw.todos as Record<string, unknown>[])[0].tags = ["ok", "   "];
    expectError(JSON.stringify(raw), /kein gültiges Tag/);
  });

  it("lehnt doppelte Kategorienamen ab, auch wenn sie sich nur in der Schreibung unterscheiden", () => {
    const raw = rawFile();
    (raw.categories as Record<string, unknown>[])[1].name = "kunde";
    expectError(JSON.stringify(raw), /gibt es schon als "Kunde"/);
  });

  it("lehnt doppelte Ids ab", () => {
    const raw = rawFile();
    (raw.todos as Record<string, unknown>[])[1].id = 10;
    expectError(JSON.stringify(raw), /Id 10 kommt mehrfach vor/);
  });

  it("lehnt einen Verweis auf eine fehlende Kategorie ab", () => {
    const raw = rawFile();
    (raw.todos as Record<string, unknown>[])[0].category_id = 42;
    expectError(JSON.stringify(raw), /Kategorie 42, die in der Datei fehlt/);
  });

  it("lehnt ein ungueltiges Datum ab", () => {
    const a = rawFile();
    (a.todos as Record<string, unknown>[])[0].due_date = "2026-02-30";
    expectError(JSON.stringify(a), /Fälligkeit "2026-02-30"/);
    const b = rawFile();
    (b.time_slots as Record<string, unknown>[])[0].date = "30.11.2026";
    expectError(JSON.stringify(b), /Zeitbuchung 1: "30.11.2026"/);
  });

  it("lehnt einen Slot ausserhalb des Tages und doppelte Buchungen ab", () => {
    const a = rawFile();
    (a.time_slots as Record<string, unknown>[])[0].slot = 96;
    expectError(JSON.stringify(a), /zwischen 0 und 95/);
    const b = rawFile();
    (b.time_slots as Record<string, unknown>[])[1].slot = 32;
    expectError(JSON.stringify(b), /doppelt gebucht/);
  });

  it("lehnt Felder mit falschem Typ ab", () => {
    const raw = rawFile();
    (raw.todos as Record<string, unknown>[])[0].title = 5;
    expectError(JSON.stringify(raw), /Aufgabe 1: "title" muss ein Text sein/);
  });

  it("lehnt eine Sollzeit ausserhalb von 0 bis 64 ab, statt sie zu kappen", () => {
    for (const bad of [65, -1, 30.5]) {
      const raw = rawFile();
      raw.time_settings = { target_slots_per_day: bad, show_weekend: false };
      expectError(JSON.stringify(raw), new RegExp(`Sollzeit ${bad} ist keine ganze Zahl zwischen 0 und 64`));
    }
    const raw = rawFile();
    raw.time_settings = { target_slots_per_day: 64, show_weekend: false };
    expect(parseBackup(JSON.stringify(raw)).time_settings.target_slots_per_day).toBe(64);
  });

  it("lehnt unmoegliche Tage ab wie der Import-Command", () => {
    for (const bad of ["2026-02-31", "2025-02-29", "2026-04-31"]) {
      const a = rawFile();
      (a.todos as Record<string, unknown>[])[1].due_date = bad;
      expectError(JSON.stringify(a), /Fälligkeit/);
      const b = rawFile();
      (b.time_slots as Record<string, unknown>[])[0].date = bad;
      expectError(JSON.stringify(b), /kein Datum/);
    }
    const ok = rawFile();
    (ok.todos as Record<string, unknown>[])[1].due_date = "2028-02-29";
    expect(parseBackup(JSON.stringify(ok)).todos[1].due_date).toBe("2028-02-29");
  });
});

describe("Hilfen", () => {
  it("zaehlt Papierkorb getrennt", () => {
    expect(summarizeBackup(sample())).toEqual({ todos: 1, trashed: 1, categories: 2, timeSlots: 2 });
  });

  it("benennt Datei und Zeitstempel in Ortszeit", () => {
    const date = new Date(2026, 10, 30, 9, 5, 7);
    expect(exportFileName(date)).toBe("todolist-export-2026-11-30.json");
    expect(localStampKey(date)).toBe("2026-11-30-090507");
  });
});

// SQLite-Backend fuer Export und Import. Implementiert BackupStore aus
// storeTypes.ts; die Vertraege dort gelten, hier stehen nur Details.
//
// Der Import laeuft als Tauri-Command `import_backup` (src-tauri/src/restore.rs):
// tauri-plugin-sql kennt keine Transaktion ueber mehrere Aufrufe, und "ganz
// oder gar nicht" geht nur auf einer gehaltenen Verbindung.

import { invoke } from "@tauri-apps/api/core";

import { BackupData, localStampKey } from "./backupFormat";
import { getDb } from "./sqlClient";
import { BackupStore } from "./storeTypes";
import { sqlTimeStore } from "./timeStoreSql";
import { CategoryRow, parseTags, toTimeKind, toTodoType, TodoStatus } from "./types";

interface TodoExportRow {
  id: number;
  title: string;
  description: string | null;
  status: TodoStatus;
  type: string | null;
  tags: string | null;
  created_at: string;
  due_date: string | null;
  category_id: number | null;
  board_order: number | null;
  deleted_at: string | null;
}

interface SlotExportRow {
  date: string;
  slot: number;
  category_id: number;
  note: string | null;
}

async function exportData(): Promise<BackupData> {
  const db = await getDb();
  const [categories, todos, slots, settings] = await Promise.all([
    db.select<CategoryRow[]>(
      "SELECT id, name, color, created_at, time_kind FROM categories ORDER BY id"
    ),
    // Ohne Filter auf deleted_at: der Papierkorb gehoert dazu.
    db.select<TodoExportRow[]>(
      `SELECT t.id, t.title, t.description, t.status, t.type, t.created_at,
              t.due_date, t.category_id, t.board_order, t.deleted_at,
              (SELECT json_group_array(tt.name) FROM todo_tags tt WHERE tt.todo_id = t.id) AS tags
       FROM todos t ORDER BY t.id`
    ),
    db.select<SlotExportRow[]>(
      "SELECT date, slot, category_id, note FROM time_slots ORDER BY date, slot"
    ),
    sqlTimeStore.getSettings(),
  ]);
  return {
    // toTimeKind/toTodoType wie beim Lesen in der App: ein Wert, den die
    // Oberflaeche als "intern" bzw. "Task" zeigt, wird auch so exportiert --
    // sonst entstuende eine Datei, die der eigene Import ablehnt.
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      created_at: c.created_at,
      time_kind: toTimeKind(c.time_kind),
    })),
    todos: todos.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description ?? "",
      status: t.status,
      type: toTodoType(t.type),
      tags: parseTags(t.tags),
      created_at: t.created_at,
      due_date: t.due_date,
      category_id: t.category_id,
      board_order: t.board_order ?? 0,
      deleted_at: t.deleted_at,
    })),
    time_slots: slots.map((s) => ({
      date: s.date,
      slot: s.slot,
      category_id: s.category_id,
      note: s.note ?? "",
    })),
    time_settings: {
      target_slots_per_day: settings.targetSlotsPerDay,
      show_weekend: settings.showWeekend,
    },
  };
}

async function importData(data: BackupData): Promise<void> {
  // Der Zeitstempel benennt die Sicherung vor dem Import, in Ortszeit.
  await invoke("import_backup", { data, stamp: localStampKey(new Date()) });
}

export const sqlBackupStore: BackupStore = { exportData, importData };

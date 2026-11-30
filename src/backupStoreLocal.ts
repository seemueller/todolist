// localStorage-Backend fuer Export und Import. Implementiert BackupStore aus
// storeTypes.ts; die Vertraege dort gelten, hier stehen nur Details.

import { BackupData, BackupTodo } from "./backupFormat";
import { BackupStore } from "./storeTypes";
import {
  CATEGORIES_KEY,
  TODOS_KEY,
  StoredTodoRecord,
  loadCategories,
  loadTodos,
} from "./todoStoreLocal";
import { SETTINGS_KEY, SLOTS_KEY, loadAll, localTimeStore } from "./timeStoreLocal";
import { Category, toRecurrenceAnchor } from "./types";
import { TimeSettings, TimeSlotRecord } from "./timeTypes";

function byId<T extends { id: number }>(a: T, b: T): number {
  return a.id - b.id;
}

async function exportData(): Promise<BackupData> {
  const categories = loadCategories()
    .sort(byId)
    .map(({ id, name, color, created_at, time_kind }) => ({ id, name, color, created_at, time_kind }));
  const todos: BackupTodo[] = loadTodos()
    .sort(byId)
    .map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      status: t.status,
      type: t.type,
      tags: t.tags,
      created_at: t.created_at,
      due_date: t.due_date,
      category_id: t.category_id,
      board_order: t.board_order,
      deleted_at: typeof t.deleted_at === "string" ? t.deleted_at : null,
      completed_at: t.completed_at,
      // Wie im SQL-Export: eine Wiederholung ohne Faelligkeit lehnte der
      // eigene Import ab, sie faellt darum weg -- und mit ihr der Anker.
      recurrence: t.due_date === null ? null : t.recurrence,
      recurrence_anchor:
        t.due_date === null || t.recurrence === null
          ? null
          : toRecurrenceAnchor(t.recurrence_anchor),
    }));
  const time_slots = loadAll()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.slot - b.slot))
    .map(({ date, slot, category_id, note, todo_id }) => ({ date, slot, category_id, note, todo_id }));
  const settings = await localTimeStore.getSettings();
  return {
    categories,
    todos,
    time_slots,
    time_settings: {
      target_slots_per_day: settings.targetSlotsPerDay,
      show_weekend: settings.showWeekend,
    },
  };
}

/** Die vier Werte, wie sie danach im localStorage stehen sollen. */
function serialize(data: BackupData): [string, string][] {
  const categories: Category[] = data.categories.map((c) => ({ ...c }));
  const byCategory = new Map(categories.map((c) => [c.id, c]));
  const todos: StoredTodoRecord[] = data.todos.map((t) => {
    const category = t.category_id === null ? undefined : byCategory.get(t.category_id);
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      done: t.status === "done",
      status: t.status,
      type: t.type,
      tags: t.tags,
      created_at: t.created_at,
      due_date: t.due_date,
      category_id: t.category_id,
      category_name: category?.name ?? null,
      category_color: category?.color ?? null,
      board_order: t.board_order,
      deleted_at: t.deleted_at,
      completed_at: t.completed_at,
      recurrence: t.recurrence,
      recurrence_anchor: t.recurrence_anchor,
    };
  });
  const slots: TimeSlotRecord[] = data.time_slots.map((s) => ({ ...s }));
  const settings: TimeSettings = {
    targetSlotsPerDay: data.time_settings.target_slots_per_day,
    showWeekend: data.time_settings.show_weekend,
  };
  return [
    [CATEGORIES_KEY, JSON.stringify(categories)],
    [TODOS_KEY, JSON.stringify(todos)],
    [SLOTS_KEY, JSON.stringify(slots)],
    [SETTINGS_KEY, JSON.stringify(settings)],
  ];
}

/**
 * Vier `setItem` sind keine Transaktion. Darum wird vorher alles serialisiert
 * und der alte Stand gemerkt; scheitert ein Schreiben (Speicher voll), werden
 * die alten Werte zurueckgeschrieben, bevor der Fehler weitergeht.
 */
async function importData(data: BackupData): Promise<void> {
  const next = serialize(data);
  const previous = next.map(([key]) => [key, localStorage.getItem(key)] as const);
  try {
    for (const [key, value] of next) localStorage.setItem(key, value);
  } catch (error) {
    for (const [key, value] of previous) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    throw error;
  }
}

export const localBackupStore: BackupStore = { exportData, importData };

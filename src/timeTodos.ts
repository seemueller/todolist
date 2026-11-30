// Reine Regeln dafuer, wie die Zeiterfassung Aufgaben anzeigt: welche Aufgaben
// ein Block zur Auswahl anbietet und wie eine gebuchte Aufgabe heisst, auch
// wenn es sie nicht mehr gibt. Ohne React und ohne Speicher, damit die
// Zeit-Ansicht nichts davon selbst rechnet.

import { Todo, compareCategoryNames } from "./types";

/** Beschriftung einer Buchung, deren Aufgabe endgueltig geloescht wurde. */
export const DELETED_TODO_LABEL = "Gelöschte Aufgabe";

/** Eine Option des Aufgaben-Auswahlfelds. */
export interface TodoOption {
  id: number;
  label: string;
}

/** Die Optionen eines Blocks, in der Reihenfolge, in der das Feld sie zeigt. */
export interface TodoOptions {
  /** Offene Aufgaben der Block-Kategorie, nach Titel sortiert. */
  sameCategory: TodoOption[];
  /** Alle uebrigen offenen Aufgaben, nach Titel sortiert. */
  others: TodoOption[];
  /**
   * Die zugeordnete Aufgabe, wenn sie in keiner der beiden Listen steht
   * (erledigt, im Papierkorb oder geloescht) -- sonst zeigte das Feld eine
   * Auswahl an, die es gar nicht gibt.
   */
  current: TodoOption | null;
}

/**
 * Der Name einer gebuchten Aufgabe: ihr Titel, mit "(Papierkorb)", wenn sie
 * dort liegt, und DELETED_TODO_LABEL, wenn es sie gar nicht mehr gibt. Die
 * Buchung ueberlebt ihre Aufgabe (Migration 18 hat bewusst keinen
 * Fremdschluessel), darum muss jeder Fall einen Namen haben.
 */
export function todoLabel(todoId: number, live: Todo[], trashed: Todo[]): string {
  const todo = live.find((t) => t.id === todoId);
  if (todo) return todo.title;
  const deleted = trashed.find((t) => t.id === todoId);
  if (deleted) return `${deleted.title} (Papierkorb)`;
  return DELETED_TODO_LABEL;
}

function byTitle(a: TodoOption, b: TodoOption): number {
  return compareCategoryNames(a.label, b.label) || a.id - b.id;
}

/**
 * Was das Aufgaben-Feld eines Blocks anbietet: zuerst die offenen Aufgaben
 * seiner Kategorie, dann alle anderen offenen. Erledigte Aufgaben stehen nicht
 * zur Wahl, ausser sie sind dem Block schon zugeordnet.
 */
export function todoOptions(
  live: Todo[],
  trashed: Todo[],
  categoryId: number,
  currentId: number | null
): TodoOptions {
  const open = live.filter((t) => t.status !== "done");
  const sameCategory = open
    .filter((t) => t.category_id === categoryId)
    .map((t) => ({ id: t.id, label: t.title }))
    .sort(byTitle);
  const others = open
    .filter((t) => t.category_id !== categoryId)
    .map((t) => ({ id: t.id, label: t.title }))
    .sort(byTitle);

  let current: TodoOption | null = null;
  if (currentId !== null && !open.some((t) => t.id === currentId)) {
    const done = live.find((t) => t.id === currentId);
    current = {
      id: currentId,
      label: done ? `${done.title} (erledigt)` : todoLabel(currentId, live, trashed),
    };
  }
  return { sameCategory, others, current };
}

// Globale Tastenkuerzel der App. Die Entscheidung, welche Taste was ausloest,
// ist die reine Funktion `resolveShortcut` -- testbar ohne React und ohne DOM.
// Der Hook haengt sie an `document` und ruft die Handler.
//
// Begruendung der Regeln: docs/superpowers/specs/2026-11-30-suche-tastenkuerzel-design.md

import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** Die Ansichten, zwischen denen 1/2/3 umschalten. Spiegelt `ViewMode` in App.tsx. */
export type ShortcutView = "list" | "kanban" | "time";

export type ShortcutAction =
  | { kind: "new" }
  | { kind: "search" }
  | { kind: "view"; view: ShortcutView }
  | { kind: "help" }
  | { kind: "debug" }
  | { kind: "escape" };

/** Was `resolveShortcut` vom Ereignis braucht -- ein Ausschnitt von `KeyboardEvent`. */
export interface ShortcutKey {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

export interface ShortcutContext {
  /** Der Fokus steht in input/textarea/select/contenteditable. */
  inEditable: boolean;
  /** Es ist ein Modal offen. */
  modalOpen: boolean;
  /** Der Fokus steht in einem der Felder, die Esc verlassen soll. */
  inEscapable: boolean;
  /** Strg+Shift+L ist aktiv (nur im Entwicklungsmodus). */
  debugEnabled: boolean;
}

/** Eine Zeile der Uebersicht. `keys` sind die Tasten so, wie sie angezeigt werden. */
export interface ShortcutInfo {
  keys: string[];
  label: string;
}

/** Tastenkuerzel der Ansichten -- auch fuer die Tooltips der Ansicht-Knoepfe. */
export const VIEW_SHORTCUT_KEYS: Record<ShortcutView, string> = {
  list: "1",
  kanban: "2",
  time: "3",
};

/** Die Uebersicht im Modal "Tastenkuerzel". Eine Quelle mit `resolveShortcut`. */
export const SHORTCUTS: ShortcutInfo[] = [
  { keys: ["N"], label: "Neue Aufgabe" },
  { keys: ["/", "Strg+F"], label: "Suchen" },
  { keys: [VIEW_SHORTCUT_KEYS.list], label: "Ansicht Liste" },
  { keys: [VIEW_SHORTCUT_KEYS.kanban], label: "Ansicht Brett" },
  { keys: [VIEW_SHORTCUT_KEYS.time], label: "Ansicht Zeit" },
  { keys: ["?"], label: "Diese Übersicht" },
  { keys: ["Esc"], label: "Suchfeld verlassen, Fenster schließen" },
  { keys: ["Strg+Shift+L"], label: "Debug-Log (nur Entwicklungsmodus)" },
];

const VIEW_BY_KEY: Record<string, ShortcutView> = {
  [VIEW_SHORTCUT_KEYS.list]: "list",
  [VIEW_SHORTCUT_KEYS.kanban]: "kanban",
  [VIEW_SHORTCUT_KEYS.time]: "time",
};

/**
 * Welche Aktion loest die Taste aus? `null` heisst: nicht unseres, das
 * Ereignis bleibt unberuehrt.
 *
 * Reihenfolge der Regeln:
 * 1. Strg+Shift+L gilt immer (wie vor dem Hook), sofern freigeschaltet.
 * 2. Esc gilt nur in den Feldern, die der Aufrufer als verlassbar meldet, und
 *    nicht im Modal -- dort schliesst `Modal` selbst.
 * 3. Alles andere nur ohne Fokus in einem Feld, ohne offenes Modal.
 * 4. Strg+F (bzw. Cmd+F); sonst keine Kombination mit Strg/Alt/Meta. Shift ist
 *    erlaubt, weil `?` und `/` je nach Layout auf Shift liegen; `e.key`
 *    liefert das Zeichen unabhaengig davon.
 */
export function resolveShortcut(e: ShortcutKey, ctx: ShortcutContext): ShortcutAction | null {
  if (e.defaultPrevented || e.isComposing) return null;
  const key = e.key;

  if (ctx.debugEnabled && e.ctrlKey && e.shiftKey && !e.altKey && key.toLowerCase() === "l") {
    return { kind: "debug" };
  }

  if (key === "Escape") {
    return ctx.inEscapable && !ctx.modalOpen ? { kind: "escape" } : null;
  }

  if (ctx.inEditable || ctx.modalOpen) return null;

  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key.toLowerCase() === "f") {
    return { kind: "search" };
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return null;

  if (key === "n" || key === "N") return { kind: "new" };
  if (key === "/") return { kind: "search" };
  if (key === "?") return { kind: "help" };
  const view = VIEW_BY_KEY[key];
  if (view) return { kind: "view", view };
  return null;
}

/** Steht der Fokus in einem Element, das Tasten selbst braucht? */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Ist ein Modal offen? Ueber das DOM statt ueber App-State, damit auch die
 * Modale zaehlen, die eine Ansicht selbst oeffnet (etwa die Auswertung in
 * TimeTrackingView). Haengt an der Klasse, die `Modal` fuer sein Overlay setzt.
 */
export function isModalOpen(): boolean {
  return document.querySelector(".modal-overlay") !== null;
}

export interface ShortcutHandlers {
  onNew: () => void;
  onSearch: () => void;
  onView: (view: ShortcutView) => void;
  onHelp: () => void;
  onDebug?: () => void;
}

/**
 * Haengt die Kuerzel an `document`. `escapable` sind die Felder, die Esc
 * verlaesst (Fokus weg) -- bewusst eine Liste statt "jedes Feld":
 * `InlineEditInput` bricht bei Esc ab und speichert bei blur, ein
 * zusaetzliches blur wuerde dort speichern statt abbrechen.
 *
 * Die Handler duerfen bei jedem Render neu sein; der Listener wird nur einmal
 * angemeldet und liest sie ueber eine Ref.
 */
export function useShortcuts(
  handlers: ShortcutHandlers,
  escapable: RefObject<HTMLElement | null>[] = []
): void {
  const latest = useRef({ handlers, escapable });
  // Nach jedem Render nachgezogen, nicht waehrend: eine Ref im Render zu
  // schreiben ist unter React 19 nicht erlaubt.
  useLayoutEffect(() => {
    latest.current = { handlers, escapable };
  });

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const { handlers: h, escapable: esc } = latest.current;
      const target = e.target;
      const action = resolveShortcut(e, {
        inEditable: isEditableTarget(target),
        modalOpen: isModalOpen(),
        inEscapable: esc.some((ref) => ref.current !== null && ref.current === target),
        debugEnabled: h.onDebug !== undefined,
      });
      if (!action) return;
      e.preventDefault();
      switch (action.kind) {
        case "new":
          h.onNew();
          break;
        case "search":
          h.onSearch();
          break;
        case "view":
          h.onView(action.view);
          break;
        case "help":
          h.onHelp();
          break;
        case "debug":
          h.onDebug?.();
          break;
        case "escape":
          if (target instanceof HTMLElement) target.blur();
          break;
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}

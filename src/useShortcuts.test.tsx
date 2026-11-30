import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import { useRef } from "react";
import {
  resolveShortcut,
  isEditableTarget,
  useShortcuts,
  SHORTCUTS,
  type ShortcutContext,
  type ShortcutHandlers,
  type ShortcutKey,
} from "./useShortcuts";

const idle: ShortcutContext = {
  inEditable: false,
  modalOpen: false,
  inEscapable: false,
  debugEnabled: true,
};

function key(k: string, mods: Partial<ShortcutKey> = {}): ShortcutKey {
  return { key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods };
}

describe("resolveShortcut", () => {
  it("bildet die einfachen Tasten ab", () => {
    expect(resolveShortcut(key("n"), idle)).toEqual({ kind: "new" });
    expect(resolveShortcut(key("N", { shiftKey: true }), idle)).toEqual({ kind: "new" });
    expect(resolveShortcut(key("/"), idle)).toEqual({ kind: "search" });
    expect(resolveShortcut(key("1"), idle)).toEqual({ kind: "view", view: "list" });
    expect(resolveShortcut(key("2"), idle)).toEqual({ kind: "view", view: "kanban" });
    expect(resolveShortcut(key("3"), idle)).toEqual({ kind: "view", view: "time" });
  });

  it("nimmt ? und / auch mit Shift, wie auf deutscher Tastatur", () => {
    expect(resolveShortcut(key("?", { shiftKey: true }), idle)).toEqual({ kind: "help" });
    expect(resolveShortcut(key("/", { shiftKey: true }), idle)).toEqual({ kind: "search" });
  });

  it("kennt Strg+F und Cmd+F als Suche", () => {
    expect(resolveShortcut(key("f", { ctrlKey: true }), idle)).toEqual({ kind: "search" });
    expect(resolveShortcut(key("F", { ctrlKey: true }), idle)).toEqual({ kind: "search" });
    expect(resolveShortcut(key("f", { metaKey: true }), idle)).toEqual({ kind: "search" });
    expect(resolveShortcut(key("f", { ctrlKey: true, shiftKey: true }), idle)).toBeNull();
  });

  it("laesst andere Kombinationen mit Strg, Alt oder Meta durch", () => {
    expect(resolveShortcut(key("n", { ctrlKey: true }), idle)).toBeNull();
    expect(resolveShortcut(key("1", { altKey: true }), idle)).toBeNull();
    expect(resolveShortcut(key("2", { metaKey: true }), idle)).toBeNull();
  });

  it("ignoriert fremde Tasten", () => {
    expect(resolveShortcut(key("x"), idle)).toBeNull();
    expect(resolveShortcut(key("4"), idle)).toBeNull();
    expect(resolveShortcut(key("Enter"), idle)).toBeNull();
  });

  it("schweigt, solange der Fokus in einem Feld steht", () => {
    const ctx = { ...idle, inEditable: true };
    for (const k of ["n", "/", "1", "?"]) expect(resolveShortcut(key(k), ctx)).toBeNull();
    expect(resolveShortcut(key("f", { ctrlKey: true }), ctx)).toBeNull();
  });

  it("schweigt, solange ein Modal offen ist", () => {
    const ctx = { ...idle, modalOpen: true };
    for (const k of ["n", "/", "2", "?"]) expect(resolveShortcut(key(k), ctx)).toBeNull();
    expect(resolveShortcut(key("f", { ctrlKey: true }), ctx)).toBeNull();
  });

  it("Esc gilt nur in den verlassbaren Feldern und nicht im Modal", () => {
    expect(resolveShortcut(key("Escape"), idle)).toBeNull();
    expect(resolveShortcut(key("Escape"), { ...idle, inEditable: true })).toBeNull();
    const inSearch = { ...idle, inEditable: true, inEscapable: true };
    expect(resolveShortcut(key("Escape"), inSearch)).toEqual({ kind: "escape" });
    expect(resolveShortcut(key("Escape"), { ...inSearch, modalOpen: true })).toBeNull();
  });

  it("Strg+Shift+L gilt ueberall, aber nur freigeschaltet", () => {
    const l = key("L", { ctrlKey: true, shiftKey: true });
    expect(resolveShortcut(l, idle)).toEqual({ kind: "debug" });
    expect(resolveShortcut(l, { ...idle, inEditable: true, modalOpen: true })).toEqual({
      kind: "debug",
    });
    expect(resolveShortcut(l, { ...idle, debugEnabled: false })).toBeNull();
  });

  it("ignoriert Komposition und schon behandelte Ereignisse", () => {
    expect(resolveShortcut(key("n", { isComposing: true }), idle)).toBeNull();
    expect(resolveShortcut(key("n", { defaultPrevented: true }), idle)).toBeNull();
  });
});

describe("isEditableTarget", () => {
  it("erkennt Eingabefelder, Auswahl und contenteditable", () => {
    expect(isEditableTarget(document.createElement("input"))).toBe(true);
    expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
    expect(isEditableTarget(document.createElement("select"))).toBe(true);
    const div = document.createElement("div");
    // jsdom rechnet isContentEditable nicht aus.
    Object.defineProperty(div, "isContentEditable", { value: true });
    expect(isEditableTarget(div)).toBe(true);
  });

  it("nimmt Knoepfe, body und null nicht", () => {
    expect(isEditableTarget(document.createElement("button"))).toBe(false);
    expect(isEditableTarget(document.body)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe("SHORTCUTS", () => {
  it("fuehrt jedes Kuerzel genau einmal", () => {
    const keys = SHORTCUTS.flatMap((s) => s.keys);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(
      expect.arrayContaining(["N", "/", "Strg+F", "1", "2", "3", "?", "Esc", "Strg+Shift+L"])
    );
  });
});

function Harness({ handlers, modal = false }: { handlers: ShortcutHandlers; modal?: boolean }) {
  const search = useRef<HTMLInputElement>(null);
  useShortcuts(handlers, [search]);
  return (
    <div>
      <input aria-label="Suche" ref={search} />
      <input aria-label="Anderes Feld" />
      {modal && <div className="modal-overlay" />}
    </div>
  );
}

function makeHandlers() {
  return { onNew: vi.fn(), onSearch: vi.fn(), onView: vi.fn(), onHelp: vi.fn(), onDebug: vi.fn() };
}

describe("useShortcuts", () => {
  afterEach(cleanup);

  it("ruft die Handler und unterdrueckt die Standardwirkung", () => {
    const h = makeHandlers();
    render(<Harness handlers={h} />);
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    document.body.dispatchEvent(slash);
    expect(h.onSearch).toHaveBeenCalledTimes(1);
    expect(slash.defaultPrevented).toBe(true);

    fireEvent.keyDown(document.body, { key: "n" });
    fireEvent.keyDown(document.body, { key: "2" });
    fireEvent.keyDown(document.body, { key: "?" });
    fireEvent.keyDown(document.body, { key: "L", ctrlKey: true, shiftKey: true });
    expect(h.onNew).toHaveBeenCalledTimes(1);
    expect(h.onView).toHaveBeenCalledWith("kanban");
    expect(h.onHelp).toHaveBeenCalledTimes(1);
    expect(h.onDebug).toHaveBeenCalledTimes(1);
  });

  it("laesst Tasten in Feldern unberuehrt", () => {
    const h = makeHandlers();
    const { getByLabelText } = render(<Harness handlers={h} />);
    const field = getByLabelText("Anderes Feld");
    const ev = new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true });
    field.dispatchEvent(ev);
    expect(h.onNew).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it("schweigt bei offenem Modal", () => {
    const h = makeHandlers();
    render(<Harness handlers={h} modal />);
    fireEvent.keyDown(document.body, { key: "1" });
    expect(h.onView).not.toHaveBeenCalled();
  });

  it("Esc nimmt den Fokus aus dem Suchfeld, nicht aus anderen Feldern", () => {
    const h = makeHandlers();
    const { getByLabelText } = render(<Harness handlers={h} />);
    const search = getByLabelText("Suche");
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).not.toBe(search);

    const other = getByLabelText("Anderes Feld");
    other.focus();
    fireEvent.keyDown(other, { key: "Escape" });
    expect(document.activeElement).toBe(other);
  });

  it("ohne onDebug ist Strg+Shift+L nicht belegt", () => {
    const { onNew, onSearch, onView, onHelp } = makeHandlers();
    render(<Harness handlers={{ onNew, onSearch, onView, onHelp }} />);
    const ev = new KeyboardEvent("keydown", { key: "L", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
});

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TimeTrackingView } from "./TimeTrackingView";
import type { Category, Todo } from "./types";
import {
  addDays,
  applyPaint,
  formatDayLabel,
  formatWeekLabel,
  setBlockNote,
  setBlockTodo,
  startOfWeek,
  toDateKey,
  weekDays,
  type DaySlot,
} from "./timeSlots";

// timeDb wird gegen einen In-Memory-Stand ersetzt, damit die View ohne
// localStorage geprueft wird. Die Fachlogik bleibt echt (timeSlots), nur der
// Speicher ist ausgetauscht.
const store = new Map<string, DaySlot[]>();
let settings = { targetSlotsPerDay: 32, showWeekend: false };
// Nur der Rueckblick liest Zeitraeume; er bekommt hier eine leere Woche.
const reviewListRange = vi.fn((_from: string, _to: string) => Promise.resolve([]));

vi.mock("./timeDb", () => ({
  DEFAULT_SETTINGS: { targetSlotsPerDay: 32, showWeekend: false },
  getSettings: () => Promise.resolve(settings),
  saveSettings: (next: typeof settings) => {
    settings = { ...next };
    return Promise.resolve(settings);
  },
  listSlots: (date: string) => Promise.resolve(store.get(date) ?? []),
  listRange: (from: string, to: string) => reviewListRange(from, to),
  saveDay: (date: string, slots: DaySlot[]) => {
    store.set(date, slots);
    return Promise.resolve(slots);
  },
  paintSlots: (date: string, indices: number[], categoryId: number | null) => {
    const next = applyPaint(store.get(date) ?? [], indices, categoryId);
    store.set(date, next);
    return Promise.resolve(next);
  },
  setBlockNote: (date: string, slot: number, note: string) => {
    const next = setBlockNote(store.get(date) ?? [], slot, note);
    store.set(date, next);
    return Promise.resolve(next);
  },
  setBlockTodo: (date: string, slot: number, todoId: number | null) => {
    const next = setBlockTodo(store.get(date) ?? [], slot, todoId);
    store.set(date, next);
    return Promise.resolve(next);
  },
  clearBlock: (date: string, startSlot: number, endSlot: number) => {
    const indices: number[] = [];
    for (let s = startSlot; s < endSlot; s++) indices.push(s);
    const next = applyPaint(store.get(date) ?? [], indices, null);
    store.set(date, next);
    return Promise.resolve(next);
  },
}));

// Der Papierkorb, den die Ansicht selbst nachlaedt, um Titel geloeschter
// Aufgaben zu kennen. Der Rueckblick laedt die Aufgaben ueber db.listTodos.
let trashed: Todo[] = [];
vi.mock("./db", () => ({
  listDeletedTodos: () => Promise.resolve(trashed),
  listTodos: () => Promise.resolve([]),
}));

function todo(id: number, title: string, overrides: Partial<Todo> = {}): Todo {
  return {
    id,
    title,
    description: "",
    done: false,
    status: "todo",
    type: "task",
    tags: [],
    created_at: "2026-11-01T10:00:00.000Z",
    completed_at: null,
    due_date: null,
    category_id: null,
    category_name: null,
    category_color: null,
    board_order: 0,
    recurrence: null,
    ...overrides,
  };
}

// Pro Test umschaltbar: ausserhalb von Tauri darf sich die Ansicht gar nicht
// erst auf Ereignisse anmelden -- darauf baut die Playwright-Suite im Browser.
let insideTauri = true;
vi.mock("./sqlClient", () => ({
  isTauri: () => insideTauri,
  getDb: () => Promise.reject(new Error("in Tests nicht verfuegbar")),
}));

type EventHandler = (event: { payload: unknown }) => void;
const handlers = new Map<string, EventHandler[]>();
const unlistenMock = vi.fn();
const listenMock = vi.fn((name: string, handler: EventHandler) => {
  handlers.set(name, [...(handlers.get(name) ?? []), handler]);
  return Promise.resolve(unlistenMock);
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: EventHandler) => listenMock(name, handler),
}));

/** Feuert ein Backend-Ereignis auf allen angemeldeten Zuhoerern. */
function emit(name: string) {
  for (const handler of handlers.get(name) ?? []) handler({ payload: null });
}

const categories: Category[] = [
  { id: 7, name: "Alpha", color: "#7cc3f7", created_at: "2026-09-01T08:00:00.000Z", time_kind: "internal" },
  { id: 9, name: "Daily", color: "#ffd43b", created_at: "2026-09-01T08:00:00.000Z", time_kind: "internal" },
];

// Die View zeigt immer die laufende Woche. Die erwarteten Beschriftungen werden
// darum aus denselben Hilfen abgeleitet, die auch die View nutzt.
const monday = startOfWeek(toDateKey(new Date()));
const days = weekDays(monday);
const [MO, DI] = days;
const SA = weekDays(monday, true)[5];

/** Zell- und Blockbeschriftung eines Tages, z. B. "Mo 31.08. 09:00, frei". */
function at(day: string, rest: string): string {
  return `${formatDayLabel(day)} ${rest}`;
}

function renderView(props: Partial<Parameters<typeof TimeTrackingView>[0]> = {}) {
  return render(
    <TimeTrackingView
      categories={categories}
      todos={props.todos ?? []}
      onManageCategories={props.onManageCategories ?? (() => {})}
      {...props}
    />
  );
}

/** Dauern der Blockliste, in Reihenfolge. */
function blockDurations(): string[] {
  return [...document.querySelectorAll(".time-block-duration")].map((el) => el.textContent ?? "");
}

/** Die Tagessummen unter dem Raster, Montag bis Freitag. */
function daySums(): string[] {
  return [...document.querySelectorAll(".time-day-sum")].map((el) => el.textContent ?? "");
}

/** Die Kategoriezeilen des Summenbandes, in Reihenfolge. */
function sumRows(): string[] {
  return [...document.querySelectorAll(".time-sum")].map((el) => el.textContent ?? "");
}

/** Die Abschlusszeile des Summenbandes. */
function sumTotal(): string {
  return document.querySelector(".time-sum-total")?.textContent ?? "";
}

/** Die Wochensumme aus der Kopfzeile. */
function weekTotal(): string {
  return document.querySelector(".time-total strong")?.textContent ?? "";
}

/** Soll je Tag und Soll der Woche stehen im Popup, die Differenz in der Kopfzeile. */
function target(): { perDay: string; week: string; difference: string } {
  return {
    perDay: document.querySelector(".time-target-value")?.textContent ?? "",
    week: document.querySelector(".time-setting-hint strong")?.textContent ?? "",
    difference: document.querySelector(".time-difference")?.textContent ?? "",
  };
}

/** Oeffnet das Einstellungs-Popup. */
function openSettings() {
  fireEvent.click(screen.getByRole("button", { name: "Einstellungen der Zeiterfassung" }));
}

/** Malt eine Zelle so, wie es ein Zeiger tut: pointerdown, dann loslassen. */
function paintCell(label: string) {
  const cell = screen.getByRole("button", { name: label });
  fireEvent.pointerDown(cell);
  fireEvent.pointerUp(window);
  return cell;
}

describe("TimeTrackingView", () => {
  beforeEach(() => {
    store.clear();
    settings = { targetSlotsPerDay: 32, showWeekend: false };
    vi.clearAllMocks();
    handlers.clear();
    insideTauri = true;
    trashed = [];
  });

  it("zeigt fuenf Arbeitstage von 6 bis 22 Uhr", async () => {
    renderView();
    await screen.findByRole("button", { name: at(MO, "06:00, frei") });

    for (const day of days) {
      expect(screen.getByRole("button", { name: at(day, "06:00, frei") })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: at(day, "22:45, frei") })).toBeInTheDocument();
    }
    expect(document.querySelectorAll(".time-cell")).toHaveLength(17 * 4 * 5);
    expect(screen.queryByRole("button", { name: at(MO, "05:45, frei") })).not.toBeInTheDocument();
  });

  it("bucht eine Viertelstunde mit dem aktiven Pinsel", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));

    expect(await screen.findByRole("button", { name: at(MO, "09:00, Alpha") })).toBeInTheDocument();
    expect(screen.getByText("09:00–09:15")).toBeInTheDocument();
    expect(blockDurations()).toEqual(["0:15"]);
    expect(weekTotal()).toBe("0:15");
  });

  it("bucht mit dem gewechselten Pinsel", async () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "Pinsel Daily" }));
    paintCell(at(MO, "09:00, frei"));

    expect(await screen.findByRole("button", { name: at(MO, "09:00, Daily") })).toBeInTheDocument();
  });

  it("leert eine Zelle beim zweiten Klick mit demselben Pinsel", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));
    await screen.findByRole("button", { name: at(MO, "09:00, Alpha") });

    paintCell(at(MO, "09:00, Alpha"));
    expect(await screen.findByRole("button", { name: at(MO, "09:00, frei") })).toBeInTheDocument();
  });

  it("bucht den ganzen Bereich, auch wenn Zellen uebersprungen werden", async () => {
    renderView();
    fireEvent.pointerDown(screen.getByRole("button", { name: at(MO, "09:00, frei") }));
    // Schnelle Maus: nur die Zielzelle meldet pointerenter.
    fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "10:00, frei") }));
    fireEvent.pointerUp(window);

    expect(await screen.findByText("09:00–10:15")).toBeInTheDocument();
    expect(blockDurations()).toEqual(["1:15"]);
  });

  it("bucht auch rueckwaerts gezogen den Bereich", async () => {
    renderView();
    fireEvent.pointerDown(screen.getByRole("button", { name: at(MO, "10:00, frei") }));
    fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "09:30, frei") }));
    fireEvent.pointerUp(window);

    expect(await screen.findByText("09:30–10:15")).toBeInTheDocument();
  });

  it("nimmt Buchungen wieder weg, wenn der Zug zurueckgezogen wird", async () => {
    renderView();
    fireEvent.pointerDown(screen.getByRole("button", { name: at(MO, "09:00, frei") }));
    fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "10:00, frei") }));
    await screen.findByRole("button", { name: at(MO, "10:00, Alpha") });

    fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "09:15, Alpha") }));
    fireEvent.pointerUp(window);

    expect(await screen.findByText("09:00–09:30")).toBeInTheDocument();
    expect(blockDurations()).toEqual(["0:30"]);
    expect(screen.getByRole("button", { name: at(MO, "10:00, frei") })).toBeInTheDocument();
  });

  it("malt nicht ueber die Tagesgrenze hinweg", async () => {
    renderView();
    fireEvent.pointerDown(screen.getByRole("button", { name: at(MO, "09:00, frei") }));
    fireEvent.pointerEnter(screen.getByRole("button", { name: at(DI, "09:00, frei") }));
    fireEvent.pointerUp(window);

    expect(await screen.findByRole("button", { name: at(MO, "09:00, Alpha") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: at(DI, "09:00, frei") })).toBeInTheDocument();
    expect(blockDurations()).toEqual(["0:15"]);
  });

  it("malt nach dem Loslassen nicht weiter", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));
    await screen.findByRole("button", { name: at(MO, "09:00, Alpha") });

    fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "09:15, frei") }));
    expect(screen.getByRole("button", { name: at(MO, "09:15, frei") })).toBeInTheDocument();
  });

  it("summiert je Tag, je Kategorie und fuer die Woche", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));
    await screen.findByRole("button", { name: at(MO, "09:00, Alpha") });
    fireEvent.click(screen.getByRole("button", { name: "Pinsel Daily" }));
    paintCell(at(DI, "11:00, frei"));
    await screen.findByRole("button", { name: at(DI, "11:00, Daily") });

    expect(weekTotal()).toBe("0:30");
    expect(daySums()).toEqual(["0:15", "0:15", "0:00", "0:00", "0:00"]);
    expect(screen.getByText("= 0:30")).toBeInTheDocument();
  });

  it("gruppiert die Blockliste nach Tag", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));
    await screen.findByRole("button", { name: at(MO, "09:00, Alpha") });
    paintCell(at(DI, "14:00, frei"));
    await screen.findByRole("button", { name: at(DI, "14:00, Alpha") });

    const groups = [...document.querySelectorAll(".time-block-day")].map(
      (el) => el.textContent ?? ""
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]).toContain(formatDayLabel(MO));
    expect(groups[1]).toContain(formatDayLabel(DI));
  });

  it("speichert eine Notiz am Block", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));
    const note = await screen.findByRole("textbox", { name: `Notiz für ${at(MO, "09:00")}` });

    fireEvent.change(note, { target: { value: "Refactoring" } });
    fireEvent.blur(note);

    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: `Notiz für ${at(MO, "09:00")}` })
      ).toHaveValue("Refactoring");
    });
  });

  it("loescht einen ganzen Block", async () => {
    renderView();
    fireEvent.pointerDown(screen.getByRole("button", { name: at(MO, "09:00, frei") }));
    fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "09:15, frei") }));
    fireEvent.pointerUp(window);
    await screen.findByRole("button", { name: at(MO, "09:15, Alpha") });

    fireEvent.click(screen.getByRole("button", { name: `Block ${at(MO, "09:00")} löschen` }));

    expect(await screen.findByRole("button", { name: at(MO, "09:00, frei") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: at(MO, "09:15, frei") })).toBeInTheDocument();
  });

  it("blaettert Wochen und laedt die Buchungen der jeweiligen Woche", async () => {
    renderView();
    paintCell(at(MO, "09:00, frei"));
    await screen.findByRole("button", { name: at(MO, "09:00, Alpha") });

    fireEvent.click(screen.getByRole("button", { name: "Nächste Woche" }));
    await waitFor(() => expect(weekTotal()).toBe("0:00"));
    expect(screen.queryByRole("button", { name: at(MO, "09:00, Alpha") })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Vorherige Woche" }));
    expect(await screen.findByRole("button", { name: at(MO, "09:00, Alpha") })).toBeInTheDocument();
  });

  it("zeigt die Differenz in der Kopfzeile und das Soll im Popup", async () => {
    renderView();
    await waitFor(() => expect(target().difference).toBe("-40:00"));
    expect(document.querySelector(".time-difference")?.className).toContain("behind");

    // Ohne Popup ist von den Einstellungen nichts zu sehen.
    expect(document.querySelector(".time-target-value")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Woche als CSV exportieren" })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wochenende anzeigen" })).not.toBeInTheDocument();

    openSettings();

    expect(target().perDay).toBe("8:00");
    expect(target().week).toBe("40:00");
    expect(screen.getByRole("button", { name: "Woche als CSV exportieren" })).toBeInTheDocument();
  });

  it("oeffnet den Rueckblick der angezeigten Woche aus der Kopfzeile", async () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "Rückblick der Woche" }));

    expect(await screen.findByRole("heading", { name: "Rückblick" })).toBeInTheDocument();
    expect(screen.getByText(`Woche ${formatWeekLabel(monday)}`)).toBeInTheDocument();
    await waitFor(() => expect(reviewListRange).toHaveBeenCalledWith(monday, addDays(monday, 6)));

    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(screen.queryByRole("heading", { name: "Rückblick" })).not.toBeInTheDocument();
  });

  it("schliesst das Popup ueber den Schliessen-Knopf", async () => {
    renderView();
    await waitFor(() => expect(target().difference).toBe("-40:00"));
    openSettings();
    expect(document.querySelector(".time-target-value")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));

    expect(document.querySelector(".time-target-value")).toBeNull();
  });

  it("verstellt die Sollzeit in Viertelstunden-Schritten und rechnet neu", async () => {
    renderView();
    await waitFor(() => expect(target().difference).toBe("-40:00"));
    openSettings();

    fireEvent.click(
      screen.getByRole("button", { name: "Sollzeit je Tag um 15 Minuten verringern" })
    );
    await waitFor(() => expect(target().perDay).toBe("7:45"));
    expect(target().week).toBe("38:45");

    fireEvent.click(screen.getByRole("button", { name: "Sollzeit je Tag um 15 Minuten erhöhen" }));
    await waitFor(() => expect(target().perDay).toBe("8:00"));
  });

  it("zeigt eine positive Differenz, sobald das Soll erreicht ist", async () => {
    // Das Soll kommt aus den Einstellungen, statt es mit 32 Klicks auf null zu
    // drehen: jeder Klick war ein eigener Speicher-Umlauf, und die Summe davon
    // hat den Test regelmaessig in seine Zeitgrenze laufen lassen -- zuletzt in
    // der CI. Den Verringern-Knopf deckt "verstellt die Sollzeit in
    // Viertelstunden-Schritten" ab; hier geht es allein um die Anzeige der
    // positiven Differenz.
    settings = { targetSlotsPerDay: 0, showWeekend: false };
    renderView();
    await waitFor(() => expect(target().difference).toBe("0:00"));

    paintCell(at(MO, "09:00, frei"));

    await waitFor(() => expect(target().difference).toBe("+0:15"));
    expect(document.querySelector(".time-difference")?.className).toContain("ahead");
  });

  it("kann die Sollzeit nicht unter null drehen", async () => {
    settings = { targetSlotsPerDay: 0, showWeekend: false };
    renderView();
    await waitFor(() => expect(target().difference).toBe("0:00"));
    openSettings();
    expect(target().perDay).toBe("0:00");

    expect(
      screen.getByRole("button", { name: "Sollzeit je Tag um 15 Minuten verringern" })
    ).toBeDisabled();
  });

  it("schaltet das Wochenende zu und wieder ab", async () => {
    renderView();
    await screen.findByRole("button", { name: at(MO, "09:00, frei") });
    expect(document.querySelectorAll(".time-day-label")).toHaveLength(5);

    openSettings();
    fireEvent.click(screen.getByRole("button", { name: "Wochenende anzeigen" }));

    expect(await screen.findByRole("button", { name: at(SA, "09:00, frei") })).toBeInTheDocument();
    expect(document.querySelectorAll(".time-day-label")).toHaveLength(7);
    expect(document.querySelectorAll(".time-cell.weekend")).toHaveLength(17 * 4 * 2);

    fireEvent.click(screen.getByRole("button", { name: "Wochenende anzeigen" }));
    await waitFor(() => expect(document.querySelectorAll(".time-day-label")).toHaveLength(5));
  });

  it("laesst das Soll unveraendert, wenn das Wochenende sichtbar ist", async () => {
    settings = { targetSlotsPerDay: 32, showWeekend: true };
    renderView();
    await waitFor(() => expect(document.querySelectorAll(".time-day-label")).toHaveLength(7));

    openSettings();
    expect(target().week).toBe("40:00");
  });

  it("bucht auch am Wochenende, wenn es sichtbar ist", async () => {
    settings = { targetSlotsPerDay: 32, showWeekend: true };
    renderView();
    await screen.findByRole("button", { name: at(SA, "09:00, frei") });

    paintCell(at(SA, "09:00, frei"));

    expect(await screen.findByRole("button", { name: at(SA, "09:00, Alpha") })).toBeInTheDocument();
    await waitFor(() => expect(weekTotal()).toBe("0:15"));
  });

  it("exportiert die Woche als CSV", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:zeit");
    const revokeObjectURL = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL, revokeObjectURL });

    renderView();
    paintCell(at(MO, "09:00, frei"));
    await screen.findByRole("button", { name: at(MO, "09:00, Alpha") });

    openSettings();
    fireEvent.click(screen.getByRole("button", { name: "Woche als CSV exportieren" }));

    expect(click).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:zeit");
    // jsdom liefert Blob ohne text(); der FileReader ist der Weg an den Inhalt.
    const blob = createObjectURL.mock.calls[0][0];
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(text).toContain("Datum;Von;Bis;Dauer;Minuten;Kategorie;Art;Notiz");
    expect(text).toContain(`${MO};09:00;09:15;0:15;15;Alpha;intern;`);
    click.mockRestore();
  });

  it("zeigt ohne Kategorien den Leerzustand statt des Rasters", () => {
    const onManageCategories = vi.fn();
    renderView({ categories: [], onManageCategories });

    expect(document.querySelectorAll(".time-cell")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Kategorien verwalten" }));
    expect(onManageCategories).toHaveBeenCalled();
  });

  describe("Nachladen, wenn der MCP-Server schreibt", () => {
    it("meldet sich beim Mount auf todolist:data-changed an", async () => {
      renderView();
      await screen.findByRole("button", { name: at(MO, "06:00, frei") });

      expect(listenMock).toHaveBeenCalledWith("todolist:data-changed", expect.any(Function));
    });

    it("laedt die Woche neu, sobald das Ereignis feuert", async () => {
      renderView();
      await screen.findByRole("button", { name: at(MO, "09:00, frei") });

      // Was der MCP-Server geschrieben haette: eine Viertelstunde, die die
      // Ansicht beim Mount noch nicht gesehen hat.
      store.set(MO, [{ slot: 36, category_id: 7, note: "", todo_id: null }]);
      await act(async () => {
        emit("todolist:data-changed");
      });

      expect(await screen.findByRole("button", { name: at(MO, "09:00, Alpha") })).toBeInTheDocument();
      expect(weekTotal()).toBe("0:15");
    });

    it("meldet sich beim Unmount wieder ab", async () => {
      const { unmount } = renderView();
      await screen.findByRole("button", { name: at(MO, "06:00, frei") });

      unmount();

      await waitFor(() => expect(unlistenMock).toHaveBeenCalled());
    });

    it("meldet sich ausserhalb von Tauri gar nicht erst an", async () => {
      insideTauri = false;
      renderView();
      await screen.findByRole("button", { name: at(MO, "06:00, frei") });

      expect(listenMock).not.toHaveBeenCalled();
    });
  });

  describe("Arbeitszeit und Nicht-Arbeitszeit", () => {
    // "Daily" ist hier keine Arbeitszeit; die vier Viertelstunden darauf duerfen
    // weder gegen das Soll noch in die Tagessumme zaehlen.
    const mixedCategories: Category[] = [
      categories[0],
      { ...categories[1], time_kind: "none" },
    ];

    /** Vier Viertelstunden Alpha und vier Viertelstunden Daily am Montag. */
    function seedMixedMonday() {
      store.set(MO, [
        { slot: 36, category_id: 7, note: "", todo_id: null },
        { slot: 37, category_id: 7, note: "", todo_id: null },
        { slot: 38, category_id: 7, note: "", todo_id: null },
        { slot: 39, category_id: 7, note: "", todo_id: null },
        { slot: 44, category_id: 9, note: "", todo_id: null },
        { slot: 45, category_id: 9, note: "", todo_id: null },
        { slot: 46, category_id: 9, note: "", todo_id: null },
        { slot: 47, category_id: 9, note: "", todo_id: null },
      ]);
    }

    it("zaehlt 'keine Arbeitszeit' nicht gegen das Soll", async () => {
      seedMixedMonday();
      renderView({ categories: mixedCategories });

      expect(await screen.findByText("= 2:00")).toBeInTheDocument();
      expect(screen.getByText(/1:00 keine Arbeitszeit/)).toBeInTheDocument();
      expect(weekTotal()).toBe("1:00");
      expect(target().difference).toBe("-39:00");
    });

    // Das Band ist flach: es zeigt jede Kategorie, also muss seine
    // Abschlusszeile auch alles aufaddieren, was ueber ihr steht.
    it("summiert im Band alle gezeigten Zeilen, nicht nur die Arbeitszeit", async () => {
      seedMixedMonday();
      renderView({ categories: mixedCategories });

      await screen.findByText("= 2:00");
      expect(sumRows()).toEqual(["Alpha1:00", "Daily1:00"]);
      expect(sumTotal()).toBe("= 2:00");
      // Die Kopfzeile bleibt bei der Arbeitszeit.
      expect(weekTotal()).toBe("1:00");
    });

    it("laesst die Tagessumme nur die Arbeitszeit zeigen", async () => {
      seedMixedMonday();
      renderView({ categories: mixedCategories });

      await screen.findByText("= 2:00");
      expect(daySums()).toEqual(["1:00", "0:00", "0:00", "0:00", "0:00"]);
    });

    it("weist ohne Nicht-Arbeitszeit keinen Zusatz aus", async () => {
      seedMixedMonday();
      renderView();

      expect(await screen.findByText("= 2:00")).toBeInTheDocument();
      expect(screen.queryByText(/keine Arbeitszeit/)).not.toBeInTheDocument();
      expect(document.querySelector(".time-non-work")).toBeNull();
    });

    it("zaehlt eine geloeschte Kategorie als Arbeitszeit", async () => {
      store.set(MO, [{ slot: 36, category_id: 99, note: "", todo_id: null }]);
      renderView({ categories: mixedCategories });

      expect(await screen.findByText("= 0:15")).toBeInTheDocument();
      expect(document.querySelector(".time-non-work")).toBeNull();
    });
  });

  describe("Notiz im Raster", () => {
    /** Beschriftungen im Raster als Text plus belegtem Rasterbereich. */
    function gridNotes(): { text: string; column: string; color: string }[] {
      return [...document.querySelectorAll<HTMLElement>(".time-note-label")].map((el) => ({
        text: el.textContent ?? "",
        column: el.style.gridColumn,
        color: el.style.color,
      }));
    }

    /** Bucht einen Bereich eines Tages mit Notiz. */
    function seedBlock(day: string, from: number, to: number, note: string, categoryId = 7) {
      const slots: DaySlot[] = [];
      for (let index = from; index < to; index++) {
        slots.push({ slot: index, category_id: categoryId, note, todo_id: null });
      }
      store.set(day, slots);
    }

    it("schreibt die Notiz ueber die Viertelstunden ihres Blocks", async () => {
      seedBlock(MO, 36, 40, "Ticket 4711"); // 09:00-10:00, Montag

      renderView();

      await waitFor(() => expect(gridNotes()).toHaveLength(1));
      // Montag ist die erste Tagesspalte: Spalte 1 ist die Stundenbeschriftung,
      // die vier Viertelstunden des Tages folgen ab Spalte 2.
      expect(gridNotes()[0]).toEqual({
        text: "Ticket 4711",
        column: "2 / span 4",
        color: "var(--ink)",
      });
    });

    it("setzt die Beschriftung in die Spalte ihres Tages", async () => {
      seedBlock(DI, 38, 40, "Dienstag"); // 09:30-10:00

      renderView();

      await waitFor(() => expect(gridNotes()).toHaveLength(1));
      // Zweiter Tag, dritte Viertelstunde: 2 + 1*4 + 2.
      expect(gridNotes()[0].column).toBe("8 / span 2");
    });

    it("nimmt bei einem Block ueber mehrere Stunden die breiteste Zeile", async () => {
      seedBlock(MO, 38, 46, "Workshop"); // 09:30-11:30

      renderView();

      await waitFor(() => expect(gridNotes()).toHaveLength(1));
      expect(gridNotes()[0]).toMatchObject({ text: "Workshop", column: "2 / span 4" });
    });

    it("zeigt in einer einzelnen Viertelstunde keine Notiz", async () => {
      seedBlock(MO, 36, 37, "Zu kurz");

      renderView();

      await screen.findByText("09:00–09:15");
      expect(gridNotes()).toEqual([]);
    });

    it("zeigt ohne Notiz nichts an", async () => {
      seedBlock(MO, 36, 40, "");

      renderView();

      await screen.findByText("09:00–10:00");
      expect(gridNotes()).toEqual([]);
    });

    it("waehlt die Schriftfarbe nach der Kategoriefarbe", async () => {
      const dark: Category[] = [
        { ...categories[0], color: "#14100c" },
      ];
      seedBlock(MO, 36, 40, "Dunkel");

      renderView({ categories: dark });

      await waitFor(() => expect(gridNotes()).toHaveLength(1));
      expect(gridNotes()[0].color).toBe("var(--canvas)");
    });

    it("zieht die Beschriftung mit, wenn der Block waechst", async () => {
      seedBlock(MO, 36, 38, "Ticket 4711"); // 09:00-09:30

      renderView();

      await waitFor(() => expect(gridNotes()[0]?.column).toBe("2 / span 2"));

      // Zwei Viertelstunden anmalen: der Block reicht danach bis 10:00.
      fireEvent.pointerDown(screen.getByRole("button", { name: at(MO, "09:30, frei") }));
      fireEvent.pointerEnter(screen.getByRole("button", { name: at(MO, "09:45, frei") }));
      fireEvent.pointerUp(window);

      await waitFor(() => expect(gridNotes()[0]?.column).toBe("2 / span 4"));
      expect(gridNotes()[0].text).toBe("Ticket 4711");
    });

    it("nimmt die Beschriftung weg, wenn der Block geleert wird", async () => {
      seedBlock(MO, 36, 40, "Ticket 4711");

      renderView();
      await waitFor(() => expect(gridNotes()).toHaveLength(1));

      fireEvent.click(
        screen.getByRole("button", { name: `Block ${at(MO, "09:00")} löschen` })
      );

      await waitFor(() => expect(gridNotes()).toEqual([]));
    });
  });

  describe("Aufgabe eines Blocks", () => {
    const todos = [
      todo(1, "Zebra-Ticket", { category_id: 9 }),
      todo(2, "Login reparieren", { category_id: 7 }),
      todo(3, "Fertiges", { category_id: 7, status: "done", done: true }),
    ];

    function todoSelect(start: string): HTMLSelectElement {
      return screen.getByRole("combobox", { name: `Aufgabe für ${at(MO, start)}` });
    }

    function seed(slots: [number, number, string, number | null][]) {
      store.set(
        MO,
        slots.map(([slot, category_id, note, todo_id]) => ({ slot, category_id, note, todo_id }))
      );
    }

    it("ordnet einem Block eine Aufgabe zu und speichert sie an jedem Slot", async () => {
      seed([
        [36, 7, "", null],
        [37, 7, "", null],
      ]);
      renderView({ todos });
      await screen.findByText("09:00–09:30");

      fireEvent.change(todoSelect("09:00"), { target: { value: "2" } });

      await waitFor(() => expect(todoSelect("09:00").value).toBe("2"));
      expect(store.get(MO)?.map((s) => s.todo_id)).toEqual([2, 2]);
    });

    it("nimmt die Zuordnung mit Keine Aufgabe wieder weg", async () => {
      seed([[36, 7, "", 2]]);
      renderView({ todos });
      await screen.findByText("09:00–09:15");
      expect(todoSelect("09:00").value).toBe("2");

      fireEvent.change(todoSelect("09:00"), { target: { value: "" } });

      await waitFor(() => expect(store.get(MO)?.[0].todo_id).toBeNull());
    });

    it("bietet zuerst die offenen Aufgaben der Block-Kategorie an, erledigte nicht", async () => {
      seed([[36, 7, "", null]]);
      renderView({ todos });
      await screen.findByText("09:00–09:15");

      const labels = [...todoSelect("09:00").querySelectorAll("option")].map((o) => o.textContent);
      expect(labels).toEqual(["Keine Aufgabe", "Login reparieren", "Zebra-Ticket"]);
      const groups = [...todoSelect("09:00").querySelectorAll("optgroup")].map((g) => g.label);
      expect(groups).toEqual(["Alpha", "Andere Aufgaben"]);
    });

    it("trennt zwei Aufgaben in derselben Kategorie in zwei Bloecke", async () => {
      seed([
        [36, 7, "", 1],
        [37, 7, "", 2],
      ]);
      renderView({ todos });

      expect(await screen.findByText("09:00–09:15")).toBeInTheDocument();
      expect(screen.getByText("09:15–09:30")).toBeInTheDocument();
    });

    it("schlaegt ohne Notiz den Aufgabentitel vor und zeigt ihn im Raster", async () => {
      seed([
        [36, 7, "", 2],
        [37, 7, "", 2],
      ]);
      renderView({ todos });

      const note = await screen.findByRole("textbox", { name: `Notiz für ${at(MO, "09:00")}` });
      expect(note).toHaveValue("");
      expect(note).toHaveAttribute("placeholder", "Login reparieren");
      await waitFor(() =>
        expect(document.querySelector(".time-note-label")?.textContent).toBe("Login reparieren")
      );
    });

    it("zeigt eine erledigte zugeordnete Aufgabe als gewaehlte Option", async () => {
      seed([[36, 7, "", 3]]);
      renderView({ todos });
      await screen.findByText("09:00–09:15");

      const select = todoSelect("09:00");
      expect(select.value).toBe("3");
      expect(select.selectedOptions[0].textContent).toBe("Fertiges (erledigt)");
    });

    it("nennt eine Aufgabe aus dem Papierkorb beim Titel und eine geloeschte so", async () => {
      trashed = [todo(8, "Altlast", { category_id: 7 })];
      seed([
        [36, 7, "", 8],
        [40, 7, "", 99],
      ]);
      renderView({ todos });
      await screen.findByText("09:00–09:15");

      await waitFor(() =>
        expect(todoSelect("09:00").selectedOptions[0].textContent).toBe("Altlast (Papierkorb)")
      );
      expect(todoSelect("10:00").selectedOptions[0].textContent).toBe("Gelöschte Aufgabe");
    });
  });
});

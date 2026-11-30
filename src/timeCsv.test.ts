import { describe, expect, it } from "vitest";
import { CSV_BOM, CSV_HEADER, buildCsv, csvFileName } from "./timeCsv";
import type { DaySlot } from "./timeSlots";
import type { TimeKind } from "./types";

function slot(s: number, categoryId: number, note = "", todoId: number | null = null): DaySlot {
  return { slot: s, category_id: categoryId, note, todo_id: todoId };
}

const noTodo = (id: number) => `Aufgabe ${id}`;

const names: Record<number, string> = { 7: "Alpha", 9: "Daily" };
const categoryName = (id: number) => names[id] ?? "Unbekannt";

const kinds: Record<number, TimeKind> = { 7: "external", 9: "none" };
const kindOf = (id: number): TimeKind => kinds[id] ?? "internal";

/** Zeilen ohne BOM und ohne die abschliessende Leerzeile. */
function lines(csv: string): string[] {
  return csv.replace(CSV_BOM, "").trimEnd().split("\r\n");
}

describe("buildCsv", () => {
  it("schreibt nur die Kopfzeile, wenn nichts gebucht ist", () => {
    const csv = buildCsv(["2026-08-31"], {}, categoryName, kindOf, noTodo);
    expect(lines(csv)).toEqual(["Datum;Von;Bis;Dauer;Minuten;Kategorie;Art;Notiz;Aufgabe"]);
  });

  it("beginnt mit einer BOM und endet mit einem Umbruch", () => {
    const csv = buildCsv(["2026-08-31"], {}, categoryName, kindOf, noTodo);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("schreibt eine Zeile je Block", () => {
    const csv = buildCsv(
      ["2026-08-31", "2026-09-01"],
      {
        "2026-08-31": [slot(36, 7, "Refactoring"), slot(37, 7, "Refactoring"), slot(44, 9)],
        "2026-09-01": [slot(56, 7)],
      },
      categoryName,
      kindOf,
      noTodo
    );

    expect(lines(csv).slice(1)).toEqual([
      "2026-08-31;09:00;09:30;0:30;30;Alpha;extern;Refactoring;",
      "2026-08-31;11:00;11:15;0:15;15;Daily;keine;;",
      "2026-09-01;14:00;14:15;0:15;15;Alpha;extern;;",
    ]);
  });

  it("haelt die Reihenfolge der uebergebenen Tage", () => {
    const csv = buildCsv(
      ["2026-09-01", "2026-08-31"],
      { "2026-08-31": [slot(36, 7)], "2026-09-01": [slot(36, 9)] },
      categoryName,
      kindOf,
      noTodo
    );
    expect(lines(csv).slice(1).map((row) => row.split(";")[0])).toEqual([
      "2026-09-01",
      "2026-08-31",
    ]);
  });

  it("laesst Tage ohne Buchung aus", () => {
    const csv = buildCsv(
      ["2026-08-31", "2026-09-01", "2026-09-02"],
      { "2026-09-01": [slot(36, 7)] },
      categoryName,
      kindOf,
      noTodo
    );
    expect(lines(csv)).toHaveLength(2);
  });

  it("fasst Notizen mit Semikolon oder Anfuehrungszeichen ein", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      { "2026-08-31": [slot(36, 7, 'Ticket 4711; Teil "A"')] },
      categoryName,
      kindOf,
      noTodo
    );
    expect(lines(csv)[1]).toBe(
      '2026-08-31;09:00;09:15;0:15;15;Alpha;extern;"Ticket 4711; Teil ""A""";'
    );
  });

  it("entschaerft eine Notiz, die wie eine Formel beginnt, mit einem Apostroph", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      { "2026-08-31": [slot(36, 7, "=HYPERLINK(\"http://evil\")")] },
      categoryName,
      kindOf,
      noTodo
    );
    // Fuehrendes = wuerde Excel/LibreOffice als Formel auswerten; der Apostroph
    // zwingt Text. Anfuehrungszeichen im Wert loesen zusaetzlich das Einfassen aus.
    expect(lines(csv)[1]).toBe(
      '2026-08-31;09:00;09:15;0:15;15;Alpha;extern;"\'=HYPERLINK(""http://evil"")";'
    );
  });

  it("entschaerft auch die anderen Formel-Trigger + - @ am Zellenanfang", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      {
        "2026-08-31": [
          slot(36, 7, "+1"),
          slot(37, 7, "+1"),
          slot(40, 9, "-2"),
          slot(44, 9, "@ref"),
        ],
      },
      categoryName,
      kindOf,
      noTodo
    );
    const rows = lines(csv);
    expect(rows[1].endsWith(";'+1;")).toBe(true);
    expect(rows[2].endsWith(";'-2;")).toBe(true);
    expect(rows[3].endsWith(";'@ref;")).toBe(true);
  });

  it("laesst eine harmlose Notiz unveraendert", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      { "2026-08-31": [slot(36, 7, "normaler Text")] },
      categoryName,
      kindOf,
      noTodo
    );
    expect(lines(csv)[1].endsWith(";normaler Text;")).toBe(true);
  });

  it("benennt eine geloeschte Kategorie ueber die uebergebene Funktion", () => {
    const csv = buildCsv(["2026-08-31"], { "2026-08-31": [slot(36, 99)] }, categoryName, kindOf, noTodo);
    expect(lines(csv)[1]).toContain("Unbekannt");
  });

  it("hat die Spalte Art nach der Kategorie", () => {
    expect(CSV_HEADER).toEqual([
      "Datum",
      "Von",
      "Bis",
      "Dauer",
      "Minuten",
      "Kategorie",
      "Art",
      "Notiz",
      "Aufgabe",
    ]);
  });

  it("schreibt die Zeitart je Buchung auf deutsch", () => {
    const csv = buildCsv(
      ["2026-09-16"],
      { "2026-09-16": [slot(36, 7)] },
      () => "Kunde X",
      () => "external",
      noTodo
    );
    expect(csv).toContain("Kunde X;extern;");
  });

  it("schreibt 'keine' fuer Nicht-Arbeitszeit", () => {
    const csv = buildCsv(
      ["2026-09-16"],
      { "2026-09-16": [slot(36, 7)] },
      () => "Pause",
      () => "none",
      noTodo
    );
    expect(csv).toContain("Pause;keine;");
  });

  it("schreibt 'intern' fuer eine geloeschte Kategorie", () => {
    const csv = buildCsv(["2026-08-31"], { "2026-08-31": [slot(36, 99)] }, categoryName, kindOf, noTodo);
    expect(lines(csv)[1]).toContain("Unbekannt;intern;");
  });
});

describe("buildCsv — Spalte Aufgabe", () => {
  it("schreibt den Titel der Aufgabe in die letzte Spalte", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      { "2026-08-31": [slot(36, 7, "Review", 5), slot(37, 7, "Review", 5)] },
      categoryName,
      kindOf,
      (id) => (id === 5 ? "Login reparieren" : "?")
    );
    expect(lines(csv)[1]).toBe("2026-08-31;09:00;09:30;0:30;30;Alpha;extern;Review;Login reparieren");
  });

  it("macht aus zwei Aufgaben in derselben Kategorie zwei Zeilen", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      { "2026-08-31": [slot(36, 7, "", 5), slot(37, 7, "", 6)] },
      categoryName,
      kindOf,
      noTodo
    );
    expect(lines(csv).slice(1).map((row) => row.split(";").at(-1))).toEqual([
      "Aufgabe 5",
      "Aufgabe 6",
    ]);
  });

  it("entschaerft einen Aufgabentitel, der wie eine Formel beginnt", () => {
    const csv = buildCsv(
      ["2026-08-31"],
      { "2026-08-31": [slot(36, 7, "", 5)] },
      categoryName,
      kindOf,
      () => "=1+1"
    );
    expect(lines(csv)[1].endsWith(";'=1+1")).toBe(true);
  });
});

describe("csvFileName", () => {
  it("nimmt den Montag der Woche in den Namen", () => {
    expect(csvFileName("2026-08-31")).toBe("zeiterfassung-2026-08-31.csv");
  });
});

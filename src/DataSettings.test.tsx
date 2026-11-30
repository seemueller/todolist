import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { BackupData, buildBackupFile, serializeBackup } from "./backupFormat";

const exportData = vi.fn();
const importData = vi.fn();
const offerFile = vi.fn();
vi.mock("./backupDb", () => ({
  exportData: () => exportData(),
  importData: (data: BackupData) => importData(data),
  offerFile: (text: string, name: string) => offerFile(text, name),
}));

let insideTauri = false;
vi.mock("./sqlClient", () => ({
  isTauri: () => insideTauri,
  getDb: () => Promise.reject(new Error("in Tests nicht verfuegbar")),
}));

import { DataSettings } from "./DataSettings";

function data(): BackupData {
  return {
    categories: [{ id: 1, name: "Kunde", color: "#7cc3f7", created_at: "c", time_kind: "internal" }],
    todos: [
      {
        id: 10, title: "A", description: "", status: "todo", type: "task", tags: ["mcp_token"],
        created_at: "t", due_date: null, category_id: 1, board_order: 0, deleted_at: null,
        completed_at: null, recurrence: null, recurrence_anchor: null,
      },
      {
        id: 11, title: "B", description: "", status: "todo", type: "task", tags: [],
        created_at: "t", due_date: null, category_id: null, board_order: 0,
        deleted_at: "2026-11-01T00:00:00.000Z", completed_at: null, recurrence: null, recurrence_anchor: null,
      },
    ],
    time_slots: [{ date: "2026-11-30", slot: 1, category_id: 1, note: "", todo_id: null }],
    time_settings: { target_slots_per_day: 32, show_weekend: false },
  };
}

function fileWith(text: string, name = "sicherung.json"): File {
  return new File([text], name, { type: "application/json" });
}

function chooseFile(file: File) {
  fireEvent.change(screen.getByLabelText("Importdatei wählen"), { target: { files: [file] } });
}

const validFile = () => fileWith(serializeBackup(buildBackupFile(data(), "0.22.2", new Date())));

describe("DataSettings", () => {
  beforeEach(() => {
    insideTauri = false;
    exportData.mockReset();
    importData.mockReset();
    offerFile.mockReset();
  });

  it("exportiert alle Daten als Datei mit Kopf", async () => {
    exportData.mockResolvedValue(data());
    offerFile.mockResolvedValue(true);
    render(<DataSettings onImported={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Daten exportieren" }));

    await screen.findByText(/Exportiert: 1 Aufgaben, 1 im Papierkorb, 1 Kategorien/);
    const [text, name] = offerFile.mock.calls[0];
    expect(name).toMatch(/^todolist-export-\d{4}-\d{2}-\d{2}\.json$/);
    const file = JSON.parse(text);
    expect(file.format).toBe("todolist-backup");
    expect(file.todos).toHaveLength(2);
  });

  it("meldet nichts, wenn der Speichern-Dialog abgebrochen wird", async () => {
    exportData.mockResolvedValue(data());
    offerFile.mockResolvedValue(false);
    render(<DataSettings onImported={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Daten exportieren" }));

    await waitFor(() => expect(offerFile).toHaveBeenCalled());
    expect(screen.queryByText(/Exportiert/)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("zeigt einen Exportfehler", async () => {
    exportData.mockRejectedValue(new Error("db weg"));
    render(<DataSettings onImported={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Daten exportieren" }));

    await screen.findByText(/Export ist fehlgeschlagen: Error: db weg/);
  });

  it("fragt vor dem Import deutlich nach und ersetzt erst nach Bestaetigung", async () => {
    importData.mockResolvedValue(undefined);
    const onImported = vi.fn();
    render(<DataSettings onImported={onImported} />);

    chooseFile(validFile());

    const confirm = await screen.findByRole("alertdialog", { name: "Import bestätigen" });
    expect(confirm.textContent).toMatch(/ersetzt ALLE vorhandenen Daten/);
    expect(confirm.textContent).toMatch(/1 Aufgaben, 1 im Papierkorb, 1 Kategorien und 1 gebuchte/);
    expect(importData).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Ja, alle Daten ersetzen" }));

    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(importData).toHaveBeenCalledWith(data());
  });

  it("nennt im Desktop die automatische Sicherung", async () => {
    insideTauri = true;
    render(<DataSettings onImported={() => {}} />);
    chooseFile(validFile());
    await screen.findByText(/Vorher wird automatisch eine Sicherung/);
  });

  it("warnt im Browser, dass es keine automatische Sicherung gibt", async () => {
    render(<DataSettings onImported={() => {}} />);
    chooseFile(validFile());
    await screen.findByText(/keine automatische Sicherung/);
  });

  it("bricht ab, ohne etwas zu aendern", async () => {
    render(<DataSettings onImported={() => {}} />);
    chooseFile(validFile());
    await screen.findByRole("alertdialog");

    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(importData).not.toHaveBeenCalled();
  });

  it("lehnt eine ungueltige Datei mit verstaendlicher Meldung ab, ohne zu fragen", async () => {
    render(<DataSettings onImported={() => {}} />);

    chooseFile(fileWith('{"format":"todolist-backup","format_version":1,"categories":[]}', "kaputt.json"));

    await screen.findByText(/„kaputt.json“ lässt sich nicht importieren: .*"todos".*fehlt/);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(importData).not.toHaveBeenCalled();
  });

  it("meldet einen gescheiterten Import und laedt nicht neu", async () => {
    importData.mockRejectedValue("Sicherung vor dem Import fehlgeschlagen");
    const onImported = vi.fn();
    render(<DataSettings onImported={onImported} />);
    chooseFile(validFile());
    await screen.findByRole("alertdialog");

    fireEvent.click(screen.getByRole("button", { name: "Ja, alle Daten ersetzen" }));

    await screen.findByText(/Import ist fehlgeschlagen, deine Daten sind unverändert/);
    expect(onImported).not.toHaveBeenCalled();
  });
});

// Der Abschnitt "Daten" im Einstellungs-Popup: alles exportieren, alles
// ersetzen. Das Format und seine Pruefung liegen in backupFormat.ts, die
// Speicherwege in backupDb.ts -- hier steht nur der Ablauf fuer die Nutzerin.
//
// Der Import prueft die Datei, bevor er fragt: eine kaputte Datei soll nicht
// erst eine Bestaetigung verlangen und dann scheitern.

import { ChangeEvent, useRef, useState } from "react";

import {
  BackupData,
  BackupFormatError,
  buildBackupFile,
  exportFileName,
  parseBackup,
  serializeBackup,
  summarizeBackup,
} from "./backupFormat";
import { exportData, importData, offerFile } from "./backupDb";
import { isTauri } from "./sqlClient";
import { APP_VERSION } from "./version";

interface PendingImport {
  fileName: string;
  data: BackupData;
}

interface DataSettingsProps {
  /** Nach einem gelungenen Import: die Ansicht muss alles neu laden. */
  onImported: () => void;
}

function describe(data: BackupData): string {
  const s = summarizeBackup(data);
  return (
    `${s.todos} Aufgaben, ${s.trashed} im Papierkorb, ${s.categories} Kategorien ` +
    `und ${s.timeSlots} gebuchte Viertelstunden`
  );
}

/** FileReader statt `file.text()`: jsdom kennt das eine, nicht das andere. */
function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Datei nicht lesbar"));
    reader.readAsText(file);
  });
}

export function DataSettings({ onImported }: DataSettingsProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleExport() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const now = new Date();
      const data = await exportData();
      const text = serializeBackup(buildBackupFile(data, APP_VERSION, now));
      if (await offerFile(text, exportFileName(now))) {
        setNotice(`Exportiert: ${describe(data)}.`);
      }
    } catch (err) {
      setError(`Der Export ist fehlgeschlagen: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Zuruecksetzen, damit dieselbe Datei nach einer Korrektur wieder ein
    // change-Ereignis ausloest.
    event.target.value = "";
    if (!file) return;
    setError(null);
    setNotice(null);
    setPending(null);
    try {
      const data = parseBackup(await readText(file));
      setPending({ fileName: file.name, data });
    } catch (err) {
      const reason = err instanceof BackupFormatError ? err.message : String(err);
      setError(`„${file.name}“ lässt sich nicht importieren: ${reason}`);
    }
  }

  async function confirmImport() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await importData(pending.data);
      setPending(null);
      onImported();
    } catch (err) {
      setError(`Der Import ist fehlgeschlagen, deine Daten sind unverändert: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="data-settings">
      <div className="data-actions">
        <button type="button" className="data-btn" onClick={handleExport} disabled={busy}>
          Daten exportieren
        </button>
        <button
          type="button"
          className="data-btn"
          onClick={() => fileInput.current?.click()}
          disabled={busy}
        >
          Daten importieren
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          className="data-file"
          onChange={handleFile}
          aria-label="Importdatei wählen"
          tabIndex={-1}
        />
      </div>

      {pending && (
        <div className="data-confirm" role="alertdialog" aria-label="Import bestätigen">
          <p>
            <strong>Der Import ersetzt ALLE vorhandenen Daten.</strong> Aufgaben, Papierkorb,
            Kategorien, Zeitbuchungen und Zeit-Einstellungen werden durch den Inhalt von
            „{pending.fileName}“ ersetzt: {describe(pending.data)}.
          </p>
          <p>
            {isTauri()
              ? "Vorher wird automatisch eine Sicherung der jetzigen Daten angelegt."
              : "Im Browser gibt es keine automatische Sicherung — exportiere vorher, wenn du den jetzigen Stand behalten willst."}
          </p>
          <button type="button" className="danger" onClick={confirmImport} disabled={busy}>
            Ja, alle Daten ersetzen
          </button>
          <button type="button" onClick={() => setPending(null)} disabled={busy}>
            Abbrechen
          </button>
        </div>
      )}

      {notice && (
        <p className="mcp-hint" role="status">
          {notice}
        </p>
      )}
      {error && <p className="error">{error}</p>}

      <p className="mcp-hint">
        Der Export enthält Aufgaben samt Papierkorb, Kategorien, Zeitbuchungen und die
        Einstellungen der Zeiterfassung — nicht den MCP-Token. Damit ziehst du auf einen
        anderen Rechner um oder hebst einen Stand auf.
        {isTauri() && " Zusätzlich legt die App jeden Tag beim Start eine Sicherung an und behält die letzten 14."}
      </p>
    </div>
  );
}

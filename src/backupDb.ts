// Export, Import und Tagessicherung. Wie db.ts und timeDb.ts ein duenner
// Dispatcher: die Vertraege stehen an BackupStore in storeTypes.ts, das Format
// in backupFormat.ts. Dazu die Wege, eine Datei loszuwerden -- Speichern-Dialog
// in Tauri, Download im Browser.

import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

import { BackupData, localDateKey } from "./backupFormat";
import { localBackupStore } from "./backupStoreLocal";
import { sqlBackupStore } from "./backupStoreSql";
import { isTauri } from "./sqlClient";
import { BackupStore } from "./storeTypes";

function store(): BackupStore {
  return isTauri() ? sqlBackupStore : localBackupStore;
}

export function exportData(): Promise<BackupData> {
  return store().exportData();
}

export function importData(data: BackupData): Promise<void> {
  return store().importData(data);
}

/**
 * Die Tagessicherung (src-tauri/src/backup.rs). Nur in Tauri; im Browser gibt
 * es keine Datenbankdatei. Das Datum ist der Kalendertag in Ortszeit -- Rust
 * kennt die Zeitzone nicht. Wer das ruft, wartet nicht darauf: der Start darf
 * nicht an einer Sicherung haengen.
 */
export async function runDailyBackup(now: Date = new Date()): Promise<void> {
  if (!isTauri()) return;
  const outcome = await invoke<string>("run_daily_backup", { today: localDateKey(now) });
  console.info(`Tagessicherung ${outcome}`);
}

/**
 * Bietet `text` als Datei an. In Tauri ueber den Speichern-Dialog, im Browser
 * als Download. `false` heisst: im Dialog abgebrochen.
 */
export async function offerFile(text: string, fileName: string): Promise<boolean> {
  if (isTauri()) {
    const path = await save({
      defaultPath: fileName,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (path === null) return false;
    await invoke("save_export_file", { path, contents: text });
    return true;
  }
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Erst nach dem Klick freigeben; der Download hat die Daten dann schon.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return true;
}

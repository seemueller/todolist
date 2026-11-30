# Automatische Sicherung, Export und Import

Datum: 2026-11-30

## Ziel

Datenverlust verhindern und den Umzug auf einen neuen Rechner ermöglichen:

1. **Automatische Sicherung** (nur Desktop): beim Start höchstens einmal pro
   Kalendertag eine Kopie der Datenbank.
2. **Export** aller Daten als JSON-Datei, im Desktop und im Browser.
3. **Import** einer solchen Datei, der **alle** vorhandenen Daten ersetzt.

Keine Migration, kein neues MCP-Tool.

## Automatische Sicherung

- `src-tauri/src/backup.rs`. Kopie per `VACUUM INTO` über den Pool, den das
  Frontend geöffnet hat — konsistent auch bei offener Verbindung, ohne die Datei
  zu kopieren, während SQLite in sie schreibt.
- Ziel: `<app_data_dir>/backups/todolist-YYYY-MM-DD.db`. Liegt die Datei für
  heute schon da, passiert nichts. Danach bleiben die 14 jüngsten Tagessicherungen
  stehen, ältere werden gelöscht. Fremde Dateien im Ordner fasst die Rotation
  nicht an: sie sieht nur Namen, die exakt dem Schema entsprechen.
- **Das Datum kommt aus dem Frontend** (`run_daily_backup(today)`), nicht aus
  Rust. „Kalendertag" heißt Ortszeit, und Rust kennt ohne zusätzliche Crate
  (`chrono`/`time` mit Zeitzonen-Feature) nur UTC. Der Command prüft das Format
  streng, bevor es in einen Dateinamen geht.
- Ausgelöst in `main.tsx` nach der localStorage-Migration (dann ist der Pool
  geladen) und **nicht abgewartet**: der Start rendert sofort. Ein Fehler landet
  per `console.error` im Debug-Panel bzw. per `eprintln!` im Rust-Log, die App
  läuft weiter.

## Format

```json
{
  "format": "todolist-backup",
  "format_version": 1,
  "app_version": "0.22.2",
  "exported_at": "2026-11-30T10:15:00.000Z",
  "categories": [{ "id", "name", "color", "created_at", "time_kind" }],
  "todos": [{ "id", "title", "description", "status", "type", "tags",
              "created_at", "due_date", "category_id", "board_order", "deleted_at" }],
  "time_slots": [{ "date", "slot", "category_id", "note" }],
  "time_settings": { "target_slots_per_day", "show_weekend" }
}
```

- **snake_case wie die Spalten.** Wer eine Spalte hinzufügt, findet den Namen
  wieder, und der Rust-Command deserialisiert dieselbe Struktur ohne Umbenennen.
- **Unbekannte Felder werden ignoriert** — auf beiden Seiten (TS liest gezielt,
  serde ignoriert per Vorgabe). Parallel kommen Spalten dazu (`completed_at`,
  Wiederholung, `time_slots.todo_id`); eine neuere Datei bleibt in einer älteren
  App importierbar, solange das Format additiv wächst. `format_version` steigt
  nur bei einem Bruch; eine höhere Version als die bekannte wird abgelehnt.
- **Neue Felder beim Import optional**, mit dem Vorgabewert der Spalte — sonst
  wird jede bisherige Datei unlesbar.
- Nicht enthalten: `mcp_token` und überhaupt `app_settings` (ein Token gehört
  zur Installation, nicht zu den Daten), `done` (folgt aus `status`),
  `category_name`/`category_color` (denormalisiert, folgen aus der Kategorie),
  die abgeschaffte `priority`, Oberflächen-Vorlieben aus `localStorage`.
- Papierkorb-Einträge sind dabei, **mit** `deleted_at`, damit die
  Aufbewahrungsfrist nach dem Umzug weiterläuft.
- **Ids bleiben erhalten.** Aufgaben und Zeitbuchungen verweisen über sie auf
  Kategorien; da der Import alles ersetzt, gibt es keine Kollision.

## Validierung

`parseBackup` in `src/backupFormat.ts` prüft die ganze Datei, bevor irgendetwas
geschrieben wird, und wirft `BackupFormatError` mit einer deutschen Meldung, die
die Stelle nennt („Aufgabe 3: Status "fertig" ist unbekannt …"). Kein
Teil-Import, kein stilles Verwerfen:

- Kategorienamen kanonisch (`canonicalCategoryName`), nicht leer, eindeutig über
  `categoryNameKey`.
- Tags über `normalizeTag`; ein Tag, das dabei verworfen würde, ist ein Fehler.
- Status, Typ und Zeitart nur aus den bekannten Werten — anders als
  `toTodoType`/`toTimeKind` kein Rückfall, denn ein still umgestufter Wert fällt
  niemandem auf.
- Fälligkeit und Buchungsdatum als `YYYY-MM-DD`, Slot `0..95`, (Datum, Slot)
  eindeutig, Ids eindeutig, `category_id` einer Aufgabe muss auf eine Kategorie
  der Datei zeigen. Die einer Zeitbuchung darf ins Leere zeigen — das ist im
  Datenmodell erlaubt („Gelöschte Kategorie").

Der Rust-Command prüft die Invarianten, an denen die Datenbank hängt, noch
einmal (`tags::normalize_tag`, `category_name_key` aus `mcp/store.rs`, bekannte
Werte, Verweise) — er ist von außen aufrufbar und verlässt sich nicht auf das
Frontend.

## Import

- **Desktop:** Tauri-Command `import_backup(data, stamp)` in
  `src-tauri/src/restore.rs`. Zuerst `VACUUM INTO`
  `backups/todolist-<stamp>-vor-import.db` (scheitert das, wird nicht
  importiert), dann **eine** Transaktion: alles löschen (`todo_tags`, `todos`,
  `categories`, `time_slots`, `time_settings`), alles einfügen, `COMMIT`.
  `app_settings` bleibt unberührt, der MCP-Token also auch. Vor-Import-Sicherungen
  rotieren getrennt von den Tagessicherungen, ebenfalls 14.
- **Browser:** `localStorage` ersetzen. Alle Werte werden vorher serialisiert;
  scheitert ein `setItem` (Speicher voll), werden die alten Werte
  zurückgeschrieben.
- Danach lädt die Seite neu (`window.location.reload()`): Liste, Brett und
  Zeiterfassung halten eigenen Zustand, ein Neuladen erwischt alle zugleich.

## Export

- Daten über eine eigene, kleine Store-Schnittstelle `BackupStore`
  (`exportData`/`importData`) mit zwei Implementierungen
  (`backupStoreSql.ts`, `backupStoreLocal.ts`) und Dispatcher `backupDb.ts` —
  statt `TodoStore` und `TimeStore` um je zwei Methoden wachsen zu lassen.
- **Desktop:** Speichern-Dialog über `tauri-plugin-dialog` (Crate und npm-Paket
  beide `~2.7.3`), geschrieben wird die Datei vom Command `save_export_file`.
  Nicht 2.8: die zieht über `tauri-plugin-fs` 2.6+ `tauri` 2.12 nach, und dann
  müssten `tauri`, `@tauri-apps/api` und die CLI mit — ein Upgrade, das nicht in
  diesen Strang gehört. Im Lockfile steht darum `tauri-plugin-fs` 2.5.2.
  Das ist schlanker als `tauri-plugin-fs` samt Pfad-Scopes; der Command nimmt nur
  Pfade auf `.json`.
- **Browser:** Download über ein Blob und einen `<a download>`.
- Dateiname-Vorschlag: `todolist-export-YYYY-MM-DD.json`.

Der Import liest die Datei in beiden Umgebungen über ein
`<input type="file">` — das funktioniert auch in der Tauri-Webview und braucht
weder einen Öffnen-Dialog noch Lesezugriff aus Rust.

## Oberfläche

Das Popup hinter dem Fußzeilen-Knopf heißt jetzt **Einstellungen** und hat zwei
Abschnitte: „MCP-Server" (unverändert) und „Daten" mit „Daten exportieren" und
„Daten importieren". Nach der Dateiauswahl wird zuerst geprüft; erst eine gültige
Datei führt zur Bestätigung, die nennt, was drinsteht, und dass sie **alle**
vorhandenen Daten ersetzt (im Desktop: „vorher wird automatisch eine Sicherung
angelegt").

# TodoList

Eine einfache Desktop-TODO-Listen-Anwendung für Windows, macOS und Linux.

## Stack

- [Tauri 2](https://tauri.app/) (Rust-Backend, kleine Binaries)
- React + TypeScript + Vite
- SQLite via `tauri-plugin-sql` für lokale Datenspeicherung

## Funktionen

- **Liste und Brett:** Aufgaben als Liste mit Filtern (Fälligkeit, Status, Typ,
  Kategorie) oder als Kanban-Brett mit den Spalten Wartend, Zu tun, In
  Bearbeitung und Erledigt; Karten per Ziehen verschieben und sortieren.
- **Kategorien** mit Farbe und Zeitart (Arbeitszeit oder intern).
- **Typen:** Bug, Task oder Story, farbig an Zeile und Karte.
- **Tags** an jeder Aufgabe, dazu gespeicherte **Tag-Filter** mit Regeln
  („hat"/„hat nicht"), gültig für Liste und Brett.
- **Beschreibung** in Markdown, im Detailfenster gesetzt angezeigt.
- **Suche** über Titel, Beschreibung und Tags, in Liste und Brett.
- **Papierkorb und Rückgängig:** Gelöschtes lässt sich sofort zurückholen oder
  später aus dem Papierkorb wiederherstellen.
- **Zeiterfassung** im Viertelstundenraster je Woche, mit CSV-Export und
  Auswertung nach Kategorie.
- **MCP-Server:** Solange die Desktop-App läuft, können KI-Assistenten Aufgaben
  und Zeitbuchungen lesen und schreiben (lokal, mit Token). Details in
  [`AGENTS.md`](AGENTS.md#mcp-server).
- **Auto-Update** der installierten App, mit Changelog in der App.
- **Tastenkürzel:** `N` neue Aufgabe, `/` oder `Strg+F` Suche, `1`/`2`/`3`
  Liste/Brett/Zeit, `?` zeigt die Übersicht.
- Lokale Speicherung in einer SQLite-Datenbank (keine Anmeldung, kein Server nötig).

## Oberfläche

Die Gestaltung folgt einem verbindlichen Styleguide: [`STYLEGUIDE.md`](STYLEGUIDE.md).
Wiederverwendbare Bausteine liegen unter `src/ui/`.

## Entwicklung

```bash
npm install
npm run tauri dev
```

## Build

```bash
npm run tauri build
```

## Lizenz

MIT — siehe [`LICENSE`](LICENSE).

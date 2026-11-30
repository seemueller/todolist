# Erledigt-Zeitpunkt und Wochen-Rückblick

Datum: 2026-11-30

## Ziel

Eine Aufgabe merkt sich, **wann** sie erledigt wurde. Darauf baut ein
**Rückblick** in der Zeit-Ansicht auf: pro Tag der angezeigten Woche, was
erledigt wurde, und wie viel Arbeitszeit an dem Tag gebucht ist.

## Teil 1 — `todos.completed_at`

### Datenmodell

- Migration 17: `ALTER TABLE todos ADD COLUMN completed_at TEXT DEFAULT NULL;`
- Bestehende erledigte Aufgaben bleiben `NULL`. Der Zeitpunkt ist unbekannt;
  `created_at` als Ersatz wäre geraten und würde den Rückblick mit Aufgaben
  füllen, die an einem ganz anderen Tag fertig wurden.
- `Todo.completed_at: string | null`, `TodoRow.completed_at?` optional (alte
  localStorage-Einträge), `fromRow` setzt `null`, wenn es fehlt.

### Format und Zeitzone

`created_at` und `deleted_at` stehen überall als UTC-ISO mit Millisekunden und
`Z` (`2026-11-30T13:05:00.000Z`): `toISOString()` im Frontend,
`strftime('%Y-%m-%dT%H:%M:%fZ','now')` in Rust. `completed_at` übernimmt genau
dieses Format — ein zweites Format in derselben Tabelle wäre eine Falle für
jeden Textvergleich.

Gespeichert wird also ein Zeitpunkt, nicht ein Tag. Der **Tag** entsteht erst
beim Lesen, und zwar in **lokaler Zeit**: die Oberfläche über `new Date(iso)`
(`completedDayKey` in `types.ts`), MCP über SQLites
`date(completed_at, 'localtime')`. Beide nehmen die Zeitzone des Rechners, auf
dem die App läuft — eine um 23:30 abgehakte Aufgabe gehört zu diesem Tag, nicht
zum UTC-Folgetag.

### Die Regel (`nextCompletedAt` in `src/types.ts`)

Aus altem Zustand (`status`, `completed_at`), neuem Status und „jetzt":

| vorher       | nachher      | `completed_at`         |
|--------------|--------------|------------------------|
| nicht `done` | `done`       | jetzt                  |
| `done`       | `done`       | unverändert (auch NULL)|
| beliebig     | nicht `done` | `NULL`                 |

„Unverändert bei done → done" heißt: ein erneutes Setzen (Brett-Zug innerhalb
der Erledigt-Spalte, MCP-Aufruf mit `status: "done"` für eine erledigte
Aufgabe) verschiebt den Zeitpunkt nicht, und eine vor dem Update erledigte
Aufgabe bekommt nicht nachträglich einen falschen.

Die Falltabelle liegt in `src-tauri/src/completed_cases.json` (Muster
`tag_cases.json`). Erwartet wird `"now"`, `"unchanged"` oder `null`.

Wer die Regel anwendet:

- **localStorage-Store**: ruft `nextCompletedAt` in `updateTodoStatus`,
  `updateTodoStatusAndOrder` und `toggleTodoDone`; Test gegen die Tabelle.
- **SQL-Store**: ein `CASE`-Ausdruck im selben UPDATE (`completedAtSql`), weil
  ein Lesen vor dem Schreiben zwei Plugin-Aufrufe und damit ein Fenster wäre.
  In SQLite sieht die rechte Seite eines UPDATE die **alten** Spaltenwerte,
  `status = 'done'` im CASE prüft also den Zustand vorher.
- **Rust-MCP** (`update_todo` mit `status`): derselbe CASE-Ausdruck, gebunden an
  `strftime(...,'now')`. Der Rust-Test schickt jede Zeile der Tabelle durch
  `update_todo` gegen eine echte In-Memory-SQLite — damit ist die SQL-Fassung
  der Regel gegen dieselbe Tabelle geprüft wie die TS-Funktion.

Der TS-SQL-Ausdruck kann unter jsdom nicht gegen SQLite laufen; sein Test prüft
die Anweisung und die Parameter. Dass er wörtlich derselbe ist wie der in Rust
(bis auf die Platzhalter), sichert ein Rust-Test, der `src/todoStoreSql.ts`
liest.

`toggleTodoDone(id, false)` setzt wie bisher `todo` — das ist „wieder öffnen"
und leert den Zeitpunkt. `updateTodoFields` ändert keinen Status und lässt
`completed_at` in Ruhe; `restoreTodo` aus dem Papierkorb ebenso.

### localStorage → SQLite

`migrateLocalStorage.ts` übernimmt `completed_at`, wenn es ein String ist und
die Aufgabe erledigt ist; sonst `NULL`.

### MCP

- `list_todos` liefert `completed_at` (UTC-ISO oder `null`).
- Neue optionale Filter `completed_since` / `completed_until`, je `YYYY-MM-DD`,
  **inklusiv**, bezogen auf den lokalen Kalendertag. Gesetzt heißt zugleich:
  Aufgaben ohne `completed_at` (offen oder vor dem Update erledigt) kommen
  nicht zurück. Kaputtes Datum ist ein Tool-Fehler über `check_date`; liegt
  `completed_since` hinter `completed_until`, ist das ebenfalls ein
  Tool-Fehler — ein leeres Ergebnis sähe aus wie „nichts erledigt".
- Kein neues Tool. `store::list_todos_filtered` nimmt die Filter als Struktur;
  `store::list_todos` bleibt als Test-Hülle mit der alten Signatur, damit die
  bestehenden Tests (und parallele Branches) nicht umgeschrieben werden müssen.

### Oberfläche

- Detailfenster: Zeile „Erledigt am 30.11.2026, 14:05" unter den Feldern, wenn
  `completed_at` gesetzt ist (`formatCompletedAt`, lokale Zeit).
- **Kein „Heute erledigt"-Filter in der Liste.** Die Filterleiste trennt
  Fälligkeit (Chips) und Status (Segment Alle/Offen/Erledigt). „Heute erledigt"
  wäre weder das eine noch das andere: als Fälligkeits-Chip vermischte es zwei
  Datumsbedeutungen, als viertes Status-Segment überschnitte es sich mit
  „Erledigt". Die Frage „was habe ich heute geschafft" beantwortet der
  Rückblick besser, und `App.tsx` bleibt als Merge-Hotspot unberührt.

## Teil 2 — Rückblick

- Knopf „Rückblick der Woche" (`aria-label`) in der Kopfzeile der Zeit-Ansicht,
  direkt neben „Auswertung der Zeiterfassung"; neues Icon `ReviewIcon`
  (Haken in einer Liste), strichbasiert wie die übrigen.
- `src/ReviewModal.tsx`, `Modal variant="stats"` (gleiche Breite wie die
  Auswertung). Pro Tag eine Überschrift „Mo 30.11." mit der Arbeitszeit des
  Tages, darunter die erledigten Aufgaben: Titel, `CategoryBadge`, `TypeBadge`.
- Tage ohne erledigte Aufgabe **und** ohne Arbeitszeit fallen weg. Samstag und
  Sonntag zählen mit, wenn dort etwas ist — wie in der Auswertung, unabhängig
  vom Wochenend-Schalter.
- Arbeitszeit: `splitByWorkTime(sumByCategory(...))` + `sumSlots`, also dieselbe
  Regel wie die Wochensumme (Zeitart `none` zählt nicht, gelöschte Kategorien
  zählen als Arbeitszeit).
- Hinweis am Ende: Aufgaben, die vor diesem Update erledigt wurden, haben
  keinen Zeitpunkt und erscheinen nicht.
- Daten: `db.listTodos()` (bestehend, kein neues Store-Interface) und
  `timeDb.listRange(montag, sonntag)`. Die Auswahl „an diesem Tag erledigt"
  macht `buildWeekReview` in `src/review.ts` — rein, mit Unit-Tests. Innerhalb
  eines Tages nach `completed_at` aufsteigend (Reihenfolge des Tages).
- Aufgaben im Papierkorb erscheinen nicht — `listTodos` liefert sie nicht.

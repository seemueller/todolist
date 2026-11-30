# Zeitbuchung einer Aufgabe zuordnen

Datum: 2026-11-30

## Ziel

Eine gebuchte Viertelstunde kann optional einer Aufgabe gehören. Damit lässt
sich beantworten, wie viel Zeit in Aufgabe X steckt — im Detailfenster der
Aufgabe, im CSV-Export und über MCP.

Nicht Teil dieses Umbaus: eine Auswertung „Zeit je Aufgabe" in der Statistik,
ein Pinsel „Aufgabe" im Raster, Buchen direkt aus der Aufgabenliste.

## Datenmodell

- **Migration 18** `add_todo_id_to_time_slots`:
  `ALTER TABLE time_slots ADD COLUMN todo_id INTEGER DEFAULT NULL;` plus ein
  Index auf `todo_id` für die Summe im Detailfenster.
- **Bewusst kein Fremdschlüssel.** Derselbe Grund wie bei Migration 9: sqlx
  schaltet `foreign_keys` ein, ein `ON DELETE CASCADE` würde beim endgültigen
  Löschen einer Aufgabe ihre gebuchte Zeit mitreißen, und `ON DELETE SET NULL`
  würde die Zuordnung still vergessen. Eine Buchung überlebt ihre Aufgabe; die
  Oberfläche nennt sie dann „Gelöschte Aufgabe", eine Aufgabe im Papierkorb
  behält ihren Titel mit dem Zusatz „(Papierkorb)".
- `DaySlot.todo_id: number | null` ist **Pflichtfeld** im Typ, nicht optional.
  Jeder, der einen Slot baut, muss sich entscheiden — ein vergessenes Feld
  fiele sonst still auf „keine Aufgabe" (die Falle aus AGENTS.md). Optional ist
  es nur beim Lesen: alte localStorage-Einträge und die Migration aus
  localStorage setzen fehlende oder kaputte Werte auf `null`.

## Blockregel (`src/timeSlots.ts`)

Ein Block ist ein Lauf zusammenhängender Viertelstunden mit **gleicher
Kategorie und gleicher `todo_id`**. Zwei angrenzende Läufe derselben Kategorie,
aber verschiedener Aufgaben, sind zwei Blöcke.

Die Notiz ist bewusst **kein** Trennkriterium, obwohl der Auftrag das nannte:
sie gehört schon heute dem Block (`normalizeNotes` schreibt die erste
nichtleere Notiz auf alle Slots des Blocks). Wäre sie Teil der Identität, bekäme
ein angemalter Nachbar-Slot mit leerer Notiz einen eigenen Block, und die
Notiz-Vererbung beim Verlängern wäre weg. Innerhalb eines Blocks ist die Notiz
nach jedem Schreiben ohnehin gleich — die Bedingung „Notiz gleich" ist damit
erfüllt, ohne dass sie Blöcke zerschneidet.

**Vererbung beim Malen** (`applyPaint`): frisch gemalte Slots übernehmen die
Aufgabe ihres linken Nachbarn, wenn der direkt angrenzt und dieselbe Kategorie
hat; sonst die des rechten; sonst `null`. Wer einen Block verlängert, verlängert
damit auch seine Aufgabe — genau wie bei der Notiz. Ein Lauf, der zwei Blöcke
verschiedener Aufgaben verbindet, schließt sich dem linken an.

`setBlockTodo(slots, slot, todoId)` setzt die Aufgabe auf alle Slots des
Blocks, in dem `slot` liegt, und normalisiert danach die Notizen — verschmilzt
der Block dadurch mit einem Nachbarn, gewinnt dessen erste nichtleere Notiz
nach der bekannten Regel.

## Speicher

- `TimeStore` bekommt zwei Funktionen, beide Implementierungen, Vertrag in
  `storeTypes.ts`:
  - `setBlockTodo(date, slot, todoId)` — wie `setBlockNote`.
  - `countTodoSlots(todoId)` — Anzahl aller Viertelstunden mit dieser Aufgabe,
    über alle Tage. Eine eigene Abfrage statt `listRange` über „alles", weil das
    Detailfenster sonst die komplette Historie laden müsste.
- `replace_time_day` (Rust) nimmt `todo_id` je Slot mit (`#[serde(default)]`,
  damit ein alter Aufrufer ohne das Feld weiter funktioniert) und schreibt es in
  derselben Transaktion. Der Rust-Test deckt Speichern, Ersetzen und den Fehler
  mittendrin mit Aufgaben ab.

## Oberfläche

- **Blockliste der Zeit-Ansicht:** neben dem Kategorie-Badge ein Auswahlfeld
  „Aufgabe" (`.category-select.time-todo-select`). Optionen: „Keine Aufgabe",
  dann die offenen Aufgaben der Block-Kategorie, dann alle übrigen offenen
  Aufgaben, je als `optgroup`. Ist dem Block eine erledigte, im Papierkorb
  liegende oder gelöschte Aufgabe zugeordnet, steht sie zusätzlich als
  gewählte Option drin, damit das Feld nicht lügt. Die Reihenfolge rechnet
  `todoOptions` in `src/timeTodos.ts` (rein, getestet).
- **Kein neuer Baustein `TodoSelect`:** es gibt genau einen Aufrufort. Nach
  STYLEGUIDE entsteht ein Baustein erst beim zweiten.
- **Notiz-Vorschlag:** hat der Block eine Aufgabe, aber keine Notiz, zeigt das
  Notizfeld den Aufgabentitel als Platzhalter, und das Raster beschriftet den
  Block mit dem Titel (`noteLabels` nimmt dafür eine Pflicht-Funktion
  `todoTitle`). Geschrieben wird der Titel nicht in die Notiz: die Zuordnung
  steht schon in `todo_id`, eine kopierte Notiz liefe bei jeder Umbenennung der
  Aufgabe auseinander.
- **Titel auflösen:** die Ansicht bekommt die lebenden Aufgaben von `App`
  (`todos`) und lädt die des Papierkorbs selbst nach (`listDeletedTodos`), bei
  jedem Neuladen der Woche.
- **Detailfenster:** Zeile „Gebucht: 2 h 15 min" (`formatBookedTime`),
  geladen über `countTodoSlots` beim Öffnen. Null heißt „0 min".

## CSV

Neue Spalte „Aufgabe" am **Ende** — bestehende Auswertungen, die über
Spaltenpositionen arbeiten, bleiben heil. `buildCsv`/`blockRow` bekommen
`todoTitle` als **Pflichtparameter**, ohne Vorgabewert (AGENTS.md).

## MCP

- `book_time` bekommt optional `todo_id`. Eine unbekannte Id ist ein
  Tool-Fehler („Es gibt keine Aufgabe mit der Id 7 …"), eine Aufgabe im
  Papierkorb ebenso, mit dem Hinweis, sie erst wiederherzustellen. Eine
  erledigte Aufgabe ist erlaubt — Zeit auf Erledigtes nachzutragen ist normal.
  Die Antwort trägt `todo_id` und `todo_title`.
- `get_week_time` liefert die Buchungen weiterhin je Viertelstunde (Blöcke gibt
  diese Antwort nicht), jede jetzt mit `todo_id` und `todo_title`. Der Titel
  kommt per `LEFT JOIN`, also auch für Aufgaben im Papierkorb; für eine
  endgültig gelöschte Aufgabe ist er `null`, die `todo_id` bleibt stehen.
- Kein neues Tool, weiterhin sieben.

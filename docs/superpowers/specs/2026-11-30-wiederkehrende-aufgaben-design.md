# Wiederkehrende Aufgaben

Datum: 2026-11-30

## Ziel

„Jeden Montag Timesheet", „Monatsende Reisekosten": eine Aufgabe trägt eine
**Wiederholung**. Wird sie erledigt, entsteht sofort die nächste — mit derselben
Beschreibung, demselben Typ, derselben Kategorie und denselben Tags, fällig zum
nächsten Termin.

Nicht Teil: freie Intervalle („alle 3 Tage"), Wochentags-Masken, ein Enddatum
der Serie, Nachholen verpasster Termine.

## Datenmodell

- Spalte `todos.recurrence TEXT NULL` (Migration 19). Werte: `daily`,
  `weekdays` (Mo–Fr), `weekly`, `monthly`, `yearly`; `NULL` heißt einmalig.
- `Todo.recurrence: Recurrence | null`. `toRecurrence` in `types.ts` liest
  gespeicherte Werte; Unbekanntes und Fehlendes (alte localStorage-Einträge)
  wird `null` — eine unbekannte Wiederholung erzeugt lieber nichts als etwas
  Falsches.
- Spalte `todos.recurrence_anchor INTEGER NULL` (Migration 20): der **Ankertag**
  (1–31) einer monatlichen oder jährlichen Wiederholung. Er steht nicht im
  `Todo`-Typ, sondern bleibt in den Stores (wie `deleted_at`). Gesetzt wird er,
  wenn eine Wiederholung gesetzt wird, und wenn sich die Fälligkeit einer
  wiederkehrenden Aufgabe ändert — jeweils auf den Tag der Fälligkeit; mit der
  Wiederholung geleert. Die Regel ist `nextRecurrenceAnchor` in `types.ts`,
  gespiegelt im SQL-Store (CASE im selben UPDATE) und als
  `recurrence::next_recurrence_anchor`. Die Folgeaufgabe erbt ihn. `NULL`
  (Altbestand) heißt: Tag der aktuellen Fälligkeit.

## Die Regel: nächste Fälligkeit

`nextDueDate(due, recurrence, today, anchor)` in `src/types.ts`, gespiegelt als
`recurrence::next_due_date` in `src-tauri/src/recurrence.rs`. Beide testen gegen
`src-tauri/src/recurrence_cases.json`.

- Vom bisherigen Fälligkeitstag aus wird **mindestens einmal** um ein Intervall
  weitergeschaltet, dann so lange weiter, bis der Termin `>= today` ist.
  Verpasste Termine werden nicht nachgeholt; wer früh erledigt, bekommt den
  übernächsten Termin nicht geschenkt, sondern den nächsten.
- `weekdays`: der nächste Tag Mo–Fr nach dem bisherigen.
- `monthly`: Tag = min(Ankertag, Tage im Zielmonat) — 31.01. → 28.02. → 31.03.
  → 30.04.; ein Anker 30 bleibt am 30. (28.02. → 30.03.).
- `yearly`: gleicher Monat, Tag = min(Ankertag, Tage) — 29.02.2028 →
  28.02.2029 → … → 29.02.2032.
- Ohne gültigen Anker (NULL, außerhalb 1–31) gilt der Tag der aktuellen
  Fälligkeit. (Die frühere „Monatsende bleibt Monatsende"-Regel ist durch den
  Anker ersetzt: sie zog 30. → 31. und brachte den 29. Februar nie zurück.)
- Die Datumsrechnung ist Ganzzahl-Arithmetik (Hinnant) auf beiden Seiten, kein
  `Date.UTC` — das liest die Jahre 0–99 als 19xx. Die Falltabelle hat Fälle
  mit Jahr < 100.
- Lässt sich kein nächster Termin rechnen (kaputte Fälligkeit), wird die
  Aufgabe trotzdem erledigt, verliert ihre Wiederholung, und es entsteht keine
  Folgeaufgabe — in beiden Backends gleich, kein stilles „erledigt mit
  Wiederholung". `complete_todo` lehnt ein ungültiges `today` ab.
- Fehlt die Fälligkeit (sollte nicht vorkommen, siehe unten), zählt `today` als
  bisheriger Termin. Eine Wiederholung geht so nie still verloren.
- „Heute" ist das lokale Datum: in TypeScript `toDateKey(new Date())`, in Rust
  `date('now','localtime')` von SQLite — keine Zeit-Crate.

## Erledigen

Gilt für jeden Weg: Liste abhaken (`toggleTodoDone`), Brett in „Erledigt"
ziehen (`updateTodoStatusAndOrder`), `updateTodoStatus`, MCP `update_todo` mit
`status: "done"`.

Wechselt eine Aufgabe mit Wiederholung **von nicht-erledigt nach erledigt**:

1. alte Aufgabe: Status `done`, `recurrence = NULL`,
2. neue Aufgabe: Titel, Beschreibung, Typ, Kategorie, Wiederholung und
   Ankertag übernommen; Status `todo`, `board_order = 0`, `completed_at` NULL,
   `created_at` jetzt, Fälligkeit nach der Regel,
3. Tags kopiert.

Dass die alte Aufgabe ihre Wiederholung verliert, verhindert eine zweite
Folgeaufgabe beim Wieder-Öffnen und erneuten Erledigen. Nur der Übergang zählt:
eine schon erledigte Aufgabe erneut auf `done` zu setzen erzeugt nichts.

**Atomarität.** Im SQL-Pfad sind das mehrere Anweisungen; `tauri-plugin-sql`
kennt keine Transaktion über Aufrufe. Darum läuft im Desktop-Build *jedes*
Erledigen über den Tauri-Command `complete_todo(id, boardOrder, today)` in
`lib.rs` (`complete_todo_tx`), auch ohne Wiederholung — ein Pfad statt zwei. Er
nutzt `recurrence::spawn_follow_up`, das der MCP-Store in seiner eigenen
Transaktion ebenfalls aufruft. Rust-Tests decken ab: Folgeaufgabe samt Tags,
kein Doppel, Papierkorb, und ein Fehler beim Tag-Kopieren lässt alles
unverändert.

`completed_at` (Strang B) setzt `complete_todo_tx` in beiden UPDATEs nach
`completed_at.sql`, der localStorage-Store in `writeStatus` nach
`nextCompletedAt`.

## Store-Vertrag

`updateTodoStatus`, `updateTodoStatusAndOrder` und `toggleTodoDone` geben
`StatusResult = Todo & { followUp?: Todo }` zurück. Hat das Erledigen eine
Folgeaufgabe erzeugt, trägt das Ergebnis sie unter `followUp`; sonst fehlt das
Feld. Additiv statt eines neuen Rückgabeobjekts, damit bestehende Aufrufer und
Tests unverändert bleiben. Die Oberfläche streift `followUp` ab, bevor die
Aufgabe in den State geht, und hängt die Folgeaufgabe vorne an die Liste.

`TodoFieldsPatch.recurrence?: Recurrence | null` — fehlend unverändert, `null`
leert. Die Stores prüfen nicht, ob eine Fälligkeit da ist; das tut die
Oberfläche (und die MCP-Grenze).

`addTodo` bekommt keinen neuen Parameter: das Hinzufügen-Formular kennt keine
Wiederholung, sie wird im Detailfenster gesetzt.

## Oberfläche

- Detailfenster: Auswahl „Wiederholung" (`RecurrenceSelect`, Muster
  `TypeSelect`, Klasse `.type-select`) mit „Einmalig", „Täglich", „Werktags",
  „Wöchentlich", „Monatlich", „Jährlich". Eine Wiederholung ohne Fälligkeit
  setzt die Fälligkeit auf heute; das Leeren der Fälligkeit setzt die
  Wiederholung auf „Einmalig".
- Liste und Brettkarte: `RepeatIcon` (neu in `src/ui/icons.tsx`, Strichstil wie
  die übrigen) mit Tooltip „Wiederholt sich wöchentlich".
- **Undo:** Erledigen hat kein Undo — es gibt nur das Undo des Löschens. Wer
  eine erledigte Aufgabe wieder öffnet (Haken entfernen, zurück ziehen), öffnet
  nur sie; die Folgeaufgabe bleibt stehen, und die wieder geöffnete Aufgabe ist
  einmalig. Wer das nicht will, löscht die Folgeaufgabe. Bewusst so: ein
  automatisches Entfernen müsste raten, ob die Folgeaufgabe inzwischen
  bearbeitet wurde.

## MCP

Kein neues Tool.

- `list_todos` liefert `recurrence` (Wert oder `null`).
- `add_todo` nimmt `recurrence`; ohne `due_date` ist das ein Tool-Fehler.
- `update_todo` nimmt `recurrence` und `clear_recurrence: true`, Regel wie
  `clear_due_date` (beides zugleich: Tool-Fehler). Ein unbekannter Wert ist ein
  Tool-Fehler und nennt die fünf erlaubten. Eine Aufgabe, die nach dem Aufruf
  eine Wiederholung, aber keine Fälligkeit hätte, ist ein Tool-Fehler — das
  trifft sowohl `recurrence` ohne vorhandene Fälligkeit als auch
  `clear_due_date` an einer wiederkehrenden Aufgabe ohne `clear_recurrence`.
- `update_todo` liefert zusätzlich `follow_up`: die erzeugte Folgeaufgabe oder
  `null`.

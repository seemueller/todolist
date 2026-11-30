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

## Die Regel: nächste Fälligkeit

`nextDueDate(due, recurrence, today)` in `src/types.ts`, gespiegelt als
`recurrence::next_due_date` in `src-tauri/src/recurrence.rs`. Beide testen gegen
`src-tauri/src/recurrence_cases.json`.

- Vom bisherigen Fälligkeitstag aus wird **mindestens einmal** um ein Intervall
  weitergeschaltet, dann so lange weiter, bis der Termin `>= today` ist.
  Verpasste Termine werden nicht nachgeholt; wer früh erledigt, bekommt den
  übernächsten Termin nicht geschenkt, sondern den nächsten.
- `weekdays`: der nächste Tag Mo–Fr nach dem bisherigen.
- `monthly` / `yearly`: gleicher Tag im Zielmonat; gibt es den nicht (31. im
  April, 29. Februar), der letzte Tag des Monats. **Bei `monthly` gilt
  zusätzlich: war der bisherige Termin der letzte Tag seines Monats, ist der
  nächste wieder der letzte Tag** — sonst wanderte „Monatsende" nach dem
  Februar dauerhaft auf den 28. Folge: eine am 30. angelegte Monatsaufgabe
  landet nach Februar auf dem Monatsende (30.01. → 28.02. → 31.03. → 30.04.).
  Bewusst hingenommen; der häufige Fall ist „Monatsende". `yearly` klemmt nur
  (29.02.2028 → 28.02.2029 → 28.02.2030), sonst würde aus einem 28. Februar in
  jedem Schaltjahr ein 29.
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
2. neue Aufgabe: Titel, Beschreibung, Typ, Kategorie, Wiederholung übernommen;
   Status `todo`, `board_order = 0`, `created_at` jetzt, Fälligkeit nach der
   Regel,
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

Hinweis für den Merge mit `completed_at` (Strang B): das Setzen von
`status = 'done'` steht im SQL-Pfad jetzt in `complete_todo_tx` (Rust) und im
localStorage-Store in `markDone`. Dort gehört `completed_at` mit hinein.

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

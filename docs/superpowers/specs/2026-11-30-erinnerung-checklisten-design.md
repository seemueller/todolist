# Fälligkeits-Erinnerung und Checklisten in der Beschreibung

Datum: 2026-11-30

Zwei unabhängige Teile, keine Migration, MCP unverändert.

## Teil 1 — Erinnerung an fällige Aufgaben (Desktop)

### Ziel

Läuft die Desktop-App, meldet sie einmal am Tag per Systembenachrichtigung, was
heute fällig oder überfällig ist, etwa „3 Aufgaben heute fällig, 1 überfällig",
im Text bis zu drei Titel.

### Entscheidungen

- **Plugin:** `tauri-plugin-notification` / `@tauri-apps/plugin-notification`,
  beide auf **2.4** gepinnt (`~2.4` bzw. `~2.4.0`). Neuere Fassungen (ab 2.5)
  verlangen `tauri ^2.12`; der Lockfile hätte dafür Tauri selbst von 2.11 auf
  2.13 gehoben und rund 40 Crates mitgezogen (gtk/cairo 0.18 → 0.22). Das gehört
  nicht in einen Feature-Branch. Capability `notification:default`.
- **Wann:** Beim Start sofort, unabhängig von der Uhrzeit; danach prüft die
  laufende App jede Minute und meldet einen neuen Tag erst ab 09:00 — wer die
  App über Nacht offen lässt, wird nicht um 00:01 geweckt.
- **Höchstens einmal pro Kalendertag:** Merker `todolist.dueReminderLastDay`
  (`YYYY-MM-DD`) in `localStorage`. Er wird bei jeder durchgeführten Prüfung
  gesetzt, **auch wenn nichts fällig ist** oder die Erlaubnis fehlt. Sonst würde
  eine im Laufe des Tages angelegte, heute fällige Aufgabe sofort eine
  Benachrichtigung auslösen, und eine verweigerte Erlaubnis würde jede Minute
  erneut erfragt. Gesetzt wird der Merker vor dem Senden, damit kein zweiter
  Takt dazwischenkommt.
- **Erst nach dem Laden:** Der Hook bekommt `null`, solange die Liste lädt.
  „Noch nichts geladen" darf nicht als „nichts fällig" zählen und den Tag
  verbrauchen.
- **Schalter** „Erinnerung an fällige Aufgaben" (Standard an) unter
  `todolist.dueReminder` in `localStorage` — Oberflächenvorliebe, nicht
  `app_settings`, gleiche Begründung wie beim Statusfilter. Nur der Wert `off`
  schaltet ab. Der Hook liest Schalter und Merker bei **jeder** Prüfung frisch;
  der Zustand muss also nicht vom Popup bis zum Hook durchgereicht werden, und
  ein Umschalten wirkt beim nächsten Takt.
- **Erlaubnis:** `isPermissionGranted`, sonst einmal `requestPermission`;
  abgelehnt heißt still nichts tun. Die Schicht `src/notify.ts` wirft nie und tut
  im Browser (Vite, Playwright, Vitest) nichts; das Plugin wird erst beim ersten
  Aufruf in Tauri dynamisch geladen.
- **Fälligkeitsbegriffe** kommen aus `types.ts`: `todayStr`, `isDueToday`,
  `isOverdue`, `isDueUpcoming` lagen bisher privat in `App.tsx` und sind nach
  `types.ts` umgezogen, mit `today` als Parameter (Vorgabe: lokaler Tag). Liste,
  Brett und Erinnerung fragen damit dieselbe Regel.
- **Text:** Überschrift zählt, Einzahl/Mehrzahl korrekt („1 Aufgabe überfällig").
  Im Text Überfälliges zuerst (ältestes Datum vorn), dann heute Fälliges nach
  Titel, höchstens drei Titel, der Rest als „und N weitere". Erledigte zählen
  nicht.
- **Ort des Schalters:** Das bisherige Popup „MCP-Server" heißt jetzt
  „Einstellungen" (auch der Knopf in der Fußzeile); der Erinnerungsabschnitt
  steht über dem MCP-Abschnitt. Der Schalter ist der Erledigt-Knopf der Liste
  (`IconButton variant="checkbox"`) mit `role="switch"`.

### Aufbau

| Datei | Inhalt |
|---|---|
| `src/dueReminder.ts` | rein: `selectDueTodos`, `buildReminder`, `isReminderDue` |
| `src/useDueReminder.ts` | Takt (Start + `setInterval` 60 s), Merker, Schalter |
| `src/notify.ts` | dünne Schicht um das Plugin, `isTauri()` |
| `src/ReminderSettings.tsx` | Schalter im Einstellungs-Popup |
| `src/listPrefs.ts` | die beiden `localStorage`-Schlüssel |

## Teil 2 — Checklisten in der Beschreibung

### Ziel

`- [ ] text` / `- [x] text` in der Beschreibung werden echte, anklickbare
Checkboxen. Liste und Brett zeigen den Fortschritt „2/5".

### Entscheidungen

- **Eine Quelle für „was ist ein Checklistenpunkt":** Der Parser kannte
  Aufgabenpunkte schon. Er merkt sich jetzt zusätzlich je Punkt die **Zeile in
  der Quelle** (`ListItem.line`, auch durch Zitate hindurch). `checklistItems`,
  `checklistProgress` und `toggleChecklistItem` bauen alle auf `parseMarkdown`
  auf, statt die Regeln mit eigenen Regexen nachzubauen. Was der Parser nicht als
  Punkt erkennt — etwa `- [ ]` in einem Codeblock —, zählt damit automatisch
  nirgends, und die n-te angezeigte Checkbox ist garantiert die n-te
  umgeschriebene.
- **Erkannt** wird wie bisher: Aufzählungszeichen `-`, `*`, `+` und nummerierte
  Punkte, Haken `[ ]`, `[x]`, `[X]`. Umgeschrieben wird `[ ]` zu `[x]` und
  `[x]`/`[X]` zu `[ ]`; nur das eine Zeichen ändert sich, Zeilenenden (`\r\n`)
  und alles andere bleiben unangetastet. Ein Index außerhalb gibt die Quelle
  unverändert zurück.
- **Renderer:** Mit `onToggleTask` wird der Haken ein `<button role="checkbox"
  aria-checked>` (Name: Text des Punktes), ohne ihn bleibt es das bisherige
  `role="img"`. Weiterhin Elemente, kein HTML.
- **Detailfenster:** Ein Klick im Lesemodus schreibt sofort über `onSave`
  (`updateTodoFields`) — ohne das Fenster zu schließen und ohne in den
  Bearbeitungsmodus zu wechseln. Der eingefrorene Ausgangsstand des Fensters
  zieht die gespeicherte Beschreibung nach, sonst sähe „Sichern" sie später als
  Änderung. **Ausnahme:** Hat der Nutzer die Beschreibung im Fenster schon
  bearbeitet und noch nicht gesichert, ändert der Klick nur den Entwurf — ein
  sofortiges Speichern nähme den ungesicherten Text ungefragt mit. Scheitert das
  Speichern, springt der Haken zurück und der Fehler steht im Fenster.
- **Fortschritt:** `checklistProgress(source)` liefert `{ done, total }` oder
  `null` ohne Checkboxen; ein schneller Vortest auf `[` spart das Parsen bei
  gewöhnlichen Beschreibungen. Badge `ChecklistBadge` (`src/ui/`, Varianten
  `list`/`kanban` wie `DueDateBadge`), Fläche `--surface-muted`, bei
  vollständig erledigter Liste `--success`; `aria-label` „2 von 5 Punkten
  erledigt".
- **Brett-Vorschau:** Die zweizeilige Vorschau zeigt bisher den Rohtext mit
  Umbrüchen als Leerzeichen; `- [ ] a - [x] b` sah kaputt aus. Neue reine
  Funktion `descriptionPreview` entfernt pro Zeile Listen-, Haken-, Zitat- und
  Überschriftmarker und die Zaunzeilen von Codeblöcken, bevor die Zeilen
  zusammengefügt werden.

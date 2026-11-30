# Suche über Titel, Beschreibung und Tags; Tastenkürzel

Stand: 30.11.2026. Reines Frontend, keine Migration, kein MCP.

## 1. Suche

**Regel:** `matchesSearch(todo, query)` in `src/types.ts`. Eine Aufgabe trifft,
wenn **jedes** durch Leerraum getrennte Wort der Anfrage in Titel, Beschreibung
oder einem Tag vorkommt (Teilstring, Groß-/Kleinschreibung egal). Leere oder nur
aus Leerraum bestehende Anfrage trifft alles.

- *Wörter einzeln statt Gesamtstring:* „login bug" findet die Aufgabe mit Titel
  „Login hakt" und Tag `bug`. Mit dem Gesamtstring müsste die Wortfolge
  zufällig genau so in einem Feld stehen. Wer genau eine Phrase sucht, verliert
  dadurch nichts: die Aufgabe mit der Phrase trifft auch so.
- *Teilstring auch in Tags:* `front` findet `frontend`. Tags sind normalisiert
  (klein), die Anfrage wird mit `toLocaleLowerCase()` verglichen — keine eigene
  Tag-Syntax wie `#tag`, das wäre ein zweiter Filter neben dem Tag-Filter.
- *Reine Funktion in `types.ts`:* die Regel ist speicherunabhängig und wird von
  Liste und Brett benutzt.

**Brett:** hatte bisher keine Suche. Es bekommt dasselbe Suchfeld in seiner
Filterleiste, und beide Ansichten teilen sich den Suchtext — genau wie sie sich
schon den aktiven Tag-Filter teilen. Wer in der Liste sucht und aufs Brett
wechselt, sieht dort dieselbe Auswahl und kann sie im Feld sehen und leeren.

**Platzhalter:** „Suche in Titel, Beschreibung, Tags …". Das Wort „Suche" bleibt
vorne, weil die E2E-Suite das Feld über `getByPlaceholder(/Suche/i)` findet;
zusätzlich trägt das Feld `aria-label="Suche"`.

## 2. Tastenkürzel

| Taste | Wirkung |
|---|---|
| `N` | Fokus ins Feld „Was steht an?". In der Zeit-Ansicht erst zur Liste wechseln. |
| `/`, `Strg+F` | Fokus ins Suchfeld. In der Zeit-Ansicht erst zur Liste wechseln. |
| `1` / `2` / `3` | Ansicht Liste / Brett / Zeit |
| `?` | Modal „Tastenkürzel" |
| `Esc` | Verlässt Such- bzw. Eingabefeld (Fokus weg); schließt Modale wie bisher |
| `Strg+Shift+L` | Debug-Log, wie bisher nur im Entwicklungsmodus |

**Wann nicht:** solange der Fokus in `input`, `textarea`, `select` oder einem
`contenteditable` steht, solange ein Modal offen ist (erkannt über
`.modal-overlay` im DOM — so zählen auch Modale, die `TimeTrackingView` selbst
öffnet, ohne dass `App` von ihnen weiß), bei `Alt`/`Strg`/`Meta` (außer den
beiden `Strg`-Kürzeln) und während einer IME-Komposition.

- *Zeit-Ansicht bei `N` und `/`:* zur Liste wechseln statt nichts tun. Wer `N`
  drückt, will eine Aufgabe anlegen; ein stilles Nichts sieht aus wie ein
  kaputtes Kürzel. Fokussiert wird nach dem Render über einen kurzen
  „ausstehender Fokus"-State, weil das Feld vor dem Wechsel nicht existiert.
- *`Esc` nur für die beiden Felder:* ein generisches „Esc verlässt jedes Feld"
  würde mit `InlineEditInput` kollidieren, das bei `Esc` abbricht und bei
  `blur` speichert. Deshalb bekommt der Hook die beiden Felder als Refs.
- *`Strg+F` auch im Eingabefeld?* Nein, die Regel „im Feld nichts" gilt
  einheitlich; nur `Esc` und `Strg+Shift+L` (wie bisher) sind ausgenommen.
- *`Strg+Shift+L` im Modal:* bleibt global wie bisher, damit das Log auch
  sichtbar wird, während ein Fenster hängt.
- *`preventDefault`* bei jedem behandelten Kürzel, sonst landet das `/` nach dem
  Fokussieren im Suchfeld und `Strg+F` öffnet die Seitensuche des Webviews.
- *Taste über `e.key`:* `?` und `/` liegen auf deutscher Tastatur auf
  `Shift+ß` bzw. `Shift+7`; `e.key` liefert das Zeichen unabhängig vom Layout.
  Shift ist daher bei den Zeichentasten erlaubt, `N` und `n` sind gleich.

**Aufbau:** `src/useShortcuts.ts` enthält die reine Entscheidung
`resolveShortcut(event, ctx)` (testbar ohne DOM-Aufbau), den Hook
`useShortcuts(handlers, refs)` und die Liste `SHORTCUTS`, aus der das Modal und
die Tooltips der Ansicht-Knöpfe („Liste (1)") gespeist werden — eine Quelle,
damit Übersicht und Verhalten nicht auseinanderlaufen. Der alte DEV-Effekt in
`App.tsx` für `Strg+Shift+L` geht im Hook auf.

**Übersicht:** `Modal` mit Variante `changelog`, Inhalt eine Tabelle mit
`<kbd>`. Zusätzlich ein Knopf „Tastenkürzel" im Footer neben „Changelog", weil
ein Kürzel, das nur über ein Kürzel zu finden ist, niemand findet.

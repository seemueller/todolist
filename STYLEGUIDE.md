# Styleguide — TodoList

Verbindlich für alle, die an dieser App weiterbauen, Mensch wie Agent. Wer hier
etwas ergänzt, hält sich an die Regeln in Abschnitt 3 und den Baustein-Katalog in
Abschnitt 4.

---

## 1. Die Gestaltungssprache

Helles Neo-Pop. Die Fläche ist ein warmer Sandton, die Schrift steht als
tiefschwarze Tinte darauf. Jedes Bedienelement trägt einen harten Rahmen von
2,5 px und wirft einen versetzten, ungeweichzeichneten Schatten in derselben
Tinte — Tiefe entsteht durch Versatz, nie durch Weichzeichnung. Überschriften
setzt **Archivo Black** in Versalien, Fließtext **Archivo**. Farbe kommt als
kräftige, flache Fläche (Orange, Gelb, Blau, Grün), niemals als Verlauf.

---

## 2. Token

Alle Token stehen im `:root`-Block von `src/App.css`. Farben und Maße werden
ausschließlich über diese Variablen angesprochen.

### Flächen

| Token | Wert | Wofür |
|---|---|---|
| `--canvas` | `#fbeed2` | Grundfläche der App, Hintergrund von `body` und Modal-Panels. |
| `--canvas-sunken` | `#f6e8c6` | Eine Stufe tiefer liegende Fläche, z. B. der Korpus einer Kanban-Spalte. |
| `--surface` | `#ffffff` | Erhöhte Elemente, die auf der Fläche liegen: Karten, Zeilen, Eingabefelder. |
| `--surface-muted` | `#f2e6c8` | Erledigte Karten und Zeilen — dieselbe Form, weniger Anspruch. |

### Tinte

| Token | Wert | Wofür |
|---|---|---|
| `--ink` | `#14100c` | Rahmen, Schatten, Text, alles Tragende. Das echte Schwarz der App. |
| `--ink-soft` | `#6b6152` | Sekundärtext und ruhende Icon-Farbe in Aktionsknöpfen. |
| `--ink-faint` | `#8a806f` | Platzhaltertext und durchgestrichene Titel erledigter Aufgaben. |
| `--ink-ghost` | `#a89e8c` | Rahmen erledigter Elemente und Text, der fast verschwindet. |
| `--ink-line` | `#c9bfa8` | Hellste Linie, etwa die Rasterlinie der Zeiterfassung. |

### Akzente

| Token | Wert | Wofür |
|---|---|---|
| `--accent` | `#e5401a` | Primärakzent: Absende-Knopf, Überfälligkeit, Löschen, Aufzählungspunkte. |
| `--accent-ink` | `#b32e10` | Dunklere Stufe des Akzents, nur für `a:hover`. |
| `--highlight` | `#ffd43b` | Hervorhebung und Hover-Fläche: aktiver Reiter, Fälligkeit heute, aktive Filterleiste. |
| `--info` | `#7cc3f7` | Neutrale Kennzeichnung, z. B. der Kopf der Spalte „Zu tun". |
| `--success` | `#6fcf7f` | Erledigt: Kopf der Spalte „Erledigt" und das Signal beim Abhaken. |

### Aufgabentyp

| Token | Wert | Wofür |
|---|---|---|
| `--type-bug` | `var(--accent)` | Bug — Fläche des Typ-Badges. |
| `--type-task` | `var(--info)` | Task, die Vorgabe. |
| `--type-story` | `var(--success)` | Story. |

Diese drei Token färben nicht nur das Badge: dieselbe Farbe trägt die farbige
Kante links an der Listenzeile und oben auf der Kanban-Karte.

### Rahmen, Radien, Schatten

| Token | Wert | Wofür |
|---|---|---|
| `--border` | `2.5px solid var(--ink)` | Standardrahmen für alles Bedienbare. |
| `--border-thin` | `2px solid var(--ink)` | Rahmen für kleine Elemente: Badges, 24–30 px große Knöpfe. |
| `--border-muted` | `2.5px solid var(--ink-ghost)` | Rahmen für Leerzustände und Erledigtes. |
| `--edge` | `12px` | Breite der farbigen Typkante an der Listenzeile. |
| `--radius-sm` | `4px` | Badges, kleine Knöpfe, Eingabefelder in Zeilen. |
| `--radius-md` | `6px` | Karten, Zeilen, Formulare, Spalten. |
| `--radius-lg` | `8px` | Modal-Panels. |
| `--radius-pill` | `999px` | Filter-Chips und Segmentleisten. |
| `--shadow-sm` | `3px 3px 0 var(--ink)` | Kanban-Karten, Einträge im Kategorien-Dialog. |
| `--shadow-md` | `4px 4px 0 var(--ink)` | Listenzeilen, Ansicht-Umschalter, Zeitraster, Zeitblöcke, Changelog-Einträge. |
| `--shadow-lg` | `5px 5px 0 var(--ink)` | Das Hinzufügen-Formular als wichtigstes Element der Seite. |
| `--shadow-xl` | `8px 8px 0 var(--ink)` | Modal-Panels. |
| `--shadow-focus` | `5px 5px 0 var(--accent)` | Fokus: der Schatten wechselt auf den Akzent, statt einen Ring zu zeichnen. |
| `--shadow-focus-sm` | `3px 3px 0 var(--accent)` | Fokus an kleinen Feldern, etwa den Auswahlfeldern. |

### Bewegung

| Token | Wert | Wofür |
|---|---|---|
| `--transition-fast` | `120ms ease` | Hover, aktiv, Farbwechsel. |
| `--transition-normal` | `200ms ease` | Alles, was Größe oder Position ändert. |

---

## 3. Regeln

**Keine Emoji in der Oberfläche.** Symbole sind strichbasiertes Inline-SVG aus
`src/ui/icons.tsx`, färben sich über `currentColor` und tragen `aria-hidden`.
Emoji rendern auf jedem Betriebssystem anders, lassen sich nicht einfärben und
brechen die gezeichnete Bildsprache.

**Keine Verläufe, keine weichen Schatten.** Tiefe entsteht durch Versatz
(`--shadow-*`), nicht durch Unschärfe. Ein `blur` im Schatten oder ein
`linear-gradient` als Fläche gehört nicht in diese App.

**Farben nur als Token.** Kein Hex-Literal im CSS außerhalb des `:root`-Blocks
und keines im TSX. Ausnahme sind Werte aus den Daten, etwa `category_color` —
die kommen als Inline-Style aus der Datenbank. Fehlt eine Farbe, wird ein neues
Token angelegt, statt einen Wert einzustreuen.

**Die farbige Kante zeigt den Aufgabentyp.** In der Liste die 12 px breite linke
Kante, auf der Kanban-Karte die Kante oben, beide in `--type-bug`/`--type-task`/
`--type-story`. Benannt wird der Typ zusätzlich vom `TypeBadge` — Farbe allein
trägt keine Information, die nur farbig vorliegt. Ein dritter Träger derselben
Information, etwa ein zusätzlicher Punkt, kommt nicht dazu.

**Abstände über `flex`/`grid` und `gap`.** Keine Ketten aus `margin` zwischen
Geschwistern und kein Abstand über Leerraum im Quelltext. `gap` überlebt
Umsortieren, Löschen und Umbruch.

**Klickflächen mindestens 30 × 30 px**, in der Kanban-Karte mindestens 24 × 24 px
mit umgebendem Abstand. Kleinere Ziele trifft man mit der Maus nicht zuverlässig.

**Fließtext nie unter 12 px.** Badges und Versalien-Labels dürfen auf 10,5 px
herunter, laufender Text nicht.

**Jedes Bedienelement braucht einen zugänglichen Namen.** Icon-Knöpfe tragen
`aria-label`, das Icon selbst `aria-hidden`. Die Testsuite hängt an genau diesen
Beschriftungen. Ein Icon ohne Klickfunktion, das trotzdem eine Information
trägt — etwa die Notiz-Markierung, die anzeigt, dass eine Aufgabe eine
Beschreibung hat —, bekommt `role="img"` und `aria-label` statt `aria-hidden`,
damit Screenreader sie vorlesen.

---

## 4. Baustein-Katalog

Alle Bausteine liegen unter `src/ui/` und werden über den Sammelexport geladen:

```tsx
import { IconButton, Modal, PencilIcon } from "./ui";
```

Das Styling bleibt in `src/App.css`. Die Bausteine erfinden **keine**
Klassennamen, sie wählen nur zwischen bereits vorhandenen. Jeder Baustein nimmt
`className` zum Erweitern und reicht die übrigen DOM-Props durch, damit
`aria-label`, `title`, `disabled` und Handler weiter funktionieren.

### `IconButton`

Knopf, der im Kern aus einem Icon besteht: bearbeiten, löschen, schließen,
abhaken, Status umschalten.

| Prop | Typ | Bedeutung |
|---|---|---|
| `variant` | `"action" \| "kanban" \| "icon" \| "close" \| "checkbox"` | Wählt die vorhandene CSS-Klasse. |
| `danger` | `boolean` | Hängt `danger` an — roter Ton für zerstörende Aktionen. |
| `children` | `ReactNode` | Icon, optional mit Textlabel daneben. |

```tsx
<IconButton variant="action" danger onClick={() => handleDelete(todo.id)} aria-label="Löschen">
  <TrashIcon />
</IconButton>
```

### `FilterChip`

Filterknopf mit `active`-Zustand. `variant="chip"` ist die freistehende Pille,
`variant="segment"` der Knopf innerhalb der gruppierten Statusleiste.

| Prop | Typ | Bedeutung |
|---|---|---|
| `active` | `boolean` | Hängt `active` an. |
| `variant` | `"chip" \| "segment"` | Freistehend oder in einer Gruppe. |

```tsx
<FilterChip active={dueDateFilter === key} onClick={() => setDueDateFilter(key)}>
  {filterLabels[key]}
</FilterChip>
```

### `CategorySelect`

Auswahlfeld für Kategorien. Kapselt die Optionsliste und die Umrechnung zwischen
leerem Optionswert und `null`.

In der Listenzeile (`todo-select`) ist die Auswahl zugleich das Kategorie-Badge:
mit Kategorie trägt sie deren Farbe (`has-category`, Inline-Variablen `--cat-bg`/
`--cat-ink`, `on-dark` für den hellen Pfeil), ohne Kategorie tritt sie gestrichelt
zurück. Ein `CategoryBadge` daneben kommt nicht dazu.

Alle Auswahlfelder tragen den eigenen Pfeil (`--select-chevron*`) statt des
nativen und setzen Flächen nur über `background-color` — die Kurzform
`background` löscht den Pfeil. Ein gesetzter Filter bekommt `is-active` und
sieht aus wie ein aktiver `FilterChip`.

| Prop | Typ | Bedeutung |
|---|---|---|
| `categories` | `Category[]` | Auswahlliste. |
| `value` | `number \| null` | Gewählte Id. |
| `onValueChange` | `(id: number \| null) => void` | Neue Id oder `null`. |
| `placeholderLabel` | `string` | Erste Option, z. B. `"Keine Kategorie"`. |

### `TypeSelect`

Auswahlfeld für den Aufgabentyp: die drei festen Optionen Bug / Task / Story,
deren Bestand und Reihenfolge aus `TODO_TYPES` kommen und nicht im Baustein
ausgeschrieben stehen. Ohne Varianten — der Typ wird nur im Hinzufüge-Formular
und im Detailfenster gewählt, beide tragen `.type-select`. In der Listenzeile
steht er als `TypeBadge`, nicht als Auswahlfeld.

| Prop | Typ | Bedeutung |
|---|---|---|
| `value` | `TodoType` | Gewählter Typ. |
| `onValueChange` | `(t: TodoType) => void` | Neuer Typ. |

### `RecurrenceSelect`

Auswahlfeld für die Wiederholung im Detailfenster: „Einmalig" plus die fünf
festen Werte aus `RECURRENCES`. Dieselbe Pille wie `TypeSelect` (`.type-select`),
dazu `.recurrence-select` als eigener Griff.

| Prop | Typ | Bedeutung |
|---|---|---|
| `value` | `Recurrence \| null` | Gewählte Wiederholung, `null` heißt einmalig. |
| `onValueChange` | `(r: Recurrence \| null) => void` | Neue Wiederholung. |

### `RecurrenceMark`

Das Wiederholungs-Symbol (`RepeatIcon`) in Listenzeile und Brettkarte, gleich
hinter der Fälligkeit. Kein Knopf, trägt aber Information: `role="img"`,
`aria-label` und `title` lauten „Wiederholt sich wöchentlich" usw.

### `TypeFilterBar`

Segmentleiste **Alle · Bug · Task · Story** zum Filtern nach Aufgabentyp, gebaut
aus `FilterChip variant="segment"` in der Gruppe `.type-filter`. Steht über der
Liste (gemerkt in `localStorage`) und über dem Brett (nur für die Sitzung, getrennt
von der Liste). Die Knöpfe tragen „Typ …“ im `aria-label`, weil „Alle“ sonst
mehrfach auf der Seite steht.

| Prop | Typ | Bedeutung |
|---|---|---|
| `value` | `"all" \| TodoType` | Gewählter Filter. |
| `onValueChange` | `(v: "all" \| TodoType) => void` | Neuer Filter. |

### `DueDateBadge`

Fälligkeits-Abzeichen. Der bereits formatierte Text kommt als `children` herein.

| Prop | Typ | Bedeutung |
|---|---|---|
| `variant` | `"list" \| "kanban"` | Größe je nach Umgebung. |
| `overdue` | `boolean` | Termin verstrichen, Aufgabe offen. |
| `today` | `boolean` | Termin ist heute, Aufgabe offen. |

### `ChecklistBadge`

Fortschritt der Checkliste in der Beschreibung, etwa „2/5", in Listenzeile und
Brett-Karte. Rechnet selbst über `checklistProgress` aus `src/markdown.ts` und
rendert nichts, wenn die Beschreibung keine Checkboxen hat. Fläche
`--surface-muted`, vollständig erledigt `--success`; `role="img"` mit
`aria-label` „2 von 5 Punkten erledigt".

| Prop | Typ | Bedeutung |
|---|---|---|
| `description` | `string` | Die Beschreibung als Markdown-Quelltext. |
| `variant` | `"list" \| "kanban"` | Größe je nach Umgebung. |

### `CategoryBadge`

Kategoriename auf eingefärbtem Grund, inklusive Ersatzfarbe.

| Prop | Typ | Bedeutung |
|---|---|---|
| `variant` | `"list" \| "kanban"` | Größe je nach Umgebung. |
| `color` | `string \| null` | Farbe der Kategorie; `null` nutzt `CATEGORY_BADGE_FALLBACK`. |

### `TypeBadge`

Der Aufgabentyp als farbige Fläche. Die Farbe kommt aus einer der drei Klassen
`type-badge--bug` / `--task` / `--story`, nicht aus einem Inline-Style: anders
als bei der Kategorie stehen die drei Werte fest.

| Prop | Typ | Bedeutung |
|---|---|---|
| `variant` | `"list" \| "kanban"` | Größe je nach Umgebung. |
| `type` | `TodoType` | Bug, Task oder Story; bestimmt Text und Farbklasse. |

### `TagChip`

In der Listenzeile stehen höchstens drei Tags (`LIST_VISIBLE_TAGS`), der Rest als
`tag-chip--more` („+N", Name im `title` und `aria-label`). Die Tag-Liste nimmt
dort höchstens 40 % der Zeile.

Ein Tag als Pille. Keine Farbe aus den Daten: Tags haben keine, die Fläche ist
fest `--surface-muted`. Mit `onRemove` trägt der Chip einen Entfernen-Knopf —
nur dort, wo Tags bearbeitet werden.

| Prop | Typ | Bedeutung |
|---|---|---|
| `tag` | `string` | Der Tag, schon normalisiert. |
| `variant` | `"list" \| "kanban"` | Größe für Zeile/Fenster oder Karte. |
| `onRemove` | `() => void` | Optional; zeigt den Knopf „Tag … entfernen". |

### `TagFilterSelect`

Auswahl des Tag-Filters samt „Bearbeiten" und „Neu". Steht über der Liste und
über dem Brett und zeigt in beiden denselben aktiven Filter.

| Prop | Typ | Bedeutung |
|---|---|---|
| `filters` | `TagFilter[]` | Die gespeicherten Filter. |
| `activeId` | `string \| null` | Gewählter Filter, `null` für keinen. |
| `onActiveChange` | `(id: string \| null) => void` | Neue Auswahl. |
| `onEdit` / `onCreate` | `() => void` | Editor öffnen; Bearbeiten ist ohne Auswahl gesperrt. |

### `Modal`

Overlay, Panel und Kopfzeile mit Titel und Schließen-Knopf. Bringt
Klick-außerhalb-schließt und den Escape-Listener mit. **Nur mounten, wenn das
Modal offen sein soll** — der Listener hängt an der Lebensdauer der Komponente.
`onClose` mit `useCallback` stabilisieren.

| Prop | Typ | Bedeutung |
|---|---|---|
| `variant` | `"changelog" \| "category" \| "todo" \| "trash" \| "stats" \| "tagFilter"` | Wählt die Panelbreite (520 / 460 / **896** / 460 / 560 / 560 px). |
| `title` | `string` | Text der `<h2>` in der Kopfzeile. |
| `onClose` | `() => void` | Overlay-Klick, Schließen-Knopf, Escape. |
| `closeLabel` | `string` | `aria-label` des Schließen-Knopfs. |
| `resizable` | `boolean` | Hängt `.modal-resizable` an: Anfasser unten rechts, 360×320 px bis 96vw × 92vh. |
| `size` | `ModalSize \| null` | Startgröße als Inline-Maß; `null` nimmt die Breite aus dem CSS. |
| `onSizeChange` | `(size: ModalSize) => void` | Nach dem Ziehen, einmal je neuer Größe. |

Beim ziehbaren Panel kommt die Breite als `width`, nicht als `max-width` — ein
`max-width` deckelt auch die gezogene Breite. Gemeldet wird über einen
`ResizeObserver`, nicht über Pointer-Ereignisse: der Anfasser gehört der
Oberfläche des Browsers und schickt dem Element kein `pointerup`. Gespeichert
wird nur, was gezogen wurde — der Beobachter meldet nur, wenn `width`/`height`
inline gesetzt sind, und eine Höhenänderung aus dem Inhalt setzt dort nichts.
Die Größe liegt in `localStorage` über `src/listPrefs.ts`, wie der Statusfilter
der Liste, und wird beim Lesen auf den aktuellen Bildschirm begrenzt, ohne den
gespeicherten Wert zu überschreiben.

```tsx
{showChangelog && (
  <Modal variant="changelog" title="Changelog" onClose={closeChangelog} closeLabel="Schließen">
    …
  </Modal>
)}
```

### `ColorPicker`

Farbwahl aus einer festen Liste; ohne `colors` sind es die `CATEGORY_COLORS` aus
`src/types.ts`.

| Prop | Typ | Bedeutung |
|---|---|---|
| `value` | `string` | Gewählte Farbe. |
| `onSelect` | `(color: string) => void` | Auswahl. |
| `colors` | `readonly string[]` | Abweichende Liste. |
| `inline` | `boolean` | Kleine 20 px Felder für die Bearbeitungszeile. |
| `swatchLabel` | `(color: string) => string` | Liefert das `aria-label` je Feld — bitte immer setzen. |

### `TimeKindSelect`

Dreier-Segmentleiste für die Zeitart einer Kategorie: **Keine · Intern · Extern**.
Gebaut aus `FilterChip variant="segment"` in der Gruppe `.time-kind-select`, im
selben Muster wie der Status-Filter der Liste. Steht im Kategorien-Fenster
zweimal: im Anlege-Formular und in jeder Kategoriezeile.

| Prop | Typ | Bedeutung |
|---|---|---|
| `value` | `TimeKind` | Gewählte Zeitart. |
| `onValueChange` | `(kind: TimeKind) => void` | Auswahl. |
| `label` | `string` | Kategoriename für die Beschriftung; im Anlege-Formular „neue Kategorie". |

Die Gruppe trägt `aria-label="Zeitart <Label>"`, jeder Knopf
`aria-label="Zeitart <Label>: Keine"` und so fort — die E2E-Tests greifen
darüber.

```tsx
<TimeKindSelect value={cat.time_kind} onValueChange={(k) => change(cat, k)} label={cat.name} />
```

### `InlineEditInput`

Textfeld für Umbenennen an Ort und Stelle, mit dem überall gleichen
Tastaturvertrag: Enter und Verlassen übernehmen, Escape bricht ab.

| Prop | Typ | Bedeutung |
|---|---|---|
| `value` | `string` | Aktueller Text. |
| `onValueChange` | `(v: string) => void` | Tippen. |
| `onCommit` | `() => void` | Enter oder Blur. |
| `onCancel` | `() => void` | Escape. |

### `Markdown`

Setzt die Beschreibung einer Aufgabe als Text. Der Parser liegt in
`src/markdown.ts` (rein, ohne React) und liefert einen Baum aus Werten; der
Baustein macht daraus React-Elemente. **Kein `dangerouslySetInnerHTML`, kein
HTML-String, kein Sanitizer** — eine Beschreibung wird auch über MCP von einem
Modell geschrieben, und was der Parser nicht kennt, bleibt sichtbarer Text.

| Prop | Typ | Bedeutung |
|---|---|---|
| `text` | `string` | Der Quelltext. Leer heißt: nichts rendern; den Leerzustand zeigt der Aufrufer. |
| `className` | `string` | Ergänzt die Klasse `.markdown`. |
| `onToggleTask` | `(index: number) => void` | Optional. Macht die Haken einer Checkliste zu `<button role="checkbox">` (Name: Text des Punktes) und meldet den Index in Lesereihenfolge — passend zu `toggleChecklistItem`. Der Klick geht nicht an die Fläche dahinter. Ohne die Prop bleiben die Haken reine Anzeige (`role="img"`). |

Unterstützt sind Überschriften (drei Ebenen, gerendert als `h3`–`h5`, weil im
Fenster schon eine `h2` steht), Absätze mit Zeilenumbruch, Aufzählung,
nummerierte Liste, Checkliste, Codeblock und Code im Text, Zitat, Trennlinie,
fett/kursiv/durchgestrichen und Links. Bewusst nicht unterstützt: Tabellen,
Bilder, verschachtelte Listen, rohes HTML. Ein Link entsteht nur für `http`,
`https` und `mailto` — alles andere bleibt Text. Schachtelung ist gedeckelt
(Zitate und Betonungen/Links), damit ein pathologischer Text nicht mitten im
Rendern den Stack wirft; was der Deckel abschneidet, bleibt als Text stehen.

Die Regeln in `App.css` greifen unter `.markdown` auf Elementnamen zu; der
Baustein erfindet nur zwei Klassen, `.markdown-tasks` und `.markdown-check` für
die Checkliste, deren Haken den Aufzählungspunkt ersetzt. Der anklickbare Haken
bleibt sichtbar 16 px groß; seine Klickfläche wächst über `::before` auf 32 px.

```tsx
<Markdown text={description} />
```

### `icons.tsx`

`CheckIcon`, `CloseIcon`, `PencilIcon`, `TrashIcon`, `TagIcon`, `PlusIcon`,
`ChevronLeftIcon`, `LaneWaitingIcon`, `LaneTodoIcon`, `LaneProgressIcon`, `LaneDoneIcon`,
`ListViewIcon`, `BoardViewIcon`, `NoteIcon`, `ChartIcon`, `ReviewIcon`, `RepeatIcon`. Alle nehmen `size` und
die üblichen SVG-Props.
Ein neues Icon entsteht hier und nirgends sonst: strichbasiert, `currentColor`,
Raster 14/16/18 px, Strichstärke 1,6–2 px.

### Ansicht-Umschalter

Der Kopf trägt die Segmentleiste `.view-switch` mit den drei Ansichten Liste,
Brett und Zeit. Die Knöpfe sind `FilterChip variant="segment"`; die Beschriftung
lautet „Zur Ansicht <Name> wechseln" und wird von den Tests gegriffen.

### Brett

Über dem Brett steht die Chipleiste `.board-filter` (`role="group"`,
`aria-label="Kategorien filtern"`): *Alle*, dann eine Pille je Kategorie im
Rahmen ihrer Farbe, dann *Ohne Kategorie*. Die Knöpfe sind `FilterChip`, die
Kategoriefarbe kommt als Inline-Style aus den Daten, wie bei `CategoryBadge`.

Die Beschriftungen sind sprechend, weil der sichtbare Text es nicht ist:
`aria-label="Alle Kategorien"`, `"Kategorie <Name>"`, `"Ohne Kategorie"`. Die
Leiste erscheint nur bei `viewMode === "kanban"`; ihr Zustand ist vom
Kategorie-Filter der Liste getrennt, ein Ansichtswechsel verstellt also nicht
still die andere Sicht.

### Zeiterfassung

Die Zeit-Ansicht liegt komplett in `src/TimeTrackingView.tsx` und bringt eigene
Klassen mit (`.time-grid`, `.time-cell`, `.time-brush`, `.time-block`). Sie zeigt
eine ganze Arbeitswoche: 17 Stundenzeilen, 20 Spalten (fünf Tage mal vier
Viertelstunden). Ihre Regeln:

- Das Raster trägt **einen** Rahmen und `--shadow-md`. Die Zellen tragen nur
  `1px solid var(--ink-line)` als Rasterlinie und keinen eigenen Schatten —
  340 Zellen mit Offset-Schatten wären Rauschen.
- Die Tagesgrenze ist die einzige kräftige Linie im Raster: die erste Zelle eines
  Tages trägt `--border-thin`, damit die fünf Spalten auseinanderfallen.
- Der Kopf des heutigen Tages liegt auf `--highlight`, Wochenendspalten liegen auf
  `--surface-muted`.
- Die Spaltenzahl steckt in der Klasse `days-5` bzw. `days-7` am `.time-grid`;
  `repeat()` nimmt kein `calc()`, darum zwei feste Varianten. Wer eine dritte
  Spaltenzahl braucht, legt eine dritte Klasse an.
- **Jede Zelle einer Stundenzeile steht explizit in ihrem Rasterfeld**
  (`grid-row: 1`, `grid-column` aus Tag und Viertelstunde). Das ist keine
  Kosmetik: ein automatisch platziertes Rasterfeld weicht einem belegten Bereich
  aus, die darüberliegende Notiz-Beschriftung schöbe die Zellen unter sich sonst
  in eine zweite Rasterzeile, statt von ihnen überdeckt zu werden.
- Die Notiz eines Blocks steht als `.time-note-label` **im Block selbst**, über
  den Zellen derselben Stundenzeile. Sie liegt in der breitesten Stundenzeile
  des Blocks — bei Gleichstand in der mit der Blockmitte — und erscheint erst ab
  zwei Viertelstunden; darunter wäre sie nur Rauschen, der volle Text steht
  ohnehin in der Blockliste. Sie trägt `pointer-events: none`, damit das Malen
  darunter weiterläuft. Die Schriftfarbe kommt aus `readableInk`
  (`src/contrast.ts`): das Kontrastverhältnis nach WCAG entscheidet zwischen
  `--ink` und `--canvas`, statt einer Faustregel. Auf der ganzen Palette gewinnt
  die Tinte, auch auf `--accent` (4,58:1); erst eine eigene dunkle Farbe kippt
  auf die Grundfläche.
- Die Kategoriefarbe kommt als Inline-Style aus den Daten, wie `category_color`
  sonst auch.
- Jede Zeile der Blockliste trägt ein Auswahlfeld „Aufgabe für …"
  (`.category-select.time-todo-select`): die Pille der übrigen Auswahlfelder,
  aber in normaler Schreibung und auf 220 px begrenzt, weil Aufgabentitel lang
  sind. Es ist bewusst kein Baustein — es hat genau einen Aufrufort. Ohne Notiz
  steht der Aufgabentitel als Platzhalter im Notizfeld und als
  `.time-note-label` im Raster; geschrieben wird er nicht.
- Eine Zelle ist 30 px hoch und damit auf Klickflächengröße; ihr `aria-label` ist
  „08:15, Projekt Alpha" bzw. „08:15, frei".
- Fachlogik gehört nach `src/timeSlots.ts` (rein, ohne React), Persistenz nach
  `src/timeDb.ts`. Die View rechnet nichts selbst außer der Zug-Vorschau.
- Die Wochensumme in der Kopfzeile zeigt **Arbeitszeit** und nur sie; gegen das
  Soll zählt dieselbe Zahl. Zeit auf Kategorien der Zeitart `none` steht daneben
  im Band `.time-non-work` („+ 1:00 keine Arbeitszeit"), das nur erscheint, wenn
  es solche Zeit gibt. Das Summenband je Kategorie (`.time-sums`) bleibt flach
  und ungruppiert — die Farbe trägt die Zuordnung schon.
- Selten Gebrauchtes gehört ins Einstellungs-Popup (`Modal variant="category"`),
  nicht in die Kopfzeile: dort stehen nur Navigation, Wochensumme und Differenz.
- Die **Auswertung** liegt in `src/TimeStatsModal.tsx` und öffnet als
  `Modal variant="stats"` über den Knopf „Auswertung der Zeiterfassung" in der
  Kopfzeile. Sie zeigt je Zeitraum eine Zeile pro Kategorie (`.time-share`) als
  festes Raster aus Badge, Balken, Dauer und Prozent — so stehen die Zahlen aller
  Zeilen untereinander. Der Balken (`.time-share-bar`) ist eine Spur in
  `--surface-muted` mit einer Füllung in der Kategoriefarbe; er trägt
  `aria-hidden`, weil Dauer und Prozent daneben dasselbe schon als Text sagen.
  Gezählt wird wie in der Kopfzeile **nur Arbeitszeit**, und der Prozentwert
  steht mit einer Nachkommastelle und deutschem Komma („48,4 %"). Die Woche folgt
  der Ansicht dahinter, der Monat hat eine eigene Navigation.
- Der **Rückblick** liegt in `src/ReviewModal.tsx` und öffnet über den Knopf
  „Rückblick der Woche" (`ReviewIcon`) direkt neben der Auswertung, ebenfalls als
  `Modal variant="stats"`. Er benutzt deren Rahmen (`.time-stats`,
  `.time-stats-section`, Tageskopf mit `.time-stats-total` für die Arbeitszeit)
  und darunter je Tag `.review-list` mit Titel, `CategoryBadge` und `TypeBadge`.

### Bewusst nicht extrahiert

Zeitzelle und Zeitblock-Zeile bleiben in `TimeTrackingView.tsx`, Todo-Zeile und
Kanban-Spalte in `App.tsx`: sie hätten je einen einzigen
Aufrufort, würden aber Drag-and-drop, Sortierung und Inline-Bearbeitung
mitschleppen. Ebenso `.muted`, `.error`, `.version-badge`, `.kanban-count` und
`.app-subtitle` — optisch ähnlich, semantisch verschiedene Dinge an je einem Ort.
Eine Hülle um ein einzelnes `<span>` gewinnt nichts.

**Neue UI wird zuerst aus diesen Bausteinen gebaut. Ein neuer Baustein entsteht
erst, wenn ein Muster zum zweiten Mal auftaucht.**

---

## 5. Etwas Neues hinzufügen

1. **Token prüfen.** Gibt es die Farbe, den Radius, den Schatten schon? Dann den
   nehmen. Wenn nicht: neues Token in `:root` anlegen, benannt nach seiner Rolle
   (`--surface-muted`), nicht nach seinem Aussehen (`--beige-2`).
2. **Baustein suchen.** Abschnitt 4 durchgehen. Der passende Baustein wird über
   `variant` und `className` angepasst, nicht kopiert.
3. **Erst dann neu bauen.** Neue Klassen kommen nach `src/App.css`, thematisch
   einsortiert, mit Token statt Literalen. Wird ein Muster zum zweiten Mal
   gebraucht, wandert es als Baustein nach `src/ui/` und wird in `src/ui/index.ts`
   exportiert.
4. **Grün bleiben.** Vor jedem Merge nach `main`:

   ```bash
   npm run typecheck && npm test
   npx playwright test
   ```

   Die E2E-Tests selektieren über CSS-Klassen (`.filter-btn`, `.todo-select`,
   `.type-select`, `.type-badge` samt `--bug`/`--task`/`--story`,
   `.category-item`, `.todo-list li`) und über `aria-label`. Wer eine dieser Klassen oder Beschriftungen umbenennt,
   zieht den Test mit.

---

## 6. Was nicht mehr gilt

Das frühere dunkle Thema mit Glassmorphismus, violettem Akzent (`#7f5af0`),
weichen Schatten und `backdrop-filter` ist vollständig ersetzt. **Inter** ist
nicht mehr die Schrift der App. Das Emoji-Konfetti beim Abhaken ist einem
gezeichneten Haken gewichen. Die Priorität einer Aufgabe gibt es nicht mehr —
weder als Punkt noch als Auswahlfeld noch als Feld an der Aufgabe; die farbige
Kante trägt heute den Aufgabentyp. Der binäre Umschalter `.view-toggle` mit seinen `::after`-Beschriftungen ist durch
die Segmentleiste `.view-switch` ersetzt.

Wer einen alten Stand braucht, findet ihn in der git history — im Arbeitsbaum
wird nichts davon aufbewahrt.

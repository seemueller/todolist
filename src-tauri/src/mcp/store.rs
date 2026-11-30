//! Jede Abfrage, die die MCP-Tools brauchen -- und die einzige Datei mit SQL.
//!
//! Die Tools in `tools.rs` bleiben dadurch eine duenne Schicht aus Parameter-
//! pruefung und Formatierung, und alles hier ist gegen einen Pool testbar, ohne
//! ueberhaupt durch MCP zu gehen.
//!
//! Drei Dinge gelten in dieser Datei durchgehend:
//!
//! * **Kategorien werden ueber den Namen angesprochen, nie ueber die Id.** Ein
//!   Sprachmodell kennt "Kundenprojekt", nicht `category_id = 4`. Aufgeloest
//!   wird mit derselben Regel wie im Frontend (`categoryNameKey` in
//!   `src/types.ts`): trimmen, kleinschreiben. Ein unbekannter Name ist ein
//!   Fehler; eine Kategorie entsteht hier niemals nebenbei.
//! * **Kein Panic.** Diese Funktionen laufen in Tool-Ruempfen, und ein Panic
//!   dort erzeugt gar keine Antwort: der Client wartet in sein eigenes Timeout
//!   und sieht einen toten Server statt eines Fehlers. Also kein `unwrap`, kein
//!   `expect`, keine Indizierung und keine verlustbehaftete Umwandlung.
//! * **Platzhalter sind `?`.** Das hier ist sqlx direkt, wie
//!   `replace_time_day_tx` in `lib.rs`, nicht die JS-Plugin-Schicht mit `$N`.

use std::cmp::Ordering;

use serde::Serialize;
use sqlx::{Pool, Sqlite};
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

use super::echo::quoted;
use super::slots::{SLOT_MINUTES, SLOTS_PER_DAY, slot_label};
use crate::recurrence;
use crate::tags;

/// Die beiden Fehlerarten, die die Tools unterschiedlich beantworten.
///
/// `Request` wird zu `Ok(CallToolResult::error(...))`: der Aufrufer liest den
/// Text und kann etwas damit anfangen. `Db` wird zu `Err(McpError::…)` und
/// kommt beim Aufrufer nur als undurchsichtiger interner Fehler an. Stuende die
/// Unterscheidung nicht im Typ, koennte `tools.rs` sie nicht treffen.
#[derive(Debug)]
pub enum StoreError {
    /// Der Aufrufer hat nach etwas gefragt, das es nicht gibt oder das so nicht
    /// geht. Der Text ist fuer einen Leser geschrieben und wird ausgeliefert.
    Request(String),
    /// Die Datenbank hat versagt. Nichts davon geht nach draussen.
    Db(sqlx::Error),
}

impl From<sqlx::Error> for StoreError {
    fn from(error: sqlx::Error) -> Self {
        StoreError::Db(error)
    }
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreError::Request(message) => f.write_str(message),
            StoreError::Db(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for StoreError {}

/// Kuerzt `Err(StoreError::Request(...))`.
fn bad_request<T>(message: impl Into<String>) -> Result<T, StoreError> {
    Err(StoreError::Request(message.into()))
}

// --- Zeilen und Rueckgabetypen ---------------------------------------------

/// Eine Aufgabe samt der Kategorie, an der sie haengt.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Todo {
    pub id: i64,
    pub title: String,
    pub description: String,
    pub done: bool,
    pub status: String,
    /// "bug", "task" oder "story". Altbestand aus der Zeit vor Migration 14
    /// steht als "task" in der Spalte -- die Migration hat den Vorgabewert
    /// gesetzt, hier kommt also nie ein leerer String an.
    pub r#type: String,
    /// Normalisiert und sortiert; leer heisst "keine Tags".
    pub tags: Vec<String>,
    pub created_at: String,
    /// Wann die Aufgabe erledigt wurde, UTC-ISO wie `created_at`. `None` heisst
    /// offen -- oder erledigt vor Migration 17, der Zeitpunkt ist dann unbekannt.
    pub completed_at: Option<String>,
    pub due_date: Option<String>,
    pub category_id: Option<i64>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    /// "daily", "weekdays", "weekly", "monthly", "yearly" oder `None` fuer
    /// einmalig. Setzt eine Faelligkeit voraus.
    pub recurrence: Option<String>,
}

#[derive(sqlx::FromRow)]
struct TodoRow {
    id: i64,
    title: String,
    description: String,
    done: i64,
    status: String,
    r#type: String,
    tags: String,
    created_at: String,
    completed_at: Option<String>,
    due_date: Option<String>,
    category_id: Option<i64>,
    category_name: Option<String>,
    category_color: Option<String>,
    recurrence: Option<String>,
}

impl From<TodoRow> for Todo {
    fn from(row: TodoRow) -> Self {
        Todo {
            // `done` und `status` werden beim Schreiben zusammen gesetzt; bei
            // Altbestand aus der Zeit vor Migration 6 gewinnt der Status, genau
            // wie `fromRow` in src/types.ts es aufloest.
            done: row.status == STATUS_DONE || (row.status.is_empty() && row.done == 1),
            id: row.id,
            title: row.title,
            description: row.description,
            status: row.status,
            r#type: row.r#type,
            tags: tags::parse_tag_column(&row.tags),
            created_at: row.created_at,
            completed_at: row.completed_at,
            due_date: row.due_date,
            category_id: row.category_id,
            category_name: row.category_name,
            category_color: row.category_color,
            // Wie `toRecurrence` in src/types.ts: Unbekanntes heisst einmalig.
            recurrence: row.recurrence.filter(|r| recurrence::is_recurrence(r)),
        }
    }
}

/// Was `update_todo` zurueckgibt: die Aufgabe -- flach, wie vor der
/// Wiederholung -- und die Folgeaufgabe, die das Erledigen einer
/// wiederkehrenden Aufgabe erzeugt hat, sonst `null`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UpdatedTodo {
    #[serde(flatten)]
    pub todo: Todo,
    pub follow_up: Option<Todo>,
}

/// Eine neue Aufgabe fuer `create_todo`. Ein Struct statt acht
/// Positionsparametern -- die Liste waere Clippy zu lang und an jeder
/// Aufrufstelle eine Reihe gleich aussehender `None`.
#[derive(Debug, Default, Clone, Copy)]
pub struct NewTodo<'a> {
    pub title: &'a str,
    pub due_date: Option<&'a str>,
    pub category: Option<&'a str>,
    pub description: Option<&'a str>,
    pub todo_type: Option<&'a str>,
    pub tags: &'a [String],
    pub recurrence: Option<&'a str>,
}

/// Eine Kategorie, so wie `list_categories` sie liefert.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub created_at: String,
    /// "none", "internal" oder "external" -- siehe TimeKind in src/types.ts.
    /// Ueber MCP nur lesbar: `add_todo` und Co. legen keine Kategorien an, und
    /// der Vorgabewert der Spalte ist "internal".
    pub time_kind: String,
}

/// Was an einer Aufgabe geaendert werden soll.
///
/// Zwei Ebenen `Option`, und beide tragen Bedeutung: das aeussere `None` heisst
/// "nicht angegeben, bitte unveraendert lassen", das innere `None` bei
/// `due_date` und `category` heisst "ausdruecklich leeren".
#[derive(Debug, Default, Clone)]
pub struct TodoUpdate {
    pub title: Option<String>,
    pub description: Option<Option<String>>,
    pub status: Option<String>,
    pub r#type: Option<String>,
    pub due_date: Option<Option<String>>,
    pub category: Option<Option<String>>,
    /// `None` unveraendert, `Some(leer)` leert, sonst ersetzt die Menge.
    pub tags: Option<Vec<String>>,
    /// Wie `due_date`: `Some(None)` macht die Aufgabe einmalig.
    pub recurrence: Option<Option<String>>,
}

impl TodoUpdate {
    fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.description.is_none()
            && self.status.is_none()
            && self.r#type.is_none()
            && self.due_date.is_none()
            && self.category.is_none()
            && self.tags.is_none()
            && self.recurrence.is_none()
    }
}

/// Eine gebuchte Viertelstunde der Woche.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WeekSlot {
    pub date: String,
    pub slot: i64,
    /// Beginn der Viertelstunde als `HH:MM`, damit das Modell nicht rechnen muss.
    pub time: String,
    pub category_id: i64,
    /// `None`, wenn die Kategorie geloescht wurde -- die Buchung ueberlebt sie,
    /// die Wochenansicht beschriftet sie mit "Geloeschte Kategorie".
    pub category_name: Option<String>,
    pub note: String,
    /// Die Aufgabe, auf die gebucht ist, oder `None`.
    pub todo_id: Option<i64>,
    /// Titel der Aufgabe, auch wenn sie im Papierkorb liegt. `None` ohne
    /// Aufgabe und fuer eine endgueltig geloeschte -- die `todo_id` bleibt dann
    /// stehen, die Buchung ueberlebt ihre Aufgabe (Migration 18).
    pub todo_title: Option<String>,
}

/// Summe je Kategorie ueber die Woche.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CategoryTotal {
    pub category_id: i64,
    pub category_name: Option<String>,
    pub slot_count: i64,
    /// `formatDuration` aus src/timeSlots.ts, also "1:00" fuer vier Slots.
    pub duration: String,
}

/// Eine Woche Zeiterfassung.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WeekTime {
    /// Der Montag der Woche -- immer der normalisierte, nicht der angefragte Tag.
    pub monday: String,
    pub slots: Vec<WeekSlot>,
    pub totals: Vec<CategoryTotal>,
    pub total_slots: i64,
    pub total_duration: String,
}

/// Was `book_time` geschrieben hat.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Booking {
    pub date: String,
    pub from: String,
    /// Ende ausschliesslich, wie im Frontend: 09:00-10:00 sind vier Slots.
    pub to: String,
    pub slot_count: i64,
    pub duration: String,
    pub category_id: i64,
    pub category_name: String,
    pub note: String,
    pub todo_id: Option<i64>,
    pub todo_title: Option<String>,
}

// --- Pruefungen -------------------------------------------------------------

const STATUS_DONE: &str = "done";
const STATUSES: [&str; 4] = ["waiting", "todo", "in_progress", STATUS_DONE];
const TYPES: [&str; 3] = ["bug", "task", "story"];

fn check_status(status: &str) -> Result<(), StoreError> {
    if STATUSES.contains(&status) {
        return Ok(());
    }
    bad_request(format!(
        "{} ist kein Status; erlaubt sind {}.",
        quoted(status),
        STATUSES.join(", ")
    ))
}

fn check_type(todo_type: &str) -> Result<(), StoreError> {
    if TYPES.contains(&todo_type) {
        return Ok(());
    }
    bad_request(format!(
        "{} ist kein Aufgabentyp; erlaubt sind {}.",
        quoted(todo_type),
        TYPES.join(", ")
    ))
}

fn check_recurrence(value: &str) -> Result<(), StoreError> {
    if recurrence::is_recurrence(value) {
        return Ok(());
    }
    bad_request(format!(
        "{} ist keine Wiederholung; erlaubt sind {}.",
        quoted(value),
        recurrence::RECURRENCES.join(", ")
    ))
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => 0,
    }
}

/// Prueft ein Datum als `YYYY-MM-DD` und gibt es getrimmt zurueck.
///
/// Bewusst in Rust und nicht SQLite ueberlassen: `date('2026-02-30')` liefert
/// dort klaglos den 2. Maerz zurueck, und eine stillschweigend verschobene
/// Buchung ist schlimmer als eine Absage.
fn check_date(date: &str) -> Result<String, StoreError> {
    let trimmed = date.trim();
    let malformed = || {
        StoreError::Request(format!(
            "{} ist kein Datum im Format YYYY-MM-DD.",
            quoted(date)
        ))
    };
    let parts: Vec<&str> = trimmed.split('-').collect();
    let [year, month, day] = parts.as_slice() else {
        return Err(malformed());
    };
    if year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return Err(malformed());
    }
    if !trimmed.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
        return Err(malformed());
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        year.parse::<i64>(),
        month.parse::<i64>(),
        day.parse::<i64>(),
    ) else {
        return Err(malformed());
    };
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
        return bad_request(format!("Den Tag {} gibt es nicht.", quoted(date)));
    }
    Ok(trimmed.to_string())
}

/// "1:30" fuer sechs Viertelstunden; `formatDuration` aus src/timeSlots.ts.
fn format_duration(slot_count: i64) -> String {
    let minutes = slot_count.saturating_mul(SLOT_MINUTES);
    format!("{}:{:02}", minutes / 60, minutes % 60)
}

fn count_to_i64(count: usize) -> i64 {
    i64::try_from(count).unwrap_or(i64::MAX)
}

// --- Kategorien -------------------------------------------------------------

/// Normalisiert einen Kategorienamen auf den Schluessel, der ueber Gleichheit
/// entscheidet; `categoryNameKey` in src/types.ts.
///
/// `to_lowercase` ist Unicode-korrekt und deckt sich fuer Deutsch mit
/// `toLocaleLowerCase("de")`. Das ist der Grund, warum hier ueberhaupt in Rust
/// verglichen wird statt per `WHERE name = ?`: SQLites `NOCASE` faltet nur
/// ASCII, "ärzte" wuerde "Ärzte" also nicht finden.
///
/// Davor wird nach NFC zusammengesetzt, genau wie `canonicalCategoryName` im
/// Frontend: ein "Ä" kann ein Codepoint sein oder ein "A" mit kombinierendem
/// Trema. Beide sehen gleich aus, und ohne diesen Schritt bekaeme der Aufrufer
/// eine Absage, in der der abgelehnte Name unter den erlaubten aufgefuehrt ist.
pub(crate) fn category_name_key(name: &str) -> String {
    name.nfc().collect::<String>().trim().to_lowercase()
}

/// Primaerschluessel der Sortierung: Akzente weg, auf den Grundbuchstaben,
/// wie es die deutsche Sortierung (DIN 5007-1, und so auch die CLDR-Kollation
/// "de") auf der ersten Stufe tut.
///
/// Zerlegt dafuer nach NFD und wirft die kombinierenden Zeichen weg. Das deckt
/// jeden Buchstaben ab, der sich zerlegen laesst -- die deutschen Umlaute
/// genauso wie é, è, å, à, ñ, ç. Was sich nicht zerlegen laesst, muss
/// einzeln stehen: ß ist "ss" (so DIN 5007-1), ø ein "o" (so die CLDR-Kollation
/// "de", die es mit o auf der ersten Stufe gleichsetzt).
///
/// Nicht abgedeckt sind die uebrigen unzerlegbaren Buchstaben -- æ, œ, đ, ł, ð,
/// þ und ihresgleichen. Sie behalten ihren Codepoint, der ueber jedem
/// ASCII-Buchstaben liegt, und sortieren darum ans Ende. Siehe
/// `compare_category_names`.
fn category_sort_key(name: &str) -> String {
    let mut key = String::new();
    for ch in category_name_key(name).nfd() {
        match ch {
            'ß' => key.push_str("ss"),
            'æ' => key.push_str("ae"),
            'œ' => key.push_str("oe"),
            'ø' => key.push('o'),
            'ð' => key.push('d'),
            'ł' => key.push('l'),
            // Alles, was NFD abgetrennt hat: Trema, Akut, Ring, Tilde, ...
            _ if is_combining_mark(ch) => {}
            other => key.push(other),
        }
    }
    key
}

/// Gross-/Kleinschreibung als eigene, nachrangige Stufe: klein vor gross, so
/// wie `localeCompare(…, "de")` es auf der tertiaeren Stufe gewichtet.
fn category_case_ranks(name: &str) -> Vec<u8> {
    name.trim()
        .chars()
        .map(|ch| u8::from(ch.is_uppercase()))
        .collect()
}

/// Sortiert Kategorienamen wie `compareCategoryNames` in src/types.ts.
///
/// Das Frontend vergleicht in drei Stufen: erst die kleingeschriebenen
/// Schluessel mit `localeCompare(…, "de")`, dann die Rohnamen -- damit WebKit
/// und Chromium sich einig sind, obwohl sie Gross-/Kleinschreibung
/// unterschiedlich gewichten. Hier wird dieselbe Staffelung nachgebaut: erst
/// der umlautgefaltete Schluessel, dann der reine Kleinbuchstaben-Schluessel,
/// dann die Gross-/Kleinschreibung, zuletzt der Rohname als letzter Halt.
///
/// **Nicht exakt dieselbe Ordnung.** Rust hat ohne zusaetzliche Abhaengigkeit
/// keine ICU-Kollation, hier wird darum nach Codepoint verglichen -- ueber dem
/// gefalteten Schluessel aus `category_sort_key`. Zwei Klassen von Zeichen
/// weichen darum bis heute ab, beide gemessen gegen Nodes
/// `localeCompare(…, "de")` und beide unten festgehalten:
///
/// 1. **Unzerlegbare Buchstaben ausserhalb der gefalteten Liste**: `đ`, `ħ`,
///    `ı` und ihresgleichen. NFD zerlegt sie nicht, und gefaltet werden nur
///    `ß æ œ ø ð ł` (siehe `category_sort_key`). Ihr Codepoint liegt ueber
///    jedem ASCII-Buchstaben, sie sortieren also ans Ende, waehrend ICU sie bei
///    ihrem Grundbuchstaben einreiht: `"Đjango"` gehoerte vor `"Fisch"`, steht
///    hier aber dahinter. Wer das braucht, traegt den Buchstaben in
///    `category_sort_key` nach.
/// 2. **`@ [ \ ] ^ _ ` { | } ~` gegen Ziffern**: ICU stellt Satzzeichen
///    geschlossen vor die Ziffern, der Codepoint zerschneidet sie an der
///    Ziffernreihe. `"_intern"` vs. `"2fa"` ist der Fall; `"#tag"` vs. `"2fa"`
///    stimmt dagegen ueberein.
///
/// Alles andere deckt sich: Buchstaben, Ziffern, die deutschen Umlaute, ß --
/// und seit der NFD-Faltung auch jeder zerlegbare Akzent, einschliesslich am
/// Wortanfang (`"Émile"` vor `"Fisch"`, `"Åke"` vor `"Beta"`).
pub fn compare_category_names(a: &str, b: &str) -> Ordering {
    category_sort_key(a)
        .cmp(&category_sort_key(b))
        .then_with(|| category_name_key(a).cmp(&category_name_key(b)))
        .then_with(|| category_case_ranks(a).cmp(&category_case_ranks(b)))
        .then_with(|| a.cmp(b))
}

/// Alle Kategorien, sortiert wie in der App.
pub async fn list_categories(pool: &Pool<Sqlite>) -> Result<Vec<Category>, StoreError> {
    // Sortiert in Rust, nicht in SQL: SQLite kann `compareCategoryNames` nicht
    // ausdruecken, und es sind ohnehin nur eine Handvoll Zeilen. Dieselbe
    // Begruendung steht in `listCategories` in src/todoStoreSql.ts.
    let mut categories: Vec<Category> =
        sqlx::query_as("SELECT id, name, color, created_at, time_kind FROM categories")
            .fetch_all(pool)
            .await?;
    categories.sort_by(|a, b| compare_category_names(&a.name, &b.name));
    Ok(categories)
}

/// Sucht die Kategorie zu einem Namen. Ein unbekannter Name ist ein Fehler --
/// eine Kategorie wird hier nie stillschweigend angelegt.
pub async fn resolve_category(pool: &Pool<Sqlite>, name: &str) -> Result<Category, StoreError> {
    let key = category_name_key(name);
    let categories = list_categories(pool).await?;
    if let Some(found) = categories
        .iter()
        .find(|c| category_name_key(&c.name) == key)
    {
        return Ok(found.clone());
    }
    // Die vorhandenen Namen mitzuschicken macht aus einer Absage einen
    // brauchbaren naechsten Zug: das Modell sieht sofort, was es haette
    // schreiben muessen.
    let known: Vec<&str> = categories.iter().map(|c| c.name.as_str()).collect();
    let hint = if known.is_empty() {
        "Es ist bisher keine Kategorie angelegt.".to_string()
    } else {
        format!("Vorhanden sind: {}.", known.join(", "))
    };
    bad_request(format!(
        "Es gibt keine Kategorie {}. {hint}",
        quoted(name.trim())
    ))
}

/// Erkennt eine Fremdschluessel-Verletzung von SQLite. Der erweiterte Code 787
/// ist `SQLITE_CONSTRAINT_FOREIGNKEY`; aeltere Bindings melden nur den primaeren
/// Code 19 (`SQLITE_CONSTRAINT`), darum zusaetzlich der Blick in den Text.
fn is_foreign_key_violation(error: &sqlx::Error) -> bool {
    match error {
        sqlx::Error::Database(db) => {
            matches!(db.code().as_deref(), Some("787") | Some("19"))
                || db.message().contains("FOREIGN KEY")
        }
        _ => false,
    }
}

/// Uebersetzt eine Fremdschluessel-Verletzung beim Schreiben einer Aufgabe in
/// einen Aufrufer-Fehler. Der einzige Fremdschluessel auf `todos` ist
/// `category_id`; `resolve_category` und der Schreibvorgang sind zwei getrennte,
/// nicht-transaktionale Aufrufe. Wird die Kategorie in dem Fenster dazwischen
/// geloescht, scheitert der Write am Constraint. Statt des opaken `Db`-Fehlers,
/// den der Aufrufer nur als Protokollfehlschlag sieht, wird daraus dieselbe Art
/// von `Request`-Meldung wie bei einer unbekannten Kategorie -- mit den noch
/// vorhandenen Namen, damit der naechste Versuch treffen kann. Ein Fehler, der
/// keine Fremdschluessel-Verletzung ist, bleibt `Db`.
async fn map_category_fk_error(pool: &Pool<Sqlite>, error: sqlx::Error) -> StoreError {
    if !is_foreign_key_violation(&error) {
        return StoreError::Db(error);
    }
    let known: Vec<String> = list_categories(pool)
        .await
        .map(|categories| categories.into_iter().map(|c| c.name).collect())
        .unwrap_or_default();
    let hint = if known.is_empty() {
        "Es ist bisher keine Kategorie angelegt.".to_string()
    } else {
        format!("Vorhanden sind: {}.", known.join(", "))
    };
    StoreError::Request(format!("Die angegebene Kategorie gibt es nicht mehr. {hint}"))
}

// --- Aufgaben ---------------------------------------------------------------

/// Die Tag-Unterabfrage ist dieselbe wie in `TODO_COLUMNS` in
/// src/todoStoreSql.ts: ohne Tags liefert `json_group_array` ein leeres
/// Array `[]`, nie NULL.
const TODO_COLUMNS: &str = "t.id, t.title, t.description, t.done, t.status, t.type,
     t.created_at, t.completed_at, t.due_date, t.category_id, c.name AS category_name, c.color AS category_color,
     t.recurrence,
     (SELECT json_group_array(tt.name) FROM todo_tags tt WHERE tt.todo_id = t.id) AS tags";

/// Die eine Stelle, an der steht, was "nicht im Papierkorb" heisst. Spiegelt
/// `NOT_DELETED` in src/todoStoreSql.ts.
const NOT_DELETED: &str = "t.deleted_at IS NULL";

/// Ohne Tabellen-Alias: ein UPDATE kennt keinen. Spiegelt `NOT_DELETED_HERE`
/// in src/todoStoreSql.ts.
///
/// **Nicht die Stelle, die heute vor einem Schreibzugriff auf eine
/// weggeworfene Aufgabe schuetzt.** Das tut `select_todo` am Anfang von
/// `update_todo` und `delete_todo`: es bricht vorher ab, die folgende
/// UPDATE-Zeile mit dieser Bedingung sieht eine geloeschte Id also nie.
/// Anders als in src/todoStoreSql.ts, wo `updateColumn` erst schreibt und
/// danach liest -- dort ist die Bedingung tatsaechlich das, was den Zugriff
/// verhindert.
///
/// Diese Bedingung ist die zweite Verteidigungslinie: sie haelt dieselbe
/// Regel am Ort des Schreibens fest, damit eine spaetere Umstellung der
/// Reihenfolge (oder ein neuer Schreibpfad ohne vorheriges `select_todo`)
/// die Sperre nicht stillschweigend verliert. Kein Test schlaegt fehl, wenn
/// sie entfernt wird -- das macht sie nicht ueberfluessig, sondern beweist
/// nur, dass `select_todo` heute zuerst greift.
const NOT_DELETED_HERE: &str = "deleted_at IS NULL";

async fn select_todo(pool: &Pool<Sqlite>, id: i64) -> Result<Todo, StoreError> {
    let row: Option<TodoRow> = sqlx::query_as(&format!(
        "SELECT {TODO_COLUMNS}
         FROM todos t LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.id = ? AND {NOT_DELETED}"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?;
    match row {
        Some(row) => Ok(row.into()),
        None => bad_request(format!("Es gibt keine Aufgabe mit der Id {id}.")),
    }
}

/// Die SQL-Fassung von `nextCompletedAt` (src/types.ts), geteilt mit
/// src/todoStoreSql.ts. Beide Seiten lesen dieselbe Datei; der Test
/// `update_todo_follows_the_completed_cases` schickt `completed_cases.json`
/// durch eine echte SQLite.
const COMPLETED_AT_TEMPLATE: &str = include_str!("../completed_at.sql");

/// Die Zuweisung `completed_at = CASE ...` fuer ein Status-UPDATE, mit einem
/// `?` fuer den neuen Status. Der Zeitpunkt ist `strftime(...)` -- dasselbe
/// Format wie `created_at` in `add_todo_tagged`.
pub(crate) fn completed_at_assignment() -> String {
    let body = COMPLETED_AT_TEMPLATE
        .rsplit_once("*/")
        .map_or(COMPLETED_AT_TEMPLATE, |(_, body)| body);
    let expression = body
        .trim()
        .replacen(":status", "?", 1)
        .replacen(":now", "strftime('%Y-%m-%dT%H:%M:%fZ','now')", 1);
    format!("completed_at = {expression}")
}

/// Ein Zeitraum fuer `completed_at`, je inklusiv und als lokaler Kalendertag.
/// Ist eine Grenze gesetzt, fallen Aufgaben ohne Zeitpunkt heraus.
#[derive(Debug, Default, Clone, Copy)]
pub struct CompletedRange<'a> {
    pub since: Option<&'a str>,
    pub until: Option<&'a str>,
}

/// Prueft eine Grenze von `CompletedRange` und nennt im Fehler den Parameter,
/// damit der Aufrufer weiss, welcher von beiden kaputt ist.
fn check_completed_bound(parameter: &str, date: Option<&str>) -> Result<Option<String>, StoreError> {
    match date.map(check_date).transpose() {
        Ok(date) => Ok(date),
        Err(StoreError::Request(message)) => bad_request(format!(
            "{parameter}: {message} Gemeint ist der Kalendertag, an dem die Aufgabe erledigt wurde, z.B. \"2026-11-30\"."
        )),
        Err(error) => Err(error),
    }
}

/// `list_todos_filtered` ohne Zeitraum. Nur noch fuer die Tests: das Tool ruft
/// `list_todos_filtered` direkt, und ausserhalb der Tests waere das hier toter
/// Code, an dem Clippy scheitert.
#[cfg(test)]
pub async fn list_todos(
    pool: &Pool<Sqlite>,
    status: Option<&str>,
    category: Option<&str>,
    due_before: Option<&str>,
) -> Result<Vec<Todo>, StoreError> {
    list_todos_filtered(pool, status, category, due_before, CompletedRange::default()).await
}

/// Aufgaben, wahlweise gefiltert.
///
/// `due_before` ist ausschliesslich: ein Todo, das genau an dem Tag faellig ist,
/// gehoert nicht dazu, und eines ganz ohne Faelligkeit ist vor keinem Datum
/// faellig.
///
/// `completed` ist inklusiv und rechnet in **lokaler** Zeit
/// (`date(completed_at, 'localtime')`), genau wie der Rueckblick der
/// Oberflaeche (`completedDayKey` in src/types.ts): eine um 23:30 abgehakte
/// Aufgabe gehoert zu diesem Tag, nicht zum UTC-Folgetag.
pub async fn list_todos_filtered(
    pool: &Pool<Sqlite>,
    status: Option<&str>,
    category: Option<&str>,
    due_before: Option<&str>,
    completed: CompletedRange<'_>,
) -> Result<Vec<Todo>, StoreError> {
    if let Some(status) = status {
        check_status(status)?;
    }
    let due_before = due_before.map(check_date).transpose()?;
    let completed_since = check_completed_bound("completed_since", completed.since)?;
    let completed_until = check_completed_bound("completed_until", completed.until)?;
    if let (Some(since), Some(until)) = (&completed_since, &completed_until) {
        // Gleiches Format, also traegt der Textvergleich.
        if since > until {
            return bad_request(format!(
                "completed_since ({since}) liegt nach completed_until ({until}); \
                 der Zeitraum waere leer. Beide Grenzen gehoeren dazu, fuer einen \
                 einzelnen Tag sind beide gleich."
            ));
        }
    }
    let category_id = match category {
        Some(name) => Some(resolve_category(pool, name).await?.id),
        None => None,
    };

    let mut conditions: Vec<&str> = vec![NOT_DELETED];
    if status.is_some() {
        conditions.push("t.status = ?");
    }
    if category_id.is_some() {
        conditions.push("t.category_id = ?");
    }
    if due_before.is_some() {
        conditions.push("t.due_date IS NOT NULL AND t.due_date < ?");
    }
    if completed_since.is_some() {
        conditions.push("t.completed_at IS NOT NULL AND date(t.completed_at, 'localtime') >= ?");
    }
    if completed_until.is_some() {
        conditions.push("t.completed_at IS NOT NULL AND date(t.completed_at, 'localtime') <= ?");
    }
    let where_clause = format!("WHERE {}", conditions.join(" AND "));

    // Dieselbe Ordnung wie `listTodos` in src/todoStoreSql.ts.
    let sql = format!(
        "SELECT {TODO_COLUMNS}
         FROM todos t LEFT JOIN categories c ON c.id = t.category_id
         {where_clause}
         ORDER BY t.created_at DESC, t.id DESC"
    );

    let mut query = sqlx::query_as::<_, TodoRow>(&sql);
    if let Some(status) = status {
        query = query.bind(status.to_string());
    }
    if let Some(category_id) = category_id {
        query = query.bind(category_id);
    }
    if let Some(due_before) = due_before {
        query = query.bind(due_before);
    }
    if let Some(since) = completed_since {
        query = query.bind(since);
    }
    if let Some(until) = completed_until {
        query = query.bind(until);
    }
    let rows = query.fetch_all(pool).await?;
    Ok(rows.into_iter().map(Todo::from).collect())
}

/// Legt eine Aufgabe an und gibt sie zurueck.
///
/// Ohne Angabe gelten dieselben Vorgaben wie im Frontend:
/// Status "todo", Typ "task", nicht erledigt, keine Faelligkeit, keine
/// Kategorie, einmalig. `tags` durchlaufen `tags::normalize_tags`;
/// Unbrauchbares faellt dort weg. Eine Wiederholung ohne Faelligkeit ist ein
/// Fehler -- wann die naechste faellig waere, liesse sich sonst nicht sagen.
pub async fn create_todo(pool: &Pool<Sqlite>, new: NewTodo<'_>) -> Result<Todo, StoreError> {
    let NewTodo {
        title,
        due_date,
        category,
        description,
        todo_type,
        tags,
        recurrence,
    } = new;
    if let Some(recurrence) = recurrence {
        check_recurrence(recurrence)?;
        if due_date.is_none() {
            return bad_request(
                "Eine wiederkehrende Aufgabe braucht eine Faelligkeit: \"due_date\" mitgeben.",
            );
        }
    }
    let title = title.trim();
    if title.is_empty() {
        return bad_request("Der Titel darf nicht leer sein.");
    }
    let todo_type = todo_type.unwrap_or("task");
    check_type(todo_type)?;
    let due_date = due_date.map(check_date).transpose()?;
    let category_id = match category {
        Some(name) => Some(resolve_category(pool, name).await?.id),
        None => None,
    };
    let description = description.unwrap_or("");
    let new_tags = tags::normalize_tags(tags);

    // INSERT und Tags in einer Transaktion: eine Aufgabe, deren Tags nicht
    // geschrieben werden konnten, soll es gar nicht erst geben.
    let mut tx = pool.begin().await?;
    // `strftime` statt einer Zeit-Crate: dasselbe ISO-Format mit Millisekunden
    // und Z, das `new Date().toISOString()` im Frontend schreibt, und ohne neue
    // Abhaengigkeit.
    let insert = sqlx::query_scalar(
        "INSERT INTO todos (title, description, done, status, type, created_at, due_date, category_id,
                            recurrence, recurrence_anchor)
         VALUES (?, ?, 0, 'todo', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?, ?, ?)
         RETURNING id",
    )
    .bind(title)
    .bind(description)
    .bind(todo_type)
    .bind(due_date.as_deref())
    .bind(category_id)
    .bind(recurrence)
    // Ankertag: der Tag der Faelligkeit (`nextRecurrenceAnchor`).
    .bind(recurrence.and_then(|_| recurrence::anchor_of(due_date.as_deref())))
    .fetch_one(&mut *tx)
    .await;
    let id: i64 = match insert {
        Ok(id) => id,
        // Nur wenn eine Kategorie im Spiel war, kann der Fremdschluessel greifen.
        // Erst die Transaktion aufgeben, dann nachschlagen: sie haelt eine
        // Verbindung, und map_category_fk_error fragt den Pool.
        Err(error) if category_id.is_some() => {
            drop(tx);
            return Err(map_category_fk_error(pool, error).await);
        }
        Err(error) => return Err(error.into()),
    };
    tags::replace_tags(&mut tx, id, &new_tags).await?;
    tx.commit().await?;

    select_todo(pool, id).await
}

/// `create_todo` mit Tags, aber ohne Wiederholung -- die Form, die die Tests
/// seit den Tags benutzen. Das Tool ruft `create_todo` direkt.
#[cfg(test)]
pub async fn add_todo_tagged(
    pool: &Pool<Sqlite>,
    title: &str,
    due_date: Option<&str>,
    category: Option<&str>,
    description: Option<&str>,
    todo_type: Option<&str>,
    tags: &[String],
) -> Result<Todo, StoreError> {
    create_todo(
        pool,
        NewTodo {
            title,
            due_date,
            category,
            description,
            todo_type,
            tags,
            recurrence: None,
        },
    )
    .await
}

/// `add_todo_tagged` ohne Tags. Nur fuer die Tests: ausserhalb waere das hier
/// toter Code, an dem Clippy scheitert.
#[cfg(test)]
pub async fn add_todo(
    pool: &Pool<Sqlite>,
    title: &str,
    due_date: Option<&str>,
    category: Option<&str>,
    description: Option<&str>,
    todo_type: Option<&str>,
) -> Result<Todo, StoreError> {
    add_todo_tagged(pool, title, due_date, category, description, todo_type, &[]).await
}

/// `update_todo_reporting` ohne die Folgeaufgabe -- die Form, gegen die die
/// Tests aus der Zeit davor geschrieben sind.
#[cfg(test)]
pub async fn update_todo(
    pool: &Pool<Sqlite>,
    id: i64,
    update: TodoUpdate,
) -> Result<Todo, StoreError> {
    update_todo_reporting(pool, id, update).await.map(|updated| updated.todo)
}

/// Aendert genau die Felder, die angegeben wurden, und gibt die Aufgabe zurueck.
///
/// Setzt der Aufruf eine wiederkehrende Aufgabe von nicht-erledigt auf
/// "done", entsteht in derselben Transaktion ihre Folgeaufgabe
/// (`recurrence::spawn_follow_up`, Regel wie `updateTodoStatus` in
/// src/storeTypes.ts); sie kommt als `follow_up` zurueck. "Heute" ist das
/// lokale Datum der Maschine, `date('now','localtime')` von SQLite.
pub async fn update_todo_reporting(
    pool: &Pool<Sqlite>,
    id: i64,
    update: TodoUpdate,
) -> Result<UpdatedTodo, StoreError> {
    if update.is_empty() {
        return bad_request("Es wurde kein zu aenderndes Feld angegeben.");
    }
    let title = match &update.title {
        Some(title) if title.trim().is_empty() => {
            return bad_request("Der Titel darf nicht leer sein.");
        }
        Some(title) => Some(title.trim().to_string()),
        None => None,
    };
    // `Some(None)` heisst leeren; in der Spalte steht dann der leere String,
    // nicht NULL -- die Spalte ist NOT NULL, und "keine Beschreibung" soll
    // nur eine Schreibweise haben.
    let description = match &update.description {
        Some(Some(text)) => Some(text.to_string()),
        Some(None) => Some(String::new()),
        None => None,
    };
    if let Some(status) = &update.status {
        check_status(status)?;
    }
    if let Some(todo_type) = &update.r#type {
        check_type(todo_type)?;
    }
    if let Some(Some(value)) = &update.recurrence {
        check_recurrence(value)?;
    }
    let due_date = match &update.due_date {
        Some(Some(date)) => Some(Some(check_date(date)?)),
        Some(None) => Some(None),
        None => None,
    };
    // Erst alles pruefen, dann schreiben: eine unbekannte Kategorie darf den
    // Titel nicht schon geaendert haben.
    let category_id = match &update.category {
        Some(Some(name)) => Some(Some(resolve_category(pool, name).await?.id)),
        Some(None) => Some(None),
        None => None,
    };
    let existing = select_todo(pool, id).await?;

    let completed_at = completed_at_assignment();
    // Eine Wiederholung setzt eine Faelligkeit voraus -- gemessen am Stand
    // NACH dem Aufruf, damit auch das Leeren der Faelligkeit an einer
    // wiederkehrenden Aufgabe auffaellt.
    let will_recur = match &update.recurrence {
        Some(value) => value.is_some(),
        None => existing.recurrence.is_some(),
    };
    let will_have_due = match &due_date {
        Some(value) => value.is_some(),
        None => existing.due_date.is_some(),
    };
    if will_recur && !will_have_due {
        return bad_request(if matches!(update.recurrence, Some(Some(_))) {
            "Eine wiederkehrende Aufgabe braucht eine Faelligkeit: \"due_date\" mitgeben."
        } else {
            "Die Aufgabe wiederholt sich und braucht darum eine Faelligkeit. Wer sie \
             entfernen will, setzt zugleich \"clear_recurrence\"."
        });
    }
    // Nur der Uebergang nach "done" erzeugt eine Folgeaufgabe.
    let completing = update.status.as_deref() == Some(STATUS_DONE) && existing.status != STATUS_DONE;

    let mut assignments: Vec<&str> = Vec::new();
    if title.is_some() {
        assignments.push("title = ?");
    }
    if description.is_some() {
        assignments.push("description = ?");
    }
    if update.status.is_some() {
        // `done` wird mitgefuehrt, genau wie `updateTodoStatus` in
        // src/todoStoreSql.ts es tut; sonst laufen Spalte und Status
        // auseinander und die Altbestands-Regel in `fromRow` schlaegt zu.
        assignments.push("status = ?");
        assignments.push("done = ?");
        // Im selben UPDATE wie der Status: rechts stehen die alten Werte, der
        // CASE sieht also, ob die Aufgabe vorher schon erledigt war.
        assignments.push(&completed_at);
    }
    if update.r#type.is_some() {
        assignments.push("type = ?");
    }
    if due_date.is_some() {
        assignments.push("due_date = ?");
    }
    if category_id.is_some() {
        assignments.push("category_id = ?");
    }
    if update.recurrence.is_some() {
        assignments.push("recurrence = ?");
    }
    let anchor = recurrence::next_recurrence_anchor(
        existing.due_date.as_deref(),
        existing.recurrence.is_some(),
        due_date.as_ref().map(|d| d.as_deref()),
        update.recurrence.as_ref().map(|r| r.as_deref()),
    );
    if anchor.is_some() {
        assignments.push("recurrence_anchor = ?");
    }

    let new_tags = update.tags.as_deref().map(tags::normalize_tags);

    // Spalten und Tags in einer Transaktion: ein Aufruf mit beidem soll
    // entweder ganz oder gar nicht wirken.
    let mut tx = pool.begin().await?;
    // Wird die Aufgabe zwischen `select_todo` und hier in den Papierkorb
    // gelegt, darf der Aufruf nichts mehr schreiben -- vor allem keine Tags.
    // Die erste Anweisung der Transaktion ist darum immer ein UPDATE mit dem
    // Papierkorb-Guard, und trifft es keine Zeile, ist Schluss. Kein SELECT
    // vorab: Lesen und dann Schreiben liesse genau dieses Fenster wieder offen.
    //
    // Ein Aufruf, der nur Tags setzt, hat keine Spalte zu schreiben -- ein
    // "UPDATE todos SET  WHERE ..." waere ungueltiges SQL. Er schreibt darum
    // `id = id`: aendert nichts, zaehlt aber als getroffene Zeile.
    let affected = if assignments.is_empty() {
        sqlx::query(&format!(
            "UPDATE todos SET id = id WHERE id = ? AND {NOT_DELETED_HERE}"
        ))
        .bind(existing.id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
    } else {
        let sql = format!(
            "UPDATE todos SET {} WHERE id = ? AND {NOT_DELETED_HERE}",
            assignments.join(", ")
        );
        let mut query = sqlx::query(&sql);
        if let Some(title) = title {
            query = query.bind(title);
        }
        if let Some(description) = description {
            query = query.bind(description);
        }
        if let Some(status) = &update.status {
            let done = i64::from(status == STATUS_DONE);
            // Der dritte Platzhalter ist der neue Status im CASE von
            // `completed_at_assignment`.
            query = query.bind(status.clone()).bind(done).bind(status.clone());
        }
        if let Some(todo_type) = &update.r#type {
            query = query.bind(todo_type.clone());
        }
        if let Some(due_date) = due_date {
            query = query.bind(due_date);
        }
        if let Some(category_id) = category_id {
            query = query.bind(category_id);
        }
        if let Some(value) = &update.recurrence {
            query = query.bind(value.clone());
        }
        if let Some(anchor) = anchor {
            query = query.bind(anchor);
        }
        match query.bind(existing.id).execute(&mut *tx).await {
            Ok(result) => result.rows_affected(),
            Err(error) => {
                // Erst die Transaktion aufgeben, dann nachschlagen: sie haelt eine
                // Verbindung, und map_category_fk_error fragt den Pool.
                drop(tx);
                // Setzt der Aufruf eine Kategorie und ist sie zwischen Aufloesen und
                // Schreiben verschwunden, wird aus dem Fremdschluessel-Fehler eine
                // brauchbare Meldung; sonst bleibt es ein Db-Fehler.
                if category_id.is_some() {
                    return Err(map_category_fk_error(pool, error).await);
                }
                return Err(error.into());
            }
        }
    };
    if affected == 0 {
        drop(tx);
        return bad_request(format!("Es gibt keine Aufgabe mit der Id {id}."));
    }
    if let Some(new_tags) = &new_tags {
        tags::replace_tags(&mut tx, existing.id, new_tags).await?;
    }
    // Nach den Tags: die Folgeaufgabe kopiert, was dieser Aufruf geschrieben hat.
    let follow_up_id = if completing {
        let today: String = sqlx::query_scalar("SELECT date('now', 'localtime')")
            .fetch_one(&mut *tx)
            .await?;
        recurrence::spawn_follow_up(&mut tx, existing.id, &today).await?
    } else {
        None
    };
    tx.commit().await?;

    let todo = select_todo(pool, id).await?;
    let follow_up = match follow_up_id {
        Some(follow_up_id) => Some(select_todo(pool, follow_up_id).await?),
        None => None,
    };
    Ok(UpdatedTodo { todo, follow_up })
}

/// Legt eine Aufgabe in den Papierkorb und gibt zurueck, was abgelegt wurde.
/// Die Zeile bleibt stehen; endgueltig entfernt sie nur die Oberflaeche.
///
/// Das Zeitformat ist ausgeschrieben und nicht `datetime('now')`: die
/// 30-Tage-Frist wird in JavaScript aus `toISOString()` berechnet, und ein
/// Textvergleich der beiden Formate entschiede am zehnten Zeichen
/// (Leerzeichen vor "T") statt an der Uhrzeit. Dieselbe Formel steht in
/// src/todoStoreSql.ts.
pub async fn delete_todo(pool: &Pool<Sqlite>, id: i64) -> Result<Todo, StoreError> {
    let todo = select_todo(pool, id).await?;
    sqlx::query(&format!(
        "UPDATE todos SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND {NOT_DELETED_HERE}"
    ))
    .bind(id)
    .execute(pool)
    .await?;
    Ok(todo)
}

// --- Zeiterfassung ----------------------------------------------------------

#[derive(sqlx::FromRow)]
struct WeekSlotRow {
    date: String,
    slot: i64,
    category_id: i64,
    category_name: Option<String>,
    note: String,
    todo_id: Option<i64>,
    todo_title: Option<String>,
}

/// Eine Woche Zeitbuchungen samt Summen je Kategorie.
///
/// `day` darf ein beliebiger Tag der Woche sein; zurueck kommt immer die Woche
/// ab ihrem Montag, nach derselben Regel wie `startOfWeek` in
/// `src/timeSlots.ts` (der Sonntag gehoert zur Woche davor).
pub async fn week_time(pool: &Pool<Sqlite>, day: &str) -> Result<WeekTime, StoreError> {
    let day = check_date(day)?;

    // strftime('%w'): 0 = Sonntag … 6 = Samstag. (%w + 6) % 7 ist der Abstand
    // zum Montag, fuer den Sonntag also sechs Tage zurueck.
    let monday: String = sqlx::query_scalar(
        "SELECT date(?, '-' || ((CAST(strftime('%w', ?) AS INTEGER) + 6) % 7) || ' days')",
    )
    .bind(&day)
    .bind(&day)
    .fetch_one(pool)
    .await?;

    let rows: Vec<WeekSlotRow> = sqlx::query_as(
        "SELECT s.date, s.slot, s.category_id, c.name AS category_name, s.note,
                s.todo_id, t.title AS todo_title
         FROM time_slots s
         LEFT JOIN categories c ON c.id = s.category_id
         LEFT JOIN todos t ON t.id = s.todo_id
         WHERE s.date >= ? AND s.date <= date(?, '+6 days')
         ORDER BY s.date ASC, s.slot ASC",
    )
    .bind(&monday)
    .bind(&monday)
    .fetch_all(pool)
    .await?;

    let slots: Vec<WeekSlot> = rows
        .into_iter()
        .map(|row| WeekSlot {
            date: row.date,
            slot: row.slot,
            time: slot_label(row.slot),
            category_id: row.category_id,
            category_name: row.category_name,
            note: row.note,
            todo_id: row.todo_id,
            todo_title: row.todo_title,
        })
        .collect();

    // Summiert in Rust statt per GROUP BY, damit die Ordnung dieselbe ist wie
    // in `sumByCategory` (src/timeSlots.ts): absteigend nach Dauer, bei
    // Gleichstand nach Id.
    let mut totals: Vec<CategoryTotal> = Vec::new();
    for slot in &slots {
        match totals
            .iter_mut()
            .find(|t| t.category_id == slot.category_id)
        {
            Some(total) => total.slot_count += 1,
            None => totals.push(CategoryTotal {
                category_id: slot.category_id,
                category_name: slot.category_name.clone(),
                slot_count: 1,
                duration: String::new(),
            }),
        }
    }
    totals.sort_by(|a, b| {
        b.slot_count
            .cmp(&a.slot_count)
            .then_with(|| a.category_id.cmp(&b.category_id))
    });
    for total in &mut totals {
        total.duration = format_duration(total.slot_count);
    }

    let total_slots = count_to_i64(slots.len());
    Ok(WeekTime {
        monday,
        slots,
        totals,
        total_slots,
        total_duration: format_duration(total_slots),
    })
}

/// Bucht einen Lauf von Viertelstunden auf eine Kategorie.
///
/// `from_slot` einschliesslich, `to_slot` ausschliesslich -- 09:00 bis 10:00
/// sind also die Slots 36 bis 39. Bereits gebuchte Slots in diesem Bereich
/// werden ersetzt, alles ausserhalb bleibt unangetastet.
///
/// Die Notiz landet auf jedem Slot des Laufs. Das ist keine Verdopplung,
/// sondern das Speichermodell: eine Notiz gehoert dem Block, liegt physisch aber
/// am Slot, damit Teilen und Verschmelzen ohne Sonderfall auskommt (siehe
/// `normalizeNotes` in src/timeSlots.ts).
///
/// Der ganze Lauf geht in eine einzige Transaktion, so wie `replace_time_day_tx`
/// in lib.rs: ein Fehler in der Mitte laesst den Tag unveraendert.
///
/// `todo_id` ordnet den Lauf einer Aufgabe zu, und zwar jedem Slot -- dasselbe
/// Speichermodell wie bei der Notiz. Eine unbekannte Id und eine Aufgabe im
/// Papierkorb sind Anfragefehler (`resolve_bookable_todo`); eine erledigte
/// Aufgabe ist erlaubt, Zeit auf Erledigtes nachzutragen ist normal.
pub async fn book_time(
    pool: &Pool<Sqlite>,
    date: &str,
    from_slot: i64,
    to_slot: i64,
    category: &str,
    note: Option<&str>,
    todo_id: Option<i64>,
) -> Result<Booking, StoreError> {
    let date = check_date(date)?;
    if from_slot < 0 || to_slot > SLOTS_PER_DAY {
        return bad_request("Der Zeitraum liegt nicht innerhalb eines Tages.");
    }
    if to_slot <= from_slot {
        return bad_request(format!(
            "Das Ende {} muss nach dem Beginn {} liegen.",
            slot_label(to_slot),
            slot_label(from_slot)
        ));
    }
    let category = resolve_category(pool, category).await?;
    let note = note.unwrap_or_default().to_string();
    let todo_title = match todo_id {
        Some(id) => Some(resolve_bookable_todo(pool, id).await?),
        None => None,
    };

    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM time_slots WHERE date = ? AND slot >= ? AND slot < ?")
        .bind(&date)
        .bind(from_slot)
        .bind(to_slot)
        .execute(&mut *tx)
        .await?;
    for slot in from_slot..to_slot {
        sqlx::query(
            "INSERT INTO time_slots (date, slot, category_id, note, todo_id) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&date)
        .bind(slot)
        .bind(category.id)
        .bind(&note)
        .bind(todo_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let slot_count = to_slot - from_slot;
    Ok(Booking {
        date,
        from: slot_label(from_slot),
        to: slot_label(to_slot),
        slot_count,
        duration: format_duration(slot_count),
        category_id: category.id,
        category_name: category.name,
        note,
        todo_id,
        todo_title,
    })
}

/// Der Titel der Aufgabe, auf die gebucht werden soll. Eine unbekannte Id und
/// eine Aufgabe im Papierkorb sind Anfragefehler, die sagen, was stattdessen
/// geht -- der Aufrufer soll daraus lernen koennen, nicht nur scheitern.
async fn resolve_bookable_todo(pool: &Pool<Sqlite>, id: i64) -> Result<String, StoreError> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT title, deleted_at FROM todos WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await?;
    match row {
        Some((title, None)) => Ok(title),
        Some((title, Some(_))) => bad_request(format!(
            "Die Aufgabe {id} {} liegt im Papierkorb. Auf sie kann nicht gebucht werden, \
             solange sie nicht in der App wiederhergestellt ist; ohne \"todo_id\" wird ohne \
             Aufgabe gebucht.",
            quoted(&title)
        )),
        None => bad_request(format!(
            "Es gibt keine Aufgabe mit der Id {id}. \"list_todos\" nennt die vorhandenen \
             Aufgaben samt Id; ohne \"todo_id\" wird ohne Aufgabe gebucht."
        )),
    }
}

/// Muss dem echten Schema nach Migration 20 entsprechen -- insbesondere
/// `categories.name` mit `UNIQUE COLLATE NOCASE` und `time_slots` OHNE
/// Fremdschluessel auf die Kategorie. Ein Testschema, das vom echten
/// abweicht, ist der Grund, warum das ON DELETE CASCADE aus Migration 7
/// drei Reviews lang unbemerkt blieb.
///
/// Die einzige Kopie im Repository: sowohl dieses Testmodul als auch das
/// von `tools.rs` haengen hier dran, statt je ihr eigenes `CREATE TABLE`
/// mitzuschreiben -- zwei handgepflegte Kopien sind genau die Stelle, an der
/// eine Abweichung zwischen ihnen unbemerkt bleiben kann.
#[cfg(test)]
pub(crate) const SCHEMA: &[&str] = &[
    "CREATE TABLE categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        color TEXT NOT NULL DEFAULT '#a78bfa',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        time_kind TEXT NOT NULL DEFAULT 'internal',
        name_key TEXT
    );",
    "CREATE UNIQUE INDEX idx_categories_name_key ON categories(name_key);",
    "CREATE TABLE todos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        due_date TEXT DEFAULT NULL,
        category_id INTEGER DEFAULT NULL REFERENCES categories(id) ON DELETE SET NULL,
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'todo',
        description TEXT NOT NULL DEFAULT '',
        deleted_at TEXT DEFAULT NULL,
        board_order REAL NOT NULL DEFAULT 0,
        type TEXT NOT NULL DEFAULT 'task',
        completed_at TEXT DEFAULT NULL,
        recurrence TEXT DEFAULT NULL,
        recurrence_anchor INTEGER DEFAULT NULL
    );",
    "CREATE TABLE todo_tags (
        todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        PRIMARY KEY (todo_id, name)
    );",
    "CREATE INDEX idx_todo_tags_name ON todo_tags(name);",
    "CREATE TABLE time_slots (
        date TEXT NOT NULL,
        slot INTEGER NOT NULL,
        category_id INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        todo_id INTEGER DEFAULT NULL,
        PRIMARY KEY (date, slot)
    );",
    "CREATE INDEX idx_time_slots_todo_id ON time_slots(todo_id);",
    "CREATE TABLE time_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        target_slots_per_day INTEGER NOT NULL DEFAULT 32,
        show_weekend INTEGER NOT NULL DEFAULT 0
    );",
    "CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );",
];

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::SqlitePool;

    async fn setup() -> Pool<Sqlite> {
        let pool = SqlitePool::connect("sqlite::memory:")
            .await
            .expect("in-memory pool");
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .expect("enable foreign keys");
        for statement in SCHEMA {
            sqlx::query(statement)
                .execute(&pool)
                .await
                .expect("create schema");
        }
        pool
    }

    async fn category(pool: &Pool<Sqlite>, name: &str) -> i64 {
        sqlx::query_scalar::<_, i64>(
            "INSERT INTO categories (name, color, created_at)
             VALUES (?, '#111111', '2026-01-01T00:00:00.000Z') RETURNING id",
        )
        .bind(name)
        .fetch_one(pool)
        .await
        .expect("insert category")
    }

    fn expect_request_error(error: StoreError, needle: &str) -> String {
        match error {
            StoreError::Request(message) => {
                assert!(
                    message.contains(needle),
                    "message should name the problem, got: {message}"
                );
                message
            }
            StoreError::Db(e) => panic!("expected a request error, got a database error: {e}"),
        }
    }

    // --- completed_at -------------------------------------------------------

    /// Legt eine Aufgabe direkt per SQL an, mit Status und Zeitpunkt nach Wahl.
    async fn todo_in_state(pool: &Pool<Sqlite>, status: &str, completed_at: Option<&str>) -> i64 {
        sqlx::query_scalar::<_, i64>(
            "INSERT INTO todos (title, done, status, created_at, completed_at)
             VALUES ('Fall', ?, ?, '2026-11-01T10:00:00.000Z', ?) RETURNING id",
        )
        .bind(i64::from(status == STATUS_DONE))
        .bind(status)
        .bind(completed_at)
        .fetch_one(pool)
        .await
        .expect("insert todo")
    }

    #[derive(serde::Deserialize)]
    struct CompletedCase {
        before: String,
        before_completed_at: Option<String>,
        after: String,
        expected: Option<String>,
    }

    /// Dieselbe Tabelle prueft `nextCompletedAt` in src/types.test.ts. Hier
    /// laeuft sie durch `update_todo` und damit durch den CASE-Ausdruck aus
    /// `completed_at.sql` in einer echten SQLite -- denselben, den auch
    /// src/todoStoreSql.ts einbettet.
    #[tokio::test]
    async fn update_todo_follows_the_completed_cases() {
        let pool = setup().await;
        let cases: Vec<CompletedCase> =
            serde_json::from_str(include_str!("../completed_cases.json")).expect("cases");
        let today: String = sqlx::query_scalar("SELECT strftime('%Y-%m-%d','now')")
            .fetch_one(&pool)
            .await
            .expect("today");
        for case in cases {
            let id = todo_in_state(&pool, &case.before, case.before_completed_at.as_deref()).await;
            let updated = update_todo(
                &pool,
                id,
                TodoUpdate {
                    status: Some(case.after.clone()),
                    ..TodoUpdate::default()
                },
            )
            .await
            .expect("update");
            let label = format!(
                "{} ({:?}) -> {}",
                case.before, case.before_completed_at, case.after
            );
            match case.expected.as_deref() {
                Some("now") => {
                    let at = updated.completed_at.expect(&label);
                    assert!(at.starts_with(&today), "{label}: {at}");
                    assert!(at.ends_with('Z') && at.len() == 24, "{label}: {at}");
                }
                Some("unchanged") => {
                    assert_eq!(updated.completed_at, case.before_completed_at, "{label}");
                }
                None => assert_eq!(updated.completed_at, None, "{label}"),
                Some(other) => panic!("unbekannte Erwartung {other}"),
            }
            assert_eq!(updated.done, case.after == STATUS_DONE, "{label}");
        }
    }

    #[tokio::test]
    async fn update_todo_without_status_leaves_completed_at_alone() {
        let pool = setup().await;
        let id = todo_in_state(&pool, "done", Some("2026-11-02T08:15:00.000Z")).await;
        let updated = update_todo(
            &pool,
            id,
            TodoUpdate {
                title: Some("Neu".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");
        assert_eq!(updated.completed_at.as_deref(), Some("2026-11-02T08:15:00.000Z"));
    }

    #[tokio::test]
    async fn new_todos_have_no_completed_at() {
        let pool = setup().await;
        let todo = add_todo(&pool, "neu", None, None, None, None)
            .await
            .expect("add");
        assert_eq!(todo.completed_at, None);
    }

    #[test]
    fn completed_at_assignment_drops_the_comment_and_fills_the_placeholders() {
        assert_eq!(
            completed_at_assignment(),
            "completed_at = CASE WHEN ? = 'done' THEN (CASE WHEN status = 'done' \
             THEN completed_at ELSE strftime('%Y-%m-%dT%H:%M:%fZ','now') END) ELSE NULL END"
        );
    }

    /// Mittags UTC, damit der lokale Kalendertag in jeder Zeitzone zwischen
    /// UTC-11 und UTC+11 derselbe ist.
    async fn completed_on(pool: &Pool<Sqlite>, day: &str) -> i64 {
        todo_in_state(pool, "done", Some(&format!("{day}T12:00:00.000Z"))).await
    }

    fn completed(since: Option<&'static str>, until: Option<&'static str>) -> CompletedRange<'static> {
        CompletedRange { since, until }
    }

    #[tokio::test]
    async fn list_todos_filters_by_completed_range_inclusively() {
        let pool = setup().await;
        let before = completed_on(&pool, "2026-11-23").await;
        let monday = completed_on(&pool, "2026-11-24").await;
        let friday = completed_on(&pool, "2026-11-28").await;
        let after = completed_on(&pool, "2026-11-29").await;
        // Erledigt vor Migration 17 und offen: beide ohne Zeitpunkt.
        let legacy = todo_in_state(&pool, "done", None).await;
        let open = todo_in_state(&pool, "todo", None).await;

        let ids = |todos: Vec<Todo>| {
            let mut ids: Vec<i64> = todos.into_iter().map(|t| t.id).collect();
            ids.sort_unstable();
            ids
        };

        let week = list_todos_filtered(
            &pool,
            None,
            None,
            None,
            completed(Some("2026-11-24"), Some("2026-11-28")),
        )
        .await
        .expect("list");
        assert_eq!(ids(week), vec![monday, friday]);

        let since = list_todos_filtered(&pool, None, None, None, completed(Some("2026-11-28"), None))
            .await
            .expect("list");
        assert_eq!(ids(since), vec![friday, after]);

        let until = list_todos_filtered(&pool, None, None, None, completed(None, Some("2026-11-23")))
            .await
            .expect("list");
        assert_eq!(ids(until), vec![before]);

        let all = list_todos_filtered(&pool, None, None, None, CompletedRange::default())
            .await
            .expect("list");
        assert_eq!(ids(all), vec![before, monday, friday, after, legacy, open]);
    }

    #[tokio::test]
    async fn list_todos_rejects_a_broken_completed_date() {
        let pool = setup().await;
        let error = list_todos_filtered(&pool, None, None, None, completed(Some("30.11.2026"), None))
            .await
            .expect_err("broken date");
        let message = expect_request_error(error, "completed_since");
        assert!(message.contains("YYYY-MM-DD"), "{message}");

        let error = list_todos_filtered(&pool, None, None, None, completed(None, Some("2026-02-30")))
            .await
            .expect_err("impossible date");
        expect_request_error(error, "completed_until");
    }

    #[tokio::test]
    async fn list_todos_rejects_an_inverted_completed_range() {
        let pool = setup().await;
        let error = list_todos_filtered(
            &pool,
            None,
            None,
            None,
            completed(Some("2026-11-30"), Some("2026-11-01")),
        )
        .await
        .expect_err("inverted range");
        expect_request_error(error, "liegt nach");
    }

    #[tokio::test]
    async fn list_todos_returns_completed_at() {
        let pool = setup().await;
        completed_on(&pool, "2026-11-24").await;
        let todos = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(todos[0].completed_at.as_deref(), Some("2026-11-24T12:00:00.000Z"));
    }

    // --- list_todos ---------------------------------------------------------

    #[tokio::test]
    async fn list_todos_without_a_filter_returns_everything_newest_first() {
        let pool = setup().await;
        for title in ["erste", "zweite", "dritte"] {
            add_todo(&pool, title, None, None, None, None)
                .await
                .expect("add todo");
        }

        let todos = list_todos(&pool, None, None, None).await.expect("list");

        // Gleiche Ordnung wie `listTodos` in src/todoStoreSql.ts:
        // ORDER BY created_at DESC, id DESC. Innerhalb derselben Millisekunde
        // entscheidet die Id, darum ist das hier stabil.
        assert_eq!(
            todos.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(),
            vec!["dritte", "zweite", "erste"]
        );
    }

    #[tokio::test]
    async fn list_todos_filters_by_status() {
        let pool = setup().await;
        let offen = add_todo(&pool, "offen", None, None, None, None)
            .await
            .expect("add");
        let fertig = add_todo(&pool, "fertig", None, None, None, None)
            .await
            .expect("add");
        update_todo(
            &pool,
            fertig.id,
            TodoUpdate {
                status: Some("done".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");

        let done = list_todos(&pool, Some("done"), None, None)
            .await
            .expect("list");
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].id, fertig.id);

        let todo = list_todos(&pool, Some("todo"), None, None)
            .await
            .expect("list");
        assert_eq!(todo.len(), 1);
        assert_eq!(todo[0].id, offen.id);
    }

    #[tokio::test]
    async fn list_todos_filters_by_category_name_case_insensitively() {
        let pool = setup().await;
        category(&pool, "Kundenprojekt").await;
        add_todo(&pool, "mit", None, Some("Kundenprojekt"), None, None)
            .await
            .expect("add");
        add_todo(&pool, "ohne", None, None, None, None)
            .await
            .expect("add");

        let found = list_todos(&pool, None, Some("  kundenPROJEKT "), None)
            .await
            .expect("list");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "mit");
        assert_eq!(found[0].category_name.as_deref(), Some("Kundenprojekt"));
    }

    #[tokio::test]
    async fn list_todos_filters_by_a_due_date_cutoff() {
        let pool = setup().await;
        add_todo(&pool, "frueh", Some("2026-09-01"), None, None, None)
            .await
            .expect("add");
        add_todo(&pool, "genau", Some("2026-09-10"), None, None, None)
            .await
            .expect("add");
        add_todo(&pool, "spaet", Some("2026-09-20"), None, None, None)
            .await
            .expect("add");
        add_todo(&pool, "ohne", None, None, None, None)
            .await
            .expect("add");

        let found = list_todos(&pool, None, None, Some("2026-09-10"))
            .await
            .expect("list");

        // `due_before` ist ausschliesslich, und ein Todo ohne Faelligkeit ist
        // vor keinem Datum faellig.
        assert_eq!(
            found.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(),
            vec!["frueh"]
        );
    }

    #[tokio::test]
    async fn list_todos_rejects_an_unknown_category_and_an_invalid_status_or_date() {
        let pool = setup().await;

        expect_request_error(
            list_todos(&pool, None, Some("Gibtsnicht"), None)
                .await
                .expect_err("unknown category"),
            "Gibtsnicht",
        );
        expect_request_error(
            list_todos(&pool, Some("erledigt"), None, None)
                .await
                .expect_err("bad status"),
            "erledigt",
        );
        expect_request_error(
            list_todos(&pool, None, None, Some("10.09.2026"))
                .await
                .expect_err("bad date"),
            "10.09.2026",
        );
    }

    // --- add_todo -----------------------------------------------------------

    #[tokio::test]
    async fn add_todo_inserts_and_returns_the_row_with_defaults() {
        let pool = setup().await;

        let todo = add_todo(&pool, "  Einkaufen  ", None, None, None, None)
            .await
            .expect("add");

        assert_eq!(todo.title, "Einkaufen");
        assert_eq!(todo.status, "todo");
        assert!(!todo.done);
        assert_eq!(todo.due_date, None);
        assert_eq!(todo.category_id, None);
        assert!(
            todo.created_at.starts_with("20") && todo.created_at.ends_with('Z'),
            "created_at should be an ISO timestamp, got {}",
            todo.created_at
        );

        let stored = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].id, todo.id);
    }

    #[tokio::test]
    async fn add_todo_stores_the_given_due_date_and_category() {
        let pool = setup().await;
        let id = category(&pool, "Kundenprojekt").await;

        let todo = add_todo(
            &pool,
            "Angebot",
            Some("2026-09-30"),
            Some("kundenprojekt"),
            None,
            None,
        )
        .await
        .expect("add");

        assert_eq!(todo.due_date.as_deref(), Some("2026-09-30"));
        assert_eq!(todo.category_id, Some(id));
        assert_eq!(todo.category_color.as_deref(), Some("#111111"));
    }

    #[tokio::test]
    async fn add_todo_with_an_unknown_category_errors_and_inserts_nothing() {
        let pool = setup().await;

        let error = add_todo(&pool, "Angebot", None, Some("Gibtsnicht"), None, None)
            .await
            .expect_err("unknown category");
        expect_request_error(error, "Gibtsnicht");

        assert!(
            list_todos(&pool, None, None, None)
                .await
                .expect("list")
                .is_empty()
        );
        // Eine Kategorie darf dabei auch nicht stillschweigend entstehen.
        assert!(list_categories(&pool).await.expect("list").is_empty());
    }

    #[tokio::test]
    async fn add_todo_rejects_an_empty_title_and_bad_values() {
        let pool = setup().await;

        expect_request_error(
            add_todo(&pool, "   ", None, None, None, None)
                .await
                .expect_err("empty title"),
            "Titel",
        );
        expect_request_error(
            add_todo(&pool, "Angebot", Some("morgen"), None, None, None)
                .await
                .expect_err("bad due date"),
            "morgen",
        );
        assert!(
            list_todos(&pool, None, None, None)
                .await
                .expect("list")
                .is_empty()
        );
    }

    // --- Beschreibung ---------------------------------------------------------

    #[tokio::test]
    async fn a_new_todo_has_an_empty_description_by_default() {
        let pool = setup().await;

        let todo = add_todo(&pool, "Ohne Text", None, None, None, None)
            .await
            .expect("add");

        assert_eq!(todo.description, "");
    }

    #[tokio::test]
    async fn a_description_survives_creation_and_listing() {
        let pool = setup().await;

        add_todo(&pool, "Mit Text", None, None, Some("Zeile eins\nZeile zwei"), None)
            .await
            .expect("add");

        let todos = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(todos[0].description, "Zeile eins\nZeile zwei");
    }

    #[tokio::test]
    async fn update_sets_and_clears_the_description() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Titel", None, None, Some("alt"), None)
            .await
            .expect("add");

        let updated = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                description: Some(Some("neu".to_string())),
                ..Default::default()
            },
        )
        .await
        .expect("update");
        assert_eq!(updated.description, "neu");

        let cleared = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                description: Some(None),
                ..Default::default()
            },
        )
        .await
        .expect("update");
        assert_eq!(cleared.description, "");
    }

    #[tokio::test]
    async fn an_omitted_description_stays_untouched() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Titel", None, None, Some("bleibt"), None)
            .await
            .expect("add");

        let updated = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                title: Some("Neuer Titel".to_string()),
                ..Default::default()
            },
        )
        .await
        .expect("update");

        assert_eq!(updated.description, "bleibt");
        assert_eq!(updated.title, "Neuer Titel");
    }

    /// Deckt genau die Falle ab, vor der der Auftrag warnt: Titel und
    /// Beschreibung stehen in `assignments` und den `bind`-Aufrufen an
    /// benachbarten Stellen, und ein vertauschtes Paar wuerde hier auffallen,
    /// wo ein Test je Feld es nicht taete.
    #[tokio::test]
    async fn updating_title_and_description_together_lands_in_the_right_columns() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Alter Titel", None, None, Some("alte Beschreibung"), None)
            .await
            .expect("add");

        let updated = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                title: Some("Neuer Titel".to_string()),
                description: Some(Some("neue Beschreibung".to_string())),
                ..Default::default()
            },
        )
        .await
        .expect("update");

        assert_eq!(updated.title, "Neuer Titel");
        assert_eq!(updated.description, "neue Beschreibung");
    }

    // --- update_todo --------------------------------------------------------

    #[tokio::test]
    async fn update_todo_changes_only_the_fields_that_were_given() {
        let pool = setup().await;
        category(&pool, "Kundenprojekt").await;
        let todo = add_todo(
            &pool,
            "Angebot",
            Some("2026-09-30"),
            Some("Kundenprojekt"),
            None,
            None,
        )
        .await
        .expect("add");

        let updated = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                title: Some("Angebot v2".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");

        assert_eq!(updated.title, "Angebot v2");
        assert_eq!(updated.due_date.as_deref(), Some("2026-09-30"));
        assert_eq!(updated.category_id, todo.category_id);
        assert_eq!(updated.status, "todo");
    }

    #[tokio::test]
    async fn update_todo_keeps_done_in_step_with_status() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Angebot", None, None, None, None)
            .await
            .expect("add");

        let done = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                status: Some("done".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");
        assert!(done.done, "status done must set the done column");

        let back = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                status: Some("in_progress".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");
        assert!(!back.done, "leaving done must clear the done column");
    }

    #[tokio::test]
    async fn update_todo_accepts_waiting_as_an_open_status() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Rueckmeldung", None, None, None, None)
            .await
            .expect("add");

        let waiting = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                status: Some("waiting".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");
        assert_eq!(waiting.status, "waiting");
        assert!(!waiting.done, "waiting is not done");

        let listed = list_todos(&pool, Some("waiting"), None, None)
            .await
            .expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, todo.id);
    }

    #[tokio::test]
    async fn update_todo_can_clear_the_due_date_and_the_category() {
        let pool = setup().await;
        category(&pool, "Kundenprojekt").await;
        let todo = add_todo(
            &pool,
            "Angebot",
            Some("2026-09-30"),
            Some("Kundenprojekt"),
            None,
            None,
        )
        .await
        .expect("add");

        let cleared = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                due_date: Some(None),
                category: Some(None),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("update");

        assert_eq!(cleared.due_date, None);
        assert_eq!(cleared.category_id, None);
        assert_eq!(cleared.category_name, None);
    }

    #[tokio::test]
    async fn update_todo_without_any_field_is_an_error() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Angebot", None, None, None, None)
            .await
            .expect("add");

        expect_request_error(
            update_todo(&pool, todo.id, TodoUpdate::default())
                .await
                .expect_err("nothing to change"),
            "kein",
        );
    }

    #[tokio::test]
    async fn update_todo_with_an_unknown_id_errors() {
        let pool = setup().await;

        expect_request_error(
            update_todo(
                &pool,
                4711,
                TodoUpdate {
                    title: Some("egal".into()),
                    ..TodoUpdate::default()
                },
            )
            .await
            .expect_err("unknown id"),
            "4711",
        );
        expect_request_error(
            update_todo(
                &pool,
                -1,
                TodoUpdate {
                    title: Some("egal".into()),
                    ..TodoUpdate::default()
                },
            )
            .await
            .expect_err("negative id"),
            "-1",
        );
    }

    #[tokio::test]
    async fn update_todo_with_an_unknown_category_errors_and_changes_nothing() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Angebot", None, None, None, None)
            .await
            .expect("add");

        expect_request_error(
            update_todo(
                &pool,
                todo.id,
                TodoUpdate {
                    title: Some("Angebot v2".into()),
                    category: Some(Some("Gibtsnicht".into())),
                    ..TodoUpdate::default()
                },
            )
            .await
            .expect_err("unknown category"),
            "Gibtsnicht",
        );

        let stored = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(stored[0].title, "Angebot");
    }

    // --- delete_todo --------------------------------------------------------

    #[tokio::test]
    async fn delete_todo_removes_the_row() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Angebot", None, None, None, None)
            .await
            .expect("add");

        let deleted = delete_todo(&pool, todo.id).await.expect("delete");
        assert_eq!(deleted.id, todo.id);
        assert!(
            list_todos(&pool, None, None, None)
                .await
                .expect("list")
                .is_empty()
        );
    }

    #[tokio::test]
    async fn delete_todo_with_an_unknown_id_errors() {
        let pool = setup().await;

        expect_request_error(
            delete_todo(&pool, 4711).await.expect_err("unknown id"),
            "4711",
        );
    }

    // --- list_categories ----------------------------------------------------

    #[tokio::test]
    async fn list_categories_sorts_them_the_way_the_app_does() {
        let pool = setup().await;
        // Genau das Beispiel aus dem Doc-Kommentar von `compareCategoryNames`
        // in src/types.ts: erwartet wird "ärzte, Ärzte, foo#, Sport, xxx".
        for name in ["xxx", "Sport", "Ärzte", "foo#", "ärzte"] {
            category(&pool, name).await;
        }

        let names: Vec<String> = list_categories(&pool)
            .await
            .expect("list")
            .into_iter()
            .map(|c| c.name)
            .collect();

        assert_eq!(names, vec!["ärzte", "Ärzte", "foo#", "Sport", "xxx"]);
    }

    /// Haelt fest, wie weit die Rust-Sortierung mit der JavaScript-Kollation
    /// mitgeht -- und wo nicht.
    ///
    /// Die Erwartung stammt nicht aus dem Kopf, sondern aus dem echten
    /// `compareCategoryNames`:
    ///
    /// ```text
    /// node -e 'const k=n=>n.trim().toLocaleLowerCase("de");
    ///   const c=(a,b)=>k(a).localeCompare(k(b),"de")||a.localeCompare(b,"de");
    ///   console.log([…].sort(c))'
    /// ```
    ///
    /// Umlaute stehen bei ihrem Grundbuchstaben, ß bei "ss", "Cafe" vor
    /// "Café", "Strasse" vor "Straße" -- und ein Akzent faellt auch dann weg,
    /// wenn er im ersten Buchstaben steckt und keine spaetere Vergleichsstufe
    /// mehr rettet.
    ///
    /// Die beiden bekannten Abweichungen stehen daneben, jede mit einem
    /// eigenen Block: der unzerlegbare Buchstabe ausserhalb der Faltliste und
    /// die Satzzeichen gegen die Ziffern. Die Begruendung fuer beide steht an
    /// `compare_category_names`.
    #[test]
    fn the_sort_matches_the_javascript_collation_except_for_punctuation() {
        let mut names = vec![
            "Öl", "Zebra", "Apfel", "über", "ßeta", "Straße", "Strasse", "Café", "Cafe",
        ];
        names.sort_by(|a, b| compare_category_names(a, b));
        assert_eq!(
            names,
            vec![
                "Apfel", "Cafe", "Café", "Öl", "ßeta", "Strasse", "Straße", "über", "Zebra"
            ],
            "same order as compareCategoryNames in src/types.ts"
        );

        // Der Akzent im ersten Buchstaben: hier entscheidet allein der
        // gefaltete Schluessel, keine spaetere Stufe faengt es auf.
        let mut accents = vec!["Fisch", "Émile", "Papier", "Øre", "Beta", "Åke"];
        accents.sort_by(|a, b| compare_category_names(a, b));
        assert_eq!(
            accents,
            vec!["Åke", "Beta", "Émile", "Fisch", "Øre", "Papier"],
            "same order as compareCategoryNames in src/types.ts"
        );

        // Nicht gefaltet, weil NFD ihn nicht zerlegt und er nicht in der Liste
        // steht: er sortiert ans Ende statt zu "d". Bekannt und beabsichtigt.
        let mut unfolded = vec!["Fisch", "Đjango", "Apfel"];
        unfolded.sort_by(|a, b| compare_category_names(a, b));
        assert_eq!(
            unfolded,
            vec!["Apfel", "Fisch", "Đjango"],
            "known divergence: JavaScript sorts \"Đjango\" at \"d\""
        );

        let mut agrees = vec!["2fa", "#tag", "Apfel"];
        agrees.sort_by(|a, b| compare_category_names(a, b));
        assert_eq!(
            agrees,
            vec!["#tag", "2fa", "Apfel"],
            "the lower punctuation still sorts ahead of the digits, as ICU does"
        );

        let mut mixed = vec!["_intern", "2fa", "Apfel"];
        mixed.sort_by(|a, b| compare_category_names(a, b));
        assert_eq!(
            mixed,
            vec!["2fa", "_intern", "Apfel"],
            "known divergence: JavaScript puts \"_intern\" first"
        );
    }

    #[tokio::test]
    async fn list_categories_returns_name_color_and_id() {
        let pool = setup().await;
        let id = category(&pool, "Kundenprojekt").await;

        let categories = list_categories(&pool).await.expect("list");
        assert_eq!(categories.len(), 1);
        assert_eq!(categories[0].id, id);
        assert_eq!(categories[0].name, "Kundenprojekt");
        assert_eq!(categories[0].color, "#111111");
    }

    #[tokio::test]
    async fn list_categories_returns_the_time_kind() {
        let pool = setup().await;
        category(&pool, "Pause").await;
        sqlx::query("UPDATE categories SET time_kind = 'none'")
            .execute(&pool)
            .await
            .expect("set time kind");

        let categories = list_categories(&pool).await.expect("list");
        assert_eq!(categories[0].time_kind, "none");
    }

    #[tokio::test]
    async fn a_category_without_a_stated_time_kind_is_internal() {
        let pool = setup().await;
        category(&pool, "Kundenprojekt").await;

        let categories = list_categories(&pool).await.expect("list");
        assert_eq!(categories[0].time_kind, "internal");
    }

    // --- week_time ----------------------------------------------------------

    #[tokio::test]
    async fn week_time_returns_the_slots_of_the_week_plus_per_category_totals() {
        let pool = setup().await;
        let kunde = category(&pool, "Kundenprojekt").await;
        let intern = category(&pool, "Intern").await;

        // Montag 2026-09-07 bis Sonntag 2026-09-13.
        book_time(&pool, "2026-09-07", 36, 40, "Kundenprojekt", Some("Sprint"), None)
            .await
            .expect("book");
        book_time(&pool, "2026-09-08", 36, 38, "Intern", None, None)
            .await
            .expect("book");
        // Ausserhalb der Woche und darf nicht auftauchen.
        book_time(&pool, "2026-09-14", 36, 44, "Intern", None, None)
            .await
            .expect("book");

        let week = week_time(&pool, "2026-09-07").await.expect("week");

        assert_eq!(week.monday, "2026-09-07");
        assert_eq!(week.slots.len(), 6);
        assert_eq!(week.slots[0].date, "2026-09-07");
        assert_eq!(week.slots[0].slot, 36);
        assert_eq!(week.slots[0].time, "09:00");
        assert_eq!(week.slots[0].category_id, kunde);
        assert_eq!(
            week.slots[0].category_name.as_deref(),
            Some("Kundenprojekt")
        );
        assert_eq!(week.slots[0].note, "Sprint");

        // Absteigend nach Dauer, wie `sumByCategory` in src/timeSlots.ts.
        assert_eq!(week.totals.len(), 2);
        assert_eq!(week.totals[0].category_id, kunde);
        assert_eq!(week.totals[0].slot_count, 4);
        assert_eq!(week.totals[0].duration, "1:00");
        assert_eq!(week.totals[1].category_id, intern);
        assert_eq!(week.totals[1].slot_count, 2);
        assert_eq!(week.totals[1].duration, "0:30");
        assert_eq!(week.total_slots, 6);
    }

    #[tokio::test]
    async fn week_time_normalises_any_day_to_its_monday() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        book_time(&pool, "2026-09-07", 36, 37, "Intern", None, None)
            .await
            .expect("book");

        // Sonntag 2026-09-13 gehoert zu der Woche, die am 07.09. begann --
        // dieselbe Regel wie `startOfWeek` in src/timeSlots.ts.
        for day in ["2026-09-07", "2026-09-10", "2026-09-13"] {
            let week = week_time(&pool, day).await.expect("week");
            assert_eq!(week.monday, "2026-09-07", "{day} belongs to that week");
            assert_eq!(week.slots.len(), 1);
        }
    }

    #[tokio::test]
    async fn week_time_labels_a_deleted_category_as_unknown() {
        let pool = setup().await;
        let id = category(&pool, "Intern").await;
        book_time(&pool, "2026-09-07", 36, 37, "Intern", None, None)
            .await
            .expect("book");
        sqlx::query("DELETE FROM categories WHERE id = ?")
            .bind(id)
            .execute(&pool)
            .await
            .expect("delete category");

        // Die Buchung ueberlebt ihre Kategorie -- time_slots hat bewusst keinen
        // Fremdschluessel. Die Wochenansicht nennt sie "Geloeschte Kategorie".
        let week = week_time(&pool, "2026-09-07").await.expect("week");
        assert_eq!(week.slots.len(), 1);
        assert_eq!(week.slots[0].category_id, id);
        assert_eq!(week.slots[0].category_name, None);
        assert_eq!(week.totals[0].category_name, None);
    }

    #[tokio::test]
    async fn week_time_rejects_a_date_that_is_not_a_date() {
        let pool = setup().await;

        expect_request_error(
            week_time(&pool, "07.09.2026").await.expect_err("bad date"),
            "07.09.2026",
        );
        expect_request_error(
            week_time(&pool, "2026-02-30")
                .await
                .expect_err("no such day"),
            "2026-02-30",
        );
    }

    // --- book_time mit Aufgabe ---------------------------------------------

    async fn todo_row(pool: &Pool<Sqlite>, title: &str, deleted: bool) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, deleted_at)
             VALUES (?, '2026-01-01T00:00:00.000Z', ?) RETURNING id",
        )
        .bind(title)
        .bind(if deleted { Some("2026-01-02T00:00:00.000Z") } else { None })
        .fetch_one(pool)
        .await
        .expect("insert todo")
    }

    #[tokio::test]
    async fn book_time_writes_the_todo_on_each_slot_and_names_it() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        let todo = todo_row(&pool, "Login reparieren", false).await;

        let booking = book_time(&pool, "2026-09-07", 36, 38, "Intern", None, Some(todo))
            .await
            .expect("book");

        assert_eq!(booking.todo_id, Some(todo));
        assert_eq!(booking.todo_title.as_deref(), Some("Login reparieren"));
        let stored: Vec<Option<i64>> =
            sqlx::query_scalar("SELECT todo_id FROM time_slots WHERE date = ? ORDER BY slot")
                .bind("2026-09-07")
                .fetch_all(&pool)
                .await
                .expect("read slots");
        assert_eq!(stored, vec![Some(todo), Some(todo)]);
    }

    #[tokio::test]
    async fn book_time_without_a_todo_books_without_one() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        let booking = book_time(&pool, "2026-09-07", 36, 37, "Intern", None, None)
            .await
            .expect("book");
        assert_eq!(booking.todo_id, None);
        assert_eq!(booking.todo_title, None);
    }

    #[tokio::test]
    async fn book_time_refuses_an_unknown_todo_and_writes_nothing() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        let message = expect_request_error(
            book_time(&pool, "2026-09-07", 36, 40, "Intern", None, Some(4711))
                .await
                .expect_err("unknown todo"),
            "4711",
        );
        assert!(message.contains("list_todos"), "names the way out: {message}");
        let count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM time_slots")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn book_time_refuses_a_todo_in_the_trash() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        let todo = todo_row(&pool, "Altlast", true).await;
        let message = expect_request_error(
            book_time(&pool, "2026-09-07", 36, 40, "Intern", None, Some(todo))
                .await
                .expect_err("trash"),
            "Papierkorb",
        );
        assert!(message.contains("Altlast"), "names the todo: {message}");
    }

    #[tokio::test]
    async fn book_time_accepts_a_done_todo() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        let todo = todo_row(&pool, "Erledigt", false).await;
        sqlx::query("UPDATE todos SET status = 'done', done = 1 WHERE id = ?")
            .bind(todo)
            .execute(&pool)
            .await
            .expect("mark done");
        book_time(&pool, "2026-09-07", 36, 37, "Intern", None, Some(todo))
            .await
            .expect("booking time on a done todo is fine");
    }

    #[tokio::test]
    async fn week_time_names_the_todo_of_each_slot_even_in_the_trash_or_gone() {
        let pool = setup().await;
        category(&pool, "Intern").await;
        let live = todo_row(&pool, "Lebt", false).await;
        let trashed = todo_row(&pool, "Papierkorb", false).await;
        let purged = todo_row(&pool, "Weg", false).await;
        book_time(&pool, "2026-09-07", 36, 37, "Intern", None, Some(live))
            .await
            .expect("book");
        book_time(&pool, "2026-09-07", 37, 38, "Intern", None, Some(trashed))
            .await
            .expect("book");
        book_time(&pool, "2026-09-07", 38, 39, "Intern", None, Some(purged))
            .await
            .expect("book");
        book_time(&pool, "2026-09-07", 39, 40, "Intern", None, None)
            .await
            .expect("book");
        delete_todo(&pool, trashed).await.expect("to the trash");
        // Endgueltig loeschen: die Buchung bleibt, nur der Titel ist weg.
        sqlx::query("DELETE FROM todos WHERE id = ?")
            .bind(purged)
            .execute(&pool)
            .await
            .expect("purge");

        let week = week_time(&pool, "2026-09-07").await.expect("week");
        let todos: Vec<(Option<i64>, Option<&str>)> = week
            .slots
            .iter()
            .map(|s| (s.todo_id, s.todo_title.as_deref()))
            .collect();
        assert_eq!(
            todos,
            vec![
                (Some(live), Some("Lebt")),
                (Some(trashed), Some("Papierkorb")),
                (Some(purged), None),
                (None, None),
            ]
        );
    }

    #[tokio::test]
    async fn schema_has_the_todo_id_index_of_migration_18() {
        let pool = setup().await;
        let index: Option<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_time_slots_todo_id'",
        )
        .fetch_optional(&pool)
        .await
        .expect("read schema");
        assert!(index.is_some());
    }

    // --- book_time ----------------------------------------------------------

    #[tokio::test]
    async fn book_time_writes_a_run_of_slots_with_the_note_on_each() {
        let pool = setup().await;
        let id = category(&pool, "Kundenprojekt").await;

        let booking = book_time(&pool, "2026-09-07", 36, 40, "Kundenprojekt", Some("Sprint"), None)
            .await
            .expect("book");

        assert_eq!(booking.date, "2026-09-07");
        assert_eq!(booking.from, "09:00");
        assert_eq!(booking.to, "10:00");
        assert_eq!(booking.slot_count, 4);
        assert_eq!(booking.duration, "1:00");
        assert_eq!(booking.category_id, id);
        assert_eq!(booking.category_name, "Kundenprojekt");

        // Die Notiz liegt physisch an jedem Slot des Blocks, so wie es
        // `normalizeNotes` in src/timeSlots.ts herstellt.
        let rows = sqlx::query_as::<_, (i64, i64, String)>(
            "SELECT slot, category_id, note FROM time_slots WHERE date = ? ORDER BY slot",
        )
        .bind("2026-09-07")
        .fetch_all(&pool)
        .await
        .expect("select");
        assert_eq!(
            rows,
            vec![
                (36, id, "Sprint".to_string()),
                (37, id, "Sprint".to_string()),
                (38, id, "Sprint".to_string()),
                (39, id, "Sprint".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn book_time_replaces_slots_that_were_already_booked() {
        let pool = setup().await;
        let kunde = category(&pool, "Kundenprojekt").await;
        let intern = category(&pool, "Intern").await;

        book_time(&pool, "2026-09-07", 36, 44, "Kundenprojekt", Some("Sprint"), None)
            .await
            .expect("book");
        book_time(&pool, "2026-09-07", 38, 40, "Intern", Some("Jour fixe"), None)
            .await
            .expect("rebook");

        let rows = sqlx::query_as::<_, (i64, i64, String)>(
            "SELECT slot, category_id, note FROM time_slots WHERE date = ? ORDER BY slot",
        )
        .bind("2026-09-07")
        .fetch_all(&pool)
        .await
        .expect("select");
        assert_eq!(
            rows,
            vec![
                (36, kunde, "Sprint".to_string()),
                (37, kunde, "Sprint".to_string()),
                (38, intern, "Jour fixe".to_string()),
                (39, intern, "Jour fixe".to_string()),
                (40, kunde, "Sprint".to_string()),
                (41, kunde, "Sprint".to_string()),
                (42, kunde, "Sprint".to_string()),
                (43, kunde, "Sprint".to_string()),
            ],
            "only the booked range may change"
        );
    }

    #[tokio::test]
    async fn book_time_with_an_unknown_category_errors_and_writes_nothing() {
        let pool = setup().await;

        expect_request_error(
            book_time(&pool, "2026-09-07", 36, 40, "Gibtsnicht", None, None)
                .await
                .expect_err("unknown category"),
            "Gibtsnicht",
        );

        let count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM time_slots")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0);
        assert!(list_categories(&pool).await.expect("list").is_empty());
    }

    #[tokio::test]
    async fn book_time_rejects_an_empty_or_backwards_range_and_a_bad_date() {
        let pool = setup().await;
        category(&pool, "Intern").await;

        expect_request_error(
            book_time(&pool, "2026-09-07", 40, 36, "Intern", None, None)
                .await
                .expect_err("backwards"),
            "10:00",
        );
        expect_request_error(
            book_time(&pool, "2026-09-07", 36, 36, "Intern", None, None)
                .await
                .expect_err("empty"),
            "09:00",
        );
        expect_request_error(
            book_time(&pool, "2026-09-07", -1, 40, "Intern", None, None)
                .await
                .expect_err("out of range"),
            "Tages",
        );
        expect_request_error(
            book_time(&pool, "2026-09-07", 36, 97, "Intern", None, None)
                .await
                .expect_err("out of range"),
            "Tages",
        );
        expect_request_error(
            book_time(&pool, "07.09.2026", 36, 40, "Intern", None, None)
                .await
                .expect_err("bad date"),
            "07.09.2026",
        );

        let count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM time_slots")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0);
    }

    // --- Kategorie-Aufloesung ------------------------------------------------

    #[tokio::test]
    async fn a_category_name_resolves_by_the_frontends_key_rule() {
        let pool = setup().await;
        // NOCASE in SQLite faltet nur ASCII; "ärzte" muss trotzdem "Ärzte"
        // finden, weil `categoryNameKey` in src/types.ts unicode-korrekt
        // kleinschreibt.
        let id = category(&pool, "Ärzte").await;

        for given in ["Ärzte", "ärzte", "  ÄRZTE  "] {
            let found = resolve_category(&pool, given).await.expect("resolve");
            assert_eq!(found.id, id, "{given} should resolve");
        }
    }

    #[tokio::test]
    async fn a_decomposed_umlaut_resolves_to_its_composed_category() {
        let pool = setup().await;
        // "A" plus kombinierendes Trema sieht aus wie "\u{c4}", ist aber eine andere
        // Zeichenfolge. Ohne NFC-Normalisierung bekaeme der Aufrufer eine
        // Absage, in der der abgelehnte Name in der Liste der erlaubten steht
        // -- daraus laesst sich nichts lernen und der naechste Versuch waere
        // derselbe.
        let id = category(&pool, "\u{c4}rzte").await;

        let found = resolve_category(&pool, "A\u{308}rzte")
            .await
            .expect("decomposed name should resolve");
        assert_eq!(found.id, id);
    }

    #[tokio::test]
    async fn a_composed_name_resolves_a_category_stored_decomposed() {
        let pool = setup().await;
        // Die andere Richtung: die Datenbank kann den zerlegten Namen bereits
        // enthalten, angelegt bevor beim Schreiben normalisiert wurde.
        let id = category(&pool, "A\u{308}rzte").await;

        let found = resolve_category(&pool, "\u{c4}rzte")
            .await
            .expect("composed name should resolve");
        assert_eq!(found.id, id);
    }

    #[tokio::test]
    async fn an_unknown_category_name_is_a_request_error_naming_it() {
        let pool = setup().await;
        category(&pool, "Intern").await;

        let message = expect_request_error(
            resolve_category(&pool, "Kundenprojekt")
                .await
                .expect_err("unknown"),
            "Kundenprojekt",
        );
        // Die Meldung soll dem Modell weiterhelfen, nicht nur absagen.
        assert!(
            message.contains("Intern"),
            "the message should list what does exist: {message}"
        );
    }

    // --- Zitierte Werte in Absagen -------------------------------------------

    /// Der Anfragerumpf darf megabytegross sein, und jede dieser Absagen gibt
    /// den abgelehnten Wert zurueck. Ungekappt landete er in voller Laenge im
    /// Kontextfenster des Modells -- brauchbar bleibt die Meldung aber nur,
    /// wenn sie trotz Kappung sagt, um welches Feld es geht und was gegolten
    /// haette.
    #[tokio::test]
    async fn an_over_long_value_is_shortened_but_the_message_stays_useful() {
        let huge = "9".repeat(200_000);

        let status = check_status(&huge).expect_err("not a status");
        let message = status.to_string();
        assert!(message.chars().count() < 400, "got {} chars", message.chars().count());
        assert!(message.contains("gekuerzt"), "got: {message}");
        assert!(message.contains("kein Status"), "got: {message}");
        assert!(message.contains("in_progress"), "got: {message}");

        let date = check_date(&huge).expect_err("not a date");
        let message = date.to_string();
        assert!(message.chars().count() < 400);
        assert!(message.contains("gekuerzt"), "got: {message}");
        assert!(message.contains("YYYY-MM-DD"), "got: {message}");
    }

    /// Dieselbe Regel fuer den Kategorienamen -- die Stelle, an der die
    /// Ueberlegung ihren Anfang genommen hat.
    #[tokio::test]
    async fn an_over_long_category_name_is_shortened_in_the_rejection() {
        let pool = setup().await;
        category(&pool, "Intern").await;

        let error = resolve_category(&pool, &"z".repeat(200_000))
            .await
            .expect_err("unknown category");
        let message = error.to_string();

        assert!(message.chars().count() < 400, "got {} chars", message.chars().count());
        assert!(message.contains("gekuerzt"), "got: {message}");
        assert!(message.contains("Intern"), "got: {message}");
    }

    // --- Fehlerarten --------------------------------------------------------

    #[tokio::test]
    async fn a_database_failure_is_a_different_error_kind_than_a_bad_request() {
        // Ohne Schema schlaegt jede Abfrage in der Datenbank fehl. `tools.rs`
        // macht daraus einen Protokollfehler, waehrend StoreError::Request als
        // Tool-Fehler beim Aufrufer landet -- die Unterscheidung muss hier im
        // Typ stecken, sonst kann sie dort nicht getroffen werden.
        let pool = SqlitePool::connect("sqlite::memory:")
            .await
            .expect("in-memory pool");

        match list_todos(&pool, None, None, None).await {
            Err(StoreError::Db(_)) => {}
            other => panic!("expected a database error, got {other:?}"),
        }
    }

    // --- Papierkorb -----------------------------------------------------------

    #[tokio::test]
    async fn delete_todo_moves_a_todo_to_the_trash() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Weg damit", None, None, None, None)
            .await
            .expect("add");

        delete_todo(&pool, todo.id).await.expect("delete");

        let stamp: Option<(Option<String>,)> =
            sqlx::query_as("SELECT deleted_at FROM todos WHERE id = ?")
                .bind(todo.id)
                .fetch_optional(&pool)
                .await
                .expect("select");
        assert!(
            stamp.expect("row still there").0.is_some(),
            "the row must survive with a deleted_at stamp"
        );
    }

    /// Der 30-Tage-Papierkorb (`purgeDeletedBefore` in `src/db.ts`, Stichtag
    /// aus `src/trashRetention.ts`) vergleicht `deleted_at < cutoff` als
    /// reinen Textvergleich -- er traegt nur, weil `strftime('%Y-%m-%dT%H:%M:%fZ','now')`
    /// hier dieselbe Form schreibt wie `toISOString()` in JavaScript. Das ist
    /// schon einmal falsch gewesen: `datetime('now')` schrieb ein Leerzeichen
    /// statt `T`, was jeden Zeitstempel vom selben Tag als "aelter" sortierte.
    /// Dieser Test deckt beide SQL-Backends ab (die frontend-seitige
    /// SQLite-Anbindung in `src/todoStoreSql.ts` benutzt denselben Ausdruck),
    /// nicht nur den MCP-Store -- ihre eigenen Tests mocken den Tauri-SQL-Client
    /// und fuehren nie echtes SQL aus, koennen die Form also nicht pruefen.
    #[tokio::test]
    async fn the_deleted_at_stamp_compares_against_a_javascript_cutoff() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Weg damit", None, None, None, None)
            .await
            .expect("add");
        delete_todo(&pool, todo.id).await.expect("delete");

        let stamp: (String,) = sqlx::query_as("SELECT deleted_at FROM todos WHERE id = ?")
            .bind(todo.id)
            .fetch_one(&pool)
            .await
            .expect("select");
        let deleted_at = stamp.0;

        // Form von `toISOString()`: "YYYY-MM-DDTHH:MM:SS.sssZ", 24 Zeichen.
        assert_eq!(deleted_at.len(), 24, "got: {deleted_at}");
        assert_eq!(deleted_at.as_bytes()[10], b'T', "got: {deleted_at}");
        assert_eq!(deleted_at.as_bytes()[23], b'Z', "got: {deleted_at}");
        assert_eq!(deleted_at.as_bytes()[19], b'.', "got: {deleted_at}");

        // Und der Textvergleich muss auch tatsaechlich die richtige Richtung
        // treffen -- gegen einen Stichtag, der wortwoertlich in der Form
        // steht, die `toISOString()` in src/trashRetention.ts erzeugt, nicht
        // gegen einen von SQLite selbst berechneten. Wuerde `delete_todo`
        // wieder `datetime('now')` schreiben (Leerzeichen statt `T`), zoege
        // ein aus SQLite abgeleiteter Stichtag denselben Fehler mit -- der
        // Test bliebe gruen, obwohl der echte 30-Tage-Abgleich brechen wuerde.
        // Deshalb ein eigener, von Hand gesetzter Stempel und zwei feste
        // Literale als Stichtage.
        sqlx::query("UPDATE todos SET deleted_at = '2026-03-15T12:00:00.000Z' WHERE id = ?")
            .bind(todo.id)
            .execute(&pool)
            .await
            .expect("set literal stamp");

        let before: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM todos WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        )
        .bind("2026-03-15T11:00:00.000Z")
        .fetch_one(&pool)
        .await
        .expect("count");
        assert_eq!(before.0, 0, "a cutoff an hour before the stamp must keep the row");

        let after: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM todos WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        )
        .bind("2026-03-15T13:00:00.000Z")
        .fetch_one(&pool)
        .await
        .expect("count");
        assert_eq!(after.0, 1, "a cutoff an hour after the stamp must catch the row");
    }

    #[tokio::test]
    async fn list_todos_hides_the_trash() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Weg damit", None, None, None, None)
            .await
            .expect("add");
        delete_todo(&pool, todo.id).await.expect("delete");

        let todos = list_todos(&pool, None, None, None).await.expect("list");

        assert!(todos.is_empty(), "a todo in the trash must not be listed");
    }

    #[tokio::test]
    async fn update_todo_does_not_touch_a_todo_in_the_trash() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Weg damit", None, None, None, None)
            .await
            .expect("add");
        delete_todo(&pool, todo.id).await.expect("delete");

        let update = TodoUpdate {
            title: Some("Neuer Titel".to_string()),
            ..TodoUpdate::default()
        };
        let result = update_todo(&pool, todo.id, update).await;

        assert!(
            result.is_err(),
            "a todo in the trash must be unknown to update_todo"
        );

        // Der Fehler allein genuegt nicht: die Zeile darf sich auch nicht
        // still veraendert haben.
        let title: (String,) = sqlx::query_as("SELECT title FROM todos WHERE id = ?")
            .bind(todo.id)
            .fetch_one(&pool)
            .await
            .expect("row");
        assert_eq!(
            title.0, "Weg damit",
            "a rejected update must not have written anything"
        );
    }

    #[tokio::test]
    async fn a_todo_in_the_trash_is_unknown_to_writes() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Weg damit", None, None, None, None)
            .await
            .expect("add");
        delete_todo(&pool, todo.id).await.expect("delete");

        let again = delete_todo(&pool, todo.id).await;

        assert!(again.is_err(), "deleting twice must report an unknown id");
    }

    #[tokio::test]
    async fn add_todo_defaults_to_task() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Ohne Typ", None, None, None, None)
            .await
            .expect("add");
        assert_eq!(todo.r#type, "task");
    }

    #[tokio::test]
    async fn add_todo_takes_the_given_type() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Login kaputt", None, None, None, Some("bug"))
            .await
            .expect("add");
        assert_eq!(todo.r#type, "bug");
    }

    #[tokio::test]
    async fn add_todo_refuses_an_unknown_type() {
        let pool = setup().await;
        let error = add_todo(&pool, "Egal", None, None, None, Some("epic"))
            .await
            .expect_err("unknown type");
        let message = error.to_string();
        assert!(message.contains("epic"), "{message}");
        assert!(message.contains("bug, task, story"), "{message}");
    }

    #[tokio::test]
    async fn update_todo_changes_only_the_type() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Wird Story", None, None, None, None)
            .await
            .expect("add");
        let update = TodoUpdate {
            r#type: Some("story".to_string()),
            ..TodoUpdate::default()
        };
        let updated = update_todo(&pool, todo.id, update).await.expect("update");
        assert_eq!(updated.r#type, "story");
        assert_eq!(updated.title, "Wird Story");
    }

    /// Wacht ueber die Reihenfolge von `assignments` und den Bindungen in
    /// `update_todo`: beide Listen werden getrennt aufgebaut, und `type` sitzt
    /// in beiden zwischen `status` und `due_date`. Mit nur einem gesetzten
    /// Feld ist jede Reihenfolge richtig -- der Typ muss deshalb zusammen mit
    /// seinen Nachbarn ankommen. Die Spalte hat keinen CHECK-Constraint,
    /// SQLite nimmt also auch "high" als Typ klaglos an: eine vertauschte
    /// Bindung faellt nur hier auf. Nicht zu einem Einfeld-Test vereinfachen.
    #[tokio::test]
    async fn update_todo_changes_the_type_next_to_its_neighbours() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Wird Story", None, None, None, None)
            .await
            .expect("add");
        let update = TodoUpdate {
            status: Some("in_progress".to_string()),
            r#type: Some("story".to_string()),
            due_date: Some(Some("2026-10-01".to_string())),
            ..TodoUpdate::default()
        };
        let updated = update_todo(&pool, todo.id, update).await.expect("update");
        assert_eq!(updated.status, "in_progress");
        assert_eq!(updated.r#type, "story");
        assert_eq!(updated.due_date.as_deref(), Some("2026-10-01"));
    }

    #[tokio::test]
    async fn update_todo_refuses_an_unknown_type_before_writing() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Bleibt", None, None, None, Some("bug"))
            .await
            .expect("add");
        let update = TodoUpdate {
            title: Some("Neuer Titel".to_string()),
            r#type: Some("epic".to_string()),
            ..TodoUpdate::default()
        };
        update_todo(&pool, todo.id, update)
            .await
            .expect_err("unknown type");
        // Erst pruefen, dann schreiben: der Titel darf nicht schon stehen.
        let unchanged = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(unchanged.len(), 1);
        assert_eq!(unchanged[0].title, "Bleibt");
        assert_eq!(unchanged[0].r#type, "bug");
    }

    #[tokio::test]
    async fn a_missing_category_becomes_a_request_error_not_a_db_error() {
        let pool = setup().await;
        category(&pool, "Arbeit").await;
        // Das, was der Race zwischen resolve_category und dem INSERT
        // hinterliesse: ein Write gegen eine Kategorie-Id, die es nicht gibt.
        let error = sqlx::query("INSERT INTO todos (title, category_id) VALUES ('x', 9999)")
            .execute(&pool)
            .await
            .expect_err("the foreign key must reject a missing category");
        assert!(is_foreign_key_violation(&error));
        match map_category_fk_error(&pool, error).await {
            StoreError::Request(message) => {
                assert!(message.contains("gibt es nicht mehr"), "message was: {message}");
                assert!(message.contains("Arbeit"), "should list the surviving names: {message}");
            }
            other => panic!("expected a Request error, got {other:?}"),
        }
    }

    // --- Tags -----------------------------------------------------------------

    async fn tag_rows(pool: &Pool<Sqlite>, id: i64) -> Vec<String> {
        sqlx::query_scalar("SELECT name FROM todo_tags WHERE todo_id = ? ORDER BY name")
            .bind(id)
            .fetch_all(pool)
            .await
            .expect("select tags")
    }

    #[tokio::test]
    async fn add_todo_tagged_stores_normalized_tags() {
        let pool = setup().await;
        let todo = add_todo_tagged(
            &pool,
            "Mit Tags",
            None,
            None,
            None,
            None,
            &["Zebra".to_string(), "alpha".to_string(), "ALPHA".to_string()],
        )
        .await
        .expect("add");
        assert_eq!(todo.tags, vec!["alpha", "zebra"]);

        let listed = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(listed[0].tags, vec!["alpha", "zebra"]);
    }

    #[tokio::test]
    async fn a_todo_without_tags_lists_an_empty_list() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Ohne", None, None, None, None)
            .await
            .expect("add");
        assert!(todo.tags.is_empty());
    }

    #[tokio::test]
    async fn update_todo_replaces_clears_and_keeps_tags() {
        let pool = setup().await;
        let todo = add_todo_tagged(&pool, "T", None, None, None, None, &["alt".to_string()])
            .await
            .expect("add");

        let kept = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                title: Some("Neu".into()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("title only");
        assert_eq!(kept.tags, vec!["alt"]);

        let replaced = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                tags: Some(vec!["b".into(), "a".into()]),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("tags only is not an empty update");
        assert_eq!(replaced.tags, vec!["a", "b"]);

        let cleared = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                tags: Some(Vec::new()),
                ..TodoUpdate::default()
            },
        )
        .await
        .expect("clear");
        assert!(cleared.tags.is_empty());
    }

    /// Laesst jedes INSERT des Tags "kaputt" scheitern -- mitten in der
    /// Transaktion, nach dem Schreiben der Spalten.
    async fn fail_on_kaputt_tag(pool: &Pool<Sqlite>) {
        sqlx::query(
            "CREATE TRIGGER fail_on_kaputt BEFORE INSERT ON todo_tags
             WHEN NEW.name = 'kaputt'
             BEGIN SELECT RAISE(ABORT, 'kaputt'); END;",
        )
        .execute(pool)
        .await
        .expect("create trigger");
    }

    #[tokio::test]
    async fn add_todo_tagged_leaves_no_todo_when_the_tags_fail() {
        let pool = setup().await;
        fail_on_kaputt_tag(&pool).await;

        let result =
            add_todo_tagged(&pool, "Halb", None, None, None, None, &["kaputt".into()]).await;

        assert!(result.is_err(), "the failing tag insert must surface");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM todos")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0, "the INSERT must have been rolled back");
    }

    #[tokio::test]
    async fn update_todo_keeps_title_and_tags_when_the_tags_fail() {
        let pool = setup().await;
        let todo = add_todo_tagged(&pool, "Alt", None, None, None, None, &["alt".into()])
            .await
            .expect("add");
        fail_on_kaputt_tag(&pool).await;

        let result = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                title: Some("Neu".into()),
                tags: Some(vec!["kaputt".into()]),
                ..TodoUpdate::default()
            },
        )
        .await;

        assert!(result.is_err(), "the failing tag insert must surface");
        let title: String = sqlx::query_scalar("SELECT title FROM todos WHERE id = ?")
            .bind(todo.id)
            .fetch_one(&pool)
            .await
            .expect("title");
        assert_eq!(title, "Alt", "the title UPDATE must have been rolled back");
        assert_eq!(tag_rows(&pool, todo.id).await, vec!["alt"]);
    }

    /// Nur ueber den oeffentlichen Weg: `select_todo` weist eine abgelegte
    /// Aufgabe schon vor der Transaktion ab. Der Guard in der Transaktion
    /// deckt das Fenster ab, in dem sie *danach* abgelegt wird -- das laesst
    /// sich hier nicht herstellen, ohne update_todo aufzuspalten.
    #[tokio::test]
    async fn update_todo_does_not_touch_the_tags_of_a_todo_in_the_trash() {
        let pool = setup().await;
        let todo = add_todo_tagged(&pool, "Weg", None, None, None, None, &["alt".into()])
            .await
            .expect("add");
        delete_todo(&pool, todo.id).await.expect("trash");

        let result = update_todo(
            &pool,
            todo.id,
            TodoUpdate {
                tags: Some(vec!["neu".into()]),
                ..TodoUpdate::default()
            },
        )
        .await;

        match result {
            Err(StoreError::Request(message)) => {
                assert!(message.contains("keine Aufgabe mit der Id"), "{message}");
            }
            other => panic!("expected a Request error, got {other:?}"),
        }
        assert_eq!(tag_rows(&pool, todo.id).await, vec!["alt"]);
    }

    #[tokio::test]
    async fn schema_has_the_tag_name_index_of_migration_16() {
        let pool = setup().await;
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_todo_tags_name'",
        )
        .fetch_one(&pool)
        .await
        .expect("sqlite_master");
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn tags_stay_with_a_todo_in_the_trash() {
        let pool = setup().await;
        let todo = add_todo_tagged(&pool, "Weg", None, None, None, None, &["a".to_string()])
            .await
            .expect("add");
        delete_todo(&pool, todo.id).await.expect("trash");
        assert_eq!(tag_rows(&pool, todo.id).await, vec!["a"]);
    }

    #[tokio::test]
    async fn a_non_foreign_key_error_stays_a_db_error() {
        let pool = setup().await;
        // NOT NULL auf title ist ein anderer Constraint, keine FK-Verletzung --
        // der Text des Aufrufers darf davon nichts mitbekommen.
        let error = sqlx::query("INSERT INTO todos (title) VALUES (NULL)")
            .execute(&pool)
            .await
            .expect_err("a null title must be rejected");
        assert!(!is_foreign_key_violation(&error));
        assert!(matches!(
            map_category_fk_error(&pool, error).await,
            StoreError::Db(_)
        ));
    }

    // --- Wiederkehrende Aufgaben -------------------------------------------

    /// Faellig weit in der Zukunft: dann haengt die naechste Faelligkeit nicht
    /// am heutigen Datum der Testmaschine.
    async fn recurring(pool: &Pool<Sqlite>) -> Todo {
        category(pool, "Buero").await;
        create_todo(
            pool,
            NewTodo {
                title: "Timesheet",
                due_date: Some("2999-01-04"),
                category: Some("buero"),
                description: Some("Stunden"),
                todo_type: Some("story"),
                tags: &["zeit".to_string()],
                recurrence: Some("weekly"),
            },
        )
        .await
        .expect("create")
    }

    fn done() -> TodoUpdate {
        TodoUpdate {
            status: Some(STATUS_DONE.to_string()),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn create_todo_stores_the_recurrence() {
        let pool = setup().await;
        let todo = recurring(&pool).await;
        assert_eq!(todo.recurrence.as_deref(), Some("weekly"));
        let listed = list_todos(&pool, None, None, None).await.expect("list");
        assert_eq!(listed[0].recurrence.as_deref(), Some("weekly"));
    }

    #[tokio::test]
    async fn create_todo_refuses_a_recurrence_without_due_date_or_unknown() {
        let pool = setup().await;
        let base = NewTodo {
            title: "T",
            recurrence: Some("weekly"),
            ..Default::default()
        };
        let error = create_todo(&pool, base).await.expect_err("no due date");
        expect_request_error(error, "due_date");

        let error = create_todo(
            &pool,
            NewTodo {
                due_date: Some("2026-12-01"),
                recurrence: Some("hourly"),
                ..base
            },
        )
        .await
        .expect_err("unknown value");
        let message = expect_request_error(error, "hourly");
        assert!(message.contains("daily, weekdays, weekly, monthly, yearly"), "{message}");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM todos")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn an_unknown_stored_recurrence_reads_as_one_off() {
        let pool = setup().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, due_date, recurrence)
             VALUES ('Alt', '2026-01-01T00:00:00.000Z', '2026-01-01', 'hourly') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert");
        assert_eq!(select_todo(&pool, id).await.expect("select").recurrence, None);
    }

    #[tokio::test]
    async fn completing_a_recurring_todo_reports_its_follow_up() {
        let pool = setup().await;
        let todo = recurring(&pool).await;

        let updated = update_todo_reporting(&pool, todo.id, done()).await.expect("update");

        assert_eq!(updated.todo.status, STATUS_DONE);
        assert_eq!(updated.todo.recurrence, None);
        let follow_up = updated.follow_up.expect("a follow-up");
        assert_ne!(follow_up.id, todo.id);
        assert_eq!(follow_up.title, "Timesheet");
        assert_eq!(follow_up.description, "Stunden");
        assert_eq!(follow_up.r#type, "story");
        assert_eq!(follow_up.status, "todo");
        assert_eq!(follow_up.category_name.as_deref(), Some("Buero"));
        assert_eq!(follow_up.tags, vec!["zeit"]);
        assert_eq!(follow_up.due_date.as_deref(), Some("2999-01-11"));
        assert_eq!(follow_up.recurrence.as_deref(), Some("weekly"));

        // Wieder oeffnen und erneut erledigen: keine zweite Folgeaufgabe.
        let reopen = TodoUpdate {
            status: Some("todo".to_string()),
            ..Default::default()
        };
        update_todo_reporting(&pool, todo.id, reopen).await.expect("reopen");
        let again = update_todo_reporting(&pool, todo.id, done()).await.expect("again");
        assert_eq!(again.follow_up, None);
        assert_eq!(list_todos(&pool, None, None, None).await.expect("list").len(), 2);
    }

    #[tokio::test]
    async fn the_follow_up_carries_tags_set_in_the_same_call() {
        let pool = setup().await;
        let todo = recurring(&pool).await;
        let update = TodoUpdate {
            tags: Some(vec!["neu".to_string()]),
            ..done()
        };
        let updated = update_todo_reporting(&pool, todo.id, update).await.expect("update");
        assert_eq!(updated.follow_up.expect("follow-up").tags, vec!["neu"]);
    }

    #[tokio::test]
    async fn a_one_off_todo_has_no_follow_up() {
        let pool = setup().await;
        let todo = add_todo(&pool, "Einmal", Some("2026-12-01"), None, None, None)
            .await
            .expect("add");
        let updated = update_todo_reporting(&pool, todo.id, done()).await.expect("update");
        assert_eq!(updated.follow_up, None);
    }

    #[tokio::test]
    async fn a_recurrence_needs_a_due_date_after_the_update() {
        let pool = setup().await;
        let plain = add_todo(&pool, "Ohne", None, None, None, None).await.expect("add");
        let error = update_todo_reporting(
            &pool,
            plain.id,
            TodoUpdate {
                recurrence: Some(Some("daily".to_string())),
                ..Default::default()
            },
        )
        .await
        .expect_err("no due date");
        expect_request_error(error, "due_date");

        let todo = recurring(&pool).await;
        let error = update_todo_reporting(
            &pool,
            todo.id,
            TodoUpdate {
                due_date: Some(None),
                ..Default::default()
            },
        )
        .await
        .expect_err("clearing the due date of a recurring todo");
        expect_request_error(error, "clear_recurrence");
        assert_eq!(
            select_todo(&pool, todo.id).await.expect("select").due_date.as_deref(),
            Some("2999-01-04"),
            "nothing written"
        );

        let both = TodoUpdate {
            due_date: Some(None),
            recurrence: Some(None),
            ..Default::default()
        };
        let cleared = update_todo_reporting(&pool, todo.id, both).await.expect("both cleared");
        assert_eq!(cleared.todo.due_date, None);
        assert_eq!(cleared.todo.recurrence, None);
    }

    async fn anchor(pool: &Pool<Sqlite>, id: i64) -> Option<i64> {
        sqlx::query_scalar("SELECT recurrence_anchor FROM todos WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .expect("anchor")
    }

    #[tokio::test]
    async fn the_anchor_follows_recurrence_and_due_date_changes() {
        let pool = setup().await;
        let todo = create_todo(
            &pool,
            NewTodo {
                title: "Reisekosten",
                due_date: Some("2999-01-31"),
                recurrence: Some("monthly"),
                ..Default::default()
            },
        )
        .await
        .expect("create");
        assert_eq!(anchor(&pool, todo.id).await, Some(31), "set with the recurrence");

        let moved = TodoUpdate {
            due_date: Some(Some("2999-02-15".to_string())),
            ..Default::default()
        };
        update_todo_reporting(&pool, todo.id, moved).await.expect("move");
        assert_eq!(anchor(&pool, todo.id).await, Some(15), "follows the due date");

        let back = TodoUpdate {
            due_date: Some(Some("2999-01-31".to_string())),
            ..Default::default()
        };
        update_todo_reporting(&pool, todo.id, back).await.expect("back");
        let finished = update_todo_reporting(&pool, todo.id, done()).await.expect("done");
        let follow_up = finished.follow_up.expect("follow-up");
        assert_eq!(follow_up.due_date.as_deref(), Some("2999-02-28"));
        assert_eq!(anchor(&pool, follow_up.id).await, Some(31), "inherited");
        let again = update_todo_reporting(&pool, follow_up.id, done()).await.expect("again");
        assert_eq!(
            again.follow_up.expect("next").due_date.as_deref(),
            Some("2999-03-31"),
            "back on the 31st after February"
        );

        let cleared = TodoUpdate {
            recurrence: Some(None),
            ..Default::default()
        };
        update_todo_reporting(&pool, follow_up.id, cleared).await.expect("clear");
        assert_eq!(anchor(&pool, follow_up.id).await, None);

        let plain = add_todo(&pool, "Einmal", Some("2999-01-10"), None, None, None)
            .await
            .expect("add");
        let moved = TodoUpdate {
            due_date: Some(Some("2999-01-12".to_string())),
            ..Default::default()
        };
        update_todo_reporting(&pool, plain.id, moved).await.expect("move plain");
        assert_eq!(anchor(&pool, plain.id).await, None, "a one-off todo has no anchor");
    }
}

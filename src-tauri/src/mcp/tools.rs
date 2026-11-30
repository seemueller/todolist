//! Die sieben Tools: Parameterpruefung, Aufruf des Stores, MCP-Antwort.
//!
//! Diese Datei ist duenn mit Absicht -- das SQL steht in `store.rs`, die
//! Uhrzeitrechnung in `slots.rs`. Hier bleiben drei Dinge:
//!
//! * **Die Fehlerart ist eine Entscheidung fuer den Aufrufer, keine Stilfrage.**
//!   `Ok(CallToolResult::error(...))` traegt Text, den das Modell liest und auf
//!   den es reagieren kann; `Err(ErrorData)` rendern MCP-Clients undurchsichtig
//!   ("Tool result missing due to internal error"). Also wird jeder
//!   `StoreError::Request` zum Tool-Fehler und nur `StoreError::Db` zum
//!   Protokollfehler. Andersherum saehe das Modell "interner Fehler", wo
//!   "Es gibt keine Kategorie \"Kundenprojekt\"" stehen muesste, und kaeme nicht
//!   mehr weiter.
//! * **Die Beschreibungen sind die API-Dokumentation, die das Modell liest**,
//!   bevor es ein Tool aufruft -- keine Kommentare. Drei Bedeutungen kann ein
//!   Aufrufer nicht erraten und sie stehen deshalb ausdruecklich drin:
//!   `due_before` ist ausschliesslich und laesst Aufgaben ohne Faelligkeit weg,
//!   `get_week_time` normalisiert jeden Tag auf den Montag seiner Woche, und
//!   `book_time` hat ein ausschliessliches Ende auf einer Viertelstunde.
//! * **Kein Panic.** Ein Panic im Tool-Rumpf erzeugt gar keine Antwort: es gibt
//!   kein `catch_unwind` im Dispatch, der Client wartet in sein eigenes Timeout
//!   und sieht einen toten Server statt eines Fehlers.

use rmcp::{
    ErrorData as McpError,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock},
    schemars, tool, tool_router,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::TodoServer;
use super::echo::quoted;
use super::slots::parse_slot;
use super::store::{self, NewTodo, StoreError, TodoUpdate};
use crate::tags;

// --- Antworten --------------------------------------------------------------

/// Ein Tool-Fehler: Text, den der Aufrufer liest und auf den er reagieren kann.
fn tool_error(message: impl Into<String>) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message)])
}

/// Ein Protokollfehler fuer das, wogegen der Aufrufer nichts tun kann.
///
/// Der Text kommt beim Modell ohnehin nicht an; der Grund wandert nach `data`,
/// damit er beim Debuggen ueber die Leitung noch sichtbar ist. Das Token taucht
/// hier nie auf -- `sqlx::Error` kennt es nicht.
fn db_error(error: sqlx::Error) -> McpError {
    McpError::internal_error(
        "Der Zugriff auf die Datenbank der TodoList-App ist fehlgeschlagen.",
        Some(json!({ "reason": error.to_string() })),
    )
}

/// Bildet ein Store-Ergebnis auf eine MCP-Antwort ab -- die eine Stelle, an der
/// die Unterscheidung aus `StoreError` in die beiden Fehlerarten uebergeht.
fn respond<T: Serialize>(result: Result<T, StoreError>) -> Result<CallToolResult, McpError> {
    match result {
        Ok(value) => Ok(CallToolResult::success(vec![ContentBlock::json(value)?])),
        Err(StoreError::Request(message)) => Ok(tool_error(message)),
        Err(StoreError::Db(error)) => Err(db_error(error)),
    }
}

impl TodoServer {
    /// Wie `respond`, sagt der Oberflaeche vorher aber, dass sie neu laden
    /// soll. Genau die vier schreibenden Tools nehmen diesen Weg.
    ///
    /// Gemeldet wird ausschliesslich bei `Ok`: ein Tool-Fehler ("keine
    /// Kategorie dieses Namens") und ein Datenbankfehler haben nichts
    /// geschrieben, und ein Nachladen, dem kein Schreiben vorausging, waere
    /// eine Falschaussage ueber den Zustand.
    fn respond_write<T: Serialize>(
        &self,
        result: Result<T, StoreError>,
    ) -> Result<CallToolResult, McpError> {
        if result.is_ok() {
            self.notifier.data_changed();
        }
        respond(result)
    }
}

// --- Grenzen fuer freien Text -----------------------------------------------

// Geprueft wird hier an der Tool-Grenze, nicht im Store. Wer den Titel selbst
// in die App tippt, darf weiterhin schreiben, was er will -- das ist bestehendes
// Verhalten und nicht Sache dieser Phase. Neu ist, dass ein Modell durch eine
// Schnittstelle schreiben kann, und ein 10.000 Zeichen langer Titel macht aus
// der Aufgabenkarte mehrere Bildschirmhoehen: fuer den Leser sieht die App
// kaputt aus. Die Grenzen sollen Unsinn abfangen, nicht streng sein.
//
// Gezaehlt werden Zeichen, nicht Bytes -- sonst haette ein deutscher Text nur
// die halbe Laenge zur Verfuegung.

/// Ein Aufgabentitel ist eine Zeile. 500 Zeichen sind etwa sieben Zeilen Prosa
/// und damit weit jenseits dessen, was ein Titel je braucht.
const MAX_TITLE_CHARS: usize = 500;
/// Eine Notiz an einer Zeitbuchung darf ein Absatz sein, keine Akte.
const MAX_NOTE_CHARS: usize = 2000;
/// Ein Kategoriename ist ein Wort oder zwei.
///
/// Dass `resolve_category` den unbekannten Namen zurueckgibt, ist hier kein
/// Argument mehr: gekappt wird beim Zitieren (`echo::quoted`), fuer jedes Feld
/// nach derselben Regel. `MAX_ECHO_CHARS` liegt bewusst oberhalb dieser Grenze,
/// damit ein zulaessiger Name vollstaendig in der Absage steht.
const MAX_CATEGORY_CHARS: usize = 100;
/// Eine Beschreibung darf ein paar Absaetze lang sein, kein Dokument.
/// 4000 Zeichen sind etwa anderthalb Seiten Prosa.
const MAX_DESCRIPTION_CHARS: usize = 4000;
/// Mehr Tags an einer Aufgabe sind kein Ordnungssystem mehr, sondern Unsinn.
const MAX_TAGS: usize = 20;
/// So viele Eintraege nimmt `check_tags` ueberhaupt an, bevor es normalisiert.
/// Grosszuegig ueber `MAX_TAGS`, damit Dubletten nicht schon hier scheitern.
const MAX_RAW_TAGS: usize = 100;
/// So lang darf ein Tag vor der Normalisierung sein. Grosszuegig ueber
/// `tags::MAX_TAG_CHARS`, weil Leerraum am Rand und im Inneren noch schrumpft.
const MAX_RAW_TAG_CHARS: usize = 200;

/// Prueft ein Textfeld auf Laenge und Steuerzeichen.
///
/// Steuerzeichen werden abgelehnt und nicht entfernt -- auch der
/// Zeilenumbruch. Er ueberlebt die Speicherung und wird in der Oberflaeche als
/// Leerzeichen gerendert, ein Nullbyte ebenso; wer ihn geschickt hat, bekaeme
/// also stillschweigend etwas anderes zurueck, als er geschrieben hat. Das ist
/// dieselbe Entscheidung wie bei "09:07" in `slots.rs`: eine Absage ist
/// besser als eine stillschweigend veraenderte Eingabe.
///
/// `label` ist der Feldname im Nominativ, damit die Meldung ein Satz wird.
fn check_text(label: &str, value: &str, max: usize) -> Result<(), String> {
    let length = value.chars().count();
    if length > max {
        return Err(format!(
            "{label} ist mit {length} Zeichen zu lang; erlaubt sind hoechstens {max}."
        ));
    }
    if value.chars().any(char::is_control) {
        return Err(format!(
            "{label} darf keine Steuerzeichen enthalten -- kein Nullbyte, keinen \
             Zeilenumbruch und keinen Tabulator; erlaubt ist eine einzelne Zeile Text."
        ));
    }
    Ok(())
}

/// Wie `check_text`, laesst aber den Zeilenumbruch durch.
///
/// Fuer Felder, die mehrere Absaetze tragen duerfen. Erlaubt ist `\n` und
/// sonst nichts: `\r` wird mit abgelehnt, obwohl Clients Zeilenumbrueche gern
/// als `\r\n` schicken. Ein stillschweigend zu `\n` umgeschriebenes `\r\n`
/// gaebe dem Absender etwas anderes zurueck, als er geschickt hat -- dieselbe
/// Entscheidung wie bei "09:07" in `slots.rs`. Die Meldung sagt deshalb, wie
/// der Umbruch auszusehen hat.
fn check_multiline(label: &str, value: &str, max: usize) -> Result<(), String> {
    let length = value.chars().count();
    if length > max {
        return Err(format!(
            "{label} ist mit {length} Zeichen zu lang; erlaubt sind hoechstens {max}."
        ));
    }
    if value.chars().any(|c| c.is_control() && c != '\n') {
        return Err(format!(
            "{label} darf ausser dem Zeilenumbruch keine Steuerzeichen enthalten -- \
             kein Nullbyte, keinen Tabulator und kein Wagenruecklaufzeichen; \
             ein Zeilenumbruch ist als \\n zu schicken."
        ));
    }
    Ok(())
}

/// Wie `check_text`, laesst ein nicht angegebenes Feld aber durch.
fn check_optional(label: &str, value: Option<&str>, max: usize) -> Result<(), String> {
    match value {
        Some(text) => check_text(label, text, max),
        None => Ok(()),
    }
}

/// Der Kategoriename, wie er in jedem Tool geprueft wird.
fn check_category(name: Option<&str>) -> Result<(), String> {
    check_optional("Der Kategoriename", name, MAX_CATEGORY_CHARS)
}

/// `None` fuer einen Parameter, der leer oder nur Leerraum ist.
///
/// Ein Modell schickt fuer "nicht gesetzt" gerne `""` statt das Feld wegzulassen;
/// ein leerer Filter oder eine leere Notiz sind beide bedeutungslos.
fn non_empty(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

/// Ein Feld zugleich zu setzen und zu leeren ist ein Widerspruch.
///
/// Ihn nach einer Regel still aufzuloesen macht ihn unsichtbar, und genau das
/// Unsichtbare war der Schaden in Issue #35. Also ein Fehler, bevor irgendetwas
/// geschrieben ist.
fn check_not_both(
    value: Option<&str>,
    clear: Option<bool>,
    label: &str,
    field: &str,
    flag: &str,
) -> Result<(), String> {
    if value.is_some() && clear == Some(true) {
        return Err(format!(
            "{label} kann nicht zugleich gesetzt und geleert werden: \
             entweder \"{field}\" angeben oder \"{flag}\" setzen."
        ));
    }
    Ok(())
}

/// `Some(None)` heisst leeren, `Some(Some(_))` setzen, `None` unveraendert.
///
/// Geleert wird ausschliesslich ueber das Flag. Ein fehlendes Feld, `null` und
/// ein leerer Text sind alle drei "unveraendert" -- ein Modell, das sein
/// Parameterobjekt vollstaendig ausfuellt, soll nichts loeschen koennen.
fn set_or_clear(value: Option<&str>, clear: Option<bool>) -> Option<Option<String>> {
    if clear == Some(true) {
        return Some(None);
    }
    value.map(|text| Some(text.to_string()))
}

/// Prueft die Tags eines Aufrufs und gibt sie normalisiert zurueck.
///
/// Anders als die Oberflaeche verwirft das hier nichts still: ein Tag, das nach
/// der Normalisierung leer oder zu lang waere, ist ein Fehler -- der Aufrufer
/// bekaeme sonst weniger zurueck, als er geschickt hat. Steuerzeichen werden
/// abgelehnt statt zu "-" gemacht, dieselbe Entscheidung wie in `check_text`.
fn check_tags(raw: &[String]) -> Result<Vec<String>, String> {
    // Grenzen auf der Rohform, vor jeder NFC-Arbeit: sonst liesse sich
    // beliebig viel Text durch die Normalisierung schicken, solange er am Ende
    // auf wenige kurze Tags zusammenfaellt (Dubletten, entfernte BOMs).
    if raw.len() > MAX_RAW_TAGS {
        return Err(format!(
            "Eine Aufgabe traegt hoechstens {MAX_TAGS} Tags; angegeben waren {} Eintraege.",
            raw.len()
        ));
    }
    let mut checked = Vec::new();
    for tag in raw {
        if tag.chars().nth(MAX_RAW_TAG_CHARS).is_some() {
            return Err(format!(
                "{} ist kein Tag: ein Tag darf nicht leer sein und hoechstens {} Zeichen haben.",
                quoted(tag),
                tags::MAX_TAG_CHARS
            ));
        }
        if tag.chars().any(char::is_control) {
            return Err(format!(
                "Das Tag {} enthaelt Steuerzeichen; erlaubt sind Woerter, durch Leerzeichen getrennt.",
                quoted(tag)
            ));
        }
        match tags::normalize_tag(tag) {
            Some(normalized) => checked.push(normalized),
            None => {
                return Err(format!(
                    "{} ist kein Tag: ein Tag darf nicht leer sein und hoechstens {} Zeichen haben.",
                    quoted(tag),
                    tags::MAX_TAG_CHARS
                ));
            }
        }
    }
    let checked = tags::normalize_tags(&checked);
    if checked.len() > MAX_TAGS {
        return Err(format!(
            "Eine Aufgabe traegt hoechstens {MAX_TAGS} Tags; angegeben waren {}.",
            checked.len()
        ));
    }
    Ok(checked)
}

// --- Parameter --------------------------------------------------------------

/// Filter fuer `list_todos`. Alle Felder sind optional; ohne Angabe kommt alles.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ListTodos {
    /// Nur Aufgaben in diesem Status: "waiting", "todo", "in_progress" oder
    /// "done". "waiting" heisst: offen, aber blockiert -- wartet auf andere.
    pub status: Option<String>,
    /// Nur Aufgaben in dieser Kategorie, angesprochen ueber ihren Namen
    /// (Gross-/Kleinschreibung egal). "list_categories" nennt die vorhandenen.
    pub category: Option<String>,
    /// Nur Aufgaben, die vor diesem Tag faellig sind, ISO-Format YYYY-MM-DD.
    /// Der Tag selbst gehoert NICHT dazu, und eine Aufgabe ohne Faelligkeit
    /// kommt nie zurueck -- fuer "faellig bis einschliesslich Freitag" ist also
    /// der Samstag anzugeben.
    pub due_before: Option<String>,
    /// Nur Aufgaben, die an diesem Tag oder spaeter erledigt wurden, ISO-Format
    /// YYYY-MM-DD. Der Tag selbst gehoert dazu; gerechnet wird mit dem
    /// Kalendertag in der Ortszeit des Rechners, auf dem die App laeuft.
    /// Offene Aufgaben und solche ohne Erledigt-Zeitpunkt (erledigt vor dessen
    /// Einfuehrung) kommen dann nicht zurueck.
    pub completed_since: Option<String>,
    /// Nur Aufgaben, die an diesem Tag oder frueher erledigt wurden, ISO-Format
    /// YYYY-MM-DD. Der Tag selbst gehoert dazu -- "was wurde heute erledigt"
    /// ist also completed_since und completed_until beide auf heute.
    /// Darf nicht vor completed_since liegen.
    pub completed_until: Option<String>,
}

/// Eine neue Aufgabe.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct AddTodo {
    /// Titel der Aufgabe; darf nicht leer sein. Eine einzelne Zeile bis 500
    /// Zeichen -- Steuerzeichen, auch Zeilenumbrueche, werden abgelehnt.
    pub title: String,
    /// Frei formulierter Text zur Aufgabe, hoechstens 4000 Zeichen.
    /// Zeilenumbrueche sind erlaubt und als \n zu schicken; andere
    /// Steuerzeichen werden abgelehnt. Ohne Angabe bleibt sie leer.
    pub description: Option<String>,
    /// Typ der Aufgabe: "bug", "task" oder "story". Vorgabe ist "task".
    pub r#type: Option<String>,
    /// Faelligkeitstag, ISO-Format YYYY-MM-DD. Ohne Angabe hat die Aufgabe
    /// keine Faelligkeit.
    pub due_date: Option<String>,
    /// Name einer bereits bestehenden Kategorie (Gross-/Kleinschreibung egal).
    /// Ein unbekannter Name ist ein Fehler; ueber dieses Tool entsteht keine
    /// neue Kategorie. Ohne Angabe bleibt die Aufgabe ohne Kategorie.
    pub category: Option<String>,
    /// Tags der Aufgabe, z.B. ["frontend", "ux review"]. Sie werden
    /// kleingeschrieben, Leerraum im Inneren wird zu "-" (also "ux-review"),
    /// doppelte fallen weg. Hoechstens 20 Tags, je hoechstens 40 Zeichen,
    /// keine Steuerzeichen. Ohne Angabe hat die Aufgabe keine Tags.
    pub tags: Option<Vec<String>>,
    /// Wiederholung: "daily", "weekdays" (Montag bis Freitag), "weekly",
    /// "monthly" oder "yearly". Verlangt ein "due_date". Wird die Aufgabe
    /// erledigt, entsteht automatisch die naechste mit demselben Inhalt,
    /// faellig zum naechsten Termin ab heute. Ohne Angabe einmalig.
    pub recurrence: Option<String>,
}

/// Eine Aenderung an einer Aufgabe. Nur die angegebenen Felder aendern sich.
#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct UpdateTodo {
    /// Id der Aufgabe, wie "list_todos" sie liefert.
    pub id: i64,
    /// Neuer Titel; darf nicht leer sein. Eine einzelne Zeile bis 500 Zeichen
    /// -- Steuerzeichen, auch Zeilenumbrueche, werden abgelehnt. Ein leerer
    /// Titel ist ein Fehler, kein "unveraendert".
    pub title: Option<String>,
    /// Neue Beschreibung, hoechstens 4000 Zeichen. Zeilenumbrueche sind
    /// erlaubt und als \n zu schicken; andere Steuerzeichen werden abgelehnt.
    /// Weglassen, null und "" lassen die bestehende Beschreibung unveraendert;
    /// geleert wird sie ausschliesslich ueber "clear_description".
    pub description: Option<String>,
    /// Neuer Status: "waiting", "todo", "in_progress" oder "done".
    pub status: Option<String>,
    /// Neuer Typ der Aufgabe: "bug", "task" oder "story". Weglassen, null und
    /// "" lassen den bestehenden Typ unveraendert. Es gibt kein "clear_type"
    /// -- eine Aufgabe ohne Typ gibt es nicht.
    pub r#type: Option<String>,
    /// Neuer Faelligkeitstag, ISO-Format YYYY-MM-DD. Weglassen, null und ""
    /// lassen die bestehende Faelligkeit unveraendert; entfernt wird sie
    /// ausschliesslich ueber "clear_due_date".
    pub due_date: Option<String>,
    /// Name einer bereits bestehenden Kategorie (Gross-/Kleinschreibung egal).
    /// Ein unbekannter Name ist ein Fehler; ueber dieses Tool entsteht keine
    /// neue Kategorie. Weglassen, null und "" lassen die bestehende Kategorie
    /// unveraendert; herausgenommen wird die Aufgabe ausschliesslich ueber
    /// "clear_category".
    pub category: Option<String>,
    /// Neue Tags. Sie ERSETZEN die bisherigen vollstaendig -- wer einen Tag
    /// hinzufuegen will, schickt die bisherigen mit ("list_todos" nennt sie).
    /// Dieselben Regeln wie bei "add_todo". Weglassen, null und [] lassen die
    /// Tags unveraendert; geleert werden sie ausschliesslich ueber "clear_tags".
    pub tags: Option<Vec<String>>,
    /// true leert die Beschreibung; false und Weglassen lassen sie stehen.
    /// Nicht zusammen mit "description" zu verwenden -- beides zugleich ist
    /// ein Fehler.
    pub clear_description: Option<bool>,
    /// true entfernt die Faelligkeit; false und Weglassen lassen sie stehen.
    /// Nicht zusammen mit "due_date" zu verwenden -- beides zugleich ist ein
    /// Fehler.
    pub clear_due_date: Option<bool>,
    /// true nimmt die Aufgabe aus ihrer Kategorie heraus; false und Weglassen
    /// lassen sie darin. Nicht zusammen mit "category" zu verwenden -- beides
    /// zugleich ist ein Fehler.
    pub clear_category: Option<bool>,
    /// true entfernt alle Tags; false und Weglassen lassen sie stehen. Nicht
    /// zusammen mit "tags" zu verwenden -- beides zugleich ist ein Fehler.
    pub clear_tags: Option<bool>,
    /// Neue Wiederholung: "daily", "weekdays" (Montag bis Freitag), "weekly",
    /// "monthly" oder "yearly". Die Aufgabe muss danach eine Faelligkeit
    /// haben. Weglassen, null und "" lassen die Wiederholung unveraendert;
    /// entfernt wird sie ausschliesslich ueber "clear_recurrence".
    pub recurrence: Option<String>,
    /// true macht die Aufgabe einmalig; false und Weglassen lassen die
    /// Wiederholung stehen. Nicht zusammen mit "recurrence" zu verwenden --
    /// beides zugleich ist ein Fehler.
    pub clear_recurrence: Option<bool>,
}

/// Die zu loeschende Aufgabe.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct DeleteTodo {
    /// Id der Aufgabe, wie "list_todos" sie liefert.
    pub id: i64,
}

/// Die abzufragende Woche.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct GetWeekTime {
    /// Ein beliebiger Tag der Woche, ISO-Format YYYY-MM-DD. Der Montag ist
    /// nicht selbst auszurechnen: jeder Tag wird auf den Montag seiner Woche
    /// zurueckgerechnet, wobei der Sonntag noch zur Woche davor gehoert. Fuer
    /// "diese Woche" genuegt also das heutige Datum. Welcher Montag es geworden
    /// ist, steht im Ergebnis unter "monday".
    pub date: String,
}

/// Ein zu buchender Block Arbeitszeit.
#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct BookTime {
    /// Tag der Buchung, ISO-Format YYYY-MM-DD.
    pub date: String,
    /// Beginn als HH:MM auf einer vollen Viertelstunde, die Minute also genau
    /// 00, 15, 30 oder 45 -- z.B. "09:00" oder "09:15". Andere Minuten werden
    /// abgelehnt und nicht gerundet: "09:07" ist ein Fehler und bleibt einer,
    /// die Uhrzeit ist auf eine der vier Minuten zu legen. Der Beginn gehoert
    /// zur Buchung dazu.
    pub from: String,
    /// Ende als HH:MM auf einer vollen Viertelstunde, die Minute also genau 00,
    /// 15, 30 oder 45 -- dieselbe Regel wie beim Beginn, und ebenfalls ohne
    /// Rundung. Muss nach dem Beginn liegen. Das Ende gehoert NICHT mehr zur
    /// Buchung: 09:00 bis 10:00 sind vier Viertelstunden, also genau eine
    /// Stunde. "24:00" ist als Ende erlaubt und meint Mitternacht.
    pub to: String,
    /// Name einer bereits bestehenden Kategorie (Gross-/Kleinschreibung egal).
    /// Ein unbekannter Name ist ein Fehler; ueber dieses Tool entsteht keine
    /// neue Kategorie. "list_categories" nennt die vorhandenen.
    pub category: String,
    /// Notiz fuer den Block, hoechstens 2000 Zeichen und ohne Steuerzeichen.
    /// Ohne Angabe bleibt die Notiz leer.
    pub note: Option<String>,
    /// Optional: Id der Aufgabe, auf die die Zeit gebucht wird, wie
    /// "list_todos" sie liefert. Die Aufgabe muss existieren und darf nicht im
    /// Papierkorb liegen, erledigt sein darf sie. Ohne Angabe wird ohne Aufgabe
    /// gebucht.
    pub todo_id: Option<i64>,
}

// --- Die sieben Tools -------------------------------------------------------

// `vis`, weil `TodoServer::new` in `mod.rs` liegt und ein privates
// `tool_router()` dieses Untermoduls dort nicht sichtbar waere.
#[tool_router(vis = "pub(crate)")]
impl TodoServer {
    #[tool(
        description = "Listet die Aufgaben der TodoList-App, neueste zuerst, wahlweise nach Status, Kategorie, Faelligkeit und Erledigt-Tag gefiltert. Ohne Filter kommen alle Aufgaben. Jede Aufgabe enthaelt ihre Id, mit der \"update_todo\" und \"delete_todo\" arbeiten, ihre Tags und \"completed_at\": wann sie erledigt wurde (UTC, ISO 8601), oder null, wenn sie offen ist oder der Zeitpunkt unbekannt ist, weil sie vor dessen Einfuehrung erledigt wurde. Dazu ihre Wiederholung (\"recurrence\", null heisst einmalig)."
    )]
    async fn list_todos(
        &self,
        Parameters(params): Parameters<ListTodos>,
    ) -> Result<CallToolResult, McpError> {
        if let Err(message) = check_category(non_empty(&params.category)) {
            return Ok(tool_error(message));
        }
        let todos = store::list_todos_filtered(
            &self.pool,
            non_empty(&params.status),
            non_empty(&params.category),
            non_empty(&params.due_before),
            store::CompletedRange {
                since: non_empty(&params.completed_since),
                until: non_empty(&params.completed_until),
            },
        )
        .await;
        respond(todos.map(|todos| json!({ "count": todos.len(), "todos": todos })))
    }

    #[tool(
        description = "Legt eine neue Aufgabe an und gibt sie samt ihrer Id zurueck. Ohne weitere Angaben bekommt sie den Status \"todo\", den Typ \"task\", keine Faelligkeit und keine Kategorie. Eine Beschreibung ist optional und darf mehrere Zeilen haben. Tags sind optional. Mit \"recurrence\" (und einem \"due_date\") wird sie zur wiederkehrenden Aufgabe."
    )]
    async fn add_todo(
        &self,
        Parameters(params): Parameters<AddTodo>,
    ) -> Result<CallToolResult, McpError> {
        let checked = check_text("Der Titel", params.title.trim(), MAX_TITLE_CHARS)
            .and_then(|()| {
                check_multiline(
                    "Die Beschreibung",
                    params.description.as_deref().unwrap_or(""),
                    MAX_DESCRIPTION_CHARS,
                )
            })
            .and_then(|()| check_category(non_empty(&params.category)));
        if let Err(message) = checked {
            return Ok(tool_error(message));
        }
        let tags = match check_tags(params.tags.as_deref().unwrap_or_default()) {
            Ok(tags) => tags,
            Err(message) => return Ok(tool_error(message)),
        };
        self.respond_write(
            store::create_todo(
                &self.pool,
                NewTodo {
                    title: params.title.trim(),
                    due_date: non_empty(&params.due_date),
                    category: non_empty(&params.category),
                    description: params.description.as_deref(),
                    todo_type: non_empty(&params.r#type),
                    tags: &tags,
                    recurrence: non_empty(&params.recurrence),
                },
            )
            .await,
        )
    }

    #[tool(
        description = "Aendert eine bestehende Aufgabe und gibt sie danach zurueck. Es aendern sich ausschliesslich die angegebenen Felder; alles Weggelassene bleibt, wie es war -- auch ein Feld, das als null oder als leerer Text ankommt. Um eine Aufgabe abzuhaken, ist der Status auf \"done\" zu setzen. Geleert wird ausschliesslich ueber \"clear_description\", \"clear_due_date\", \"clear_category\", \"clear_tags\" und \"clear_recurrence\". \"tags\" ersetzt die bisherigen Tags vollstaendig. Der Typ (\"bug\", \"task\", \"story\") laesst sich setzen, aber nicht leeren. Wird eine wiederkehrende Aufgabe erledigt, entsteht ihre naechste; sie steht im Ergebnis unter \"follow_up\" (sonst null)."
    )]
    async fn update_todo(
        &self,
        Parameters(params): Parameters<UpdateTodo>,
    ) -> Result<CallToolResult, McpError> {
        // Die Beschreibung wird nicht getrimmt -- Absaetze am Anfang und Ende
        // gehoeren dem Text. Leer heisst trotzdem "nicht angegeben".
        let description = params
            .description
            .as_deref()
            .filter(|text| !text.is_empty());
        let due_date = non_empty(&params.due_date);
        let category = non_empty(&params.category);
        let recurrence = non_empty(&params.recurrence);
        // Ein leeres Array heisst "nicht angegeben", wie "" bei den Textfeldern.
        let tags = params.tags.as_deref().filter(|tags| !tags.is_empty());
        if tags.is_some() && params.clear_tags == Some(true) {
            return Ok(tool_error(
                "Die Tags koennen nicht zugleich gesetzt und geleert werden: \
                 entweder \"tags\" angeben oder \"clear_tags\" setzen.",
            ));
        }
        let checked_tags = match tags.map(check_tags).transpose() {
            Ok(tags) => tags,
            Err(message) => return Ok(tool_error(message)),
        };

        let checked = check_optional(
            "Der Titel",
            params.title.as_deref().map(str::trim),
            MAX_TITLE_CHARS,
        )
        .and_then(|()| match description {
            Some(text) => check_multiline("Die Beschreibung", text, MAX_DESCRIPTION_CHARS),
            None => Ok(()),
        })
        .and_then(|()| check_category(category))
        .and_then(|()| {
            check_not_both(
                description,
                params.clear_description,
                "Die Beschreibung",
                "description",
                "clear_description",
            )
        })
        .and_then(|()| {
            check_not_both(
                due_date,
                params.clear_due_date,
                "Die Faelligkeit",
                "due_date",
                "clear_due_date",
            )
        })
        .and_then(|()| {
            check_not_both(
                category,
                params.clear_category,
                "Die Kategorie",
                "category",
                "clear_category",
            )
        })
        .and_then(|()| {
            check_not_both(
                recurrence,
                params.clear_recurrence,
                "Die Wiederholung",
                "recurrence",
                "clear_recurrence",
            )
        });
        if let Err(message) = checked {
            return Ok(tool_error(message));
        }
        let update = TodoUpdate {
            title: params.title.as_deref().map(str::trim).map(str::to_string),
            description: set_or_clear(description, params.clear_description),
            status: non_empty(&params.status).map(str::to_string),
            r#type: non_empty(&params.r#type).map(str::to_string),
            due_date: set_or_clear(due_date, params.clear_due_date),
            category: set_or_clear(category, params.clear_category),
            tags: if params.clear_tags == Some(true) {
                Some(Vec::new())
            } else {
                checked_tags
            },
            recurrence: set_or_clear(recurrence, params.clear_recurrence),
        };
        self.respond_write(store::update_todo_reporting(&self.pool, params.id, update).await)
    }

    #[tool(
        description = "Legt eine Aufgabe in den Papierkorb der TodoList-App und gibt zurueck, was abgelegt wurde. Nicht endgueltig: die Nutzerin kann sie in der App wiederherstellen, und nach 30 Tagen raeumt die App sie selbst weg. Welche Aufgabe gemeint ist, muss eindeutig sein -- im Zweifel vorher nachfragen. Zum Abhaken ist stattdessen \"update_todo\" mit dem Status \"done\" gedacht."
    )]
    async fn delete_todo(
        &self,
        Parameters(params): Parameters<DeleteTodo>,
    ) -> Result<CallToolResult, McpError> {
        self.respond_write(store::delete_todo(&self.pool, params.id).await)
    }

    #[tool(
        description = "Nennt alle Kategorien der App mit Name, Farbe und Id, sortiert wie in der Oberflaeche. Aufgaben und Zeitbuchungen sprechen ihre Kategorie ueber den Namen an, und nur ein hier genannter Name wird angenommen -- ueber MCP lassen sich keine Kategorien anlegen, umbenennen oder loeschen."
    )]
    async fn list_categories(&self) -> Result<CallToolResult, McpError> {
        let categories = store::list_categories(&self.pool).await;
        respond(categories.map(|categories| {
            json!({ "count": categories.len(), "categories": categories })
        }))
    }

    #[tool(
        description = "Liefert die Zeitbuchungen einer Woche: jede gebuchte Viertelstunde mit Tag, Uhrzeit, Kategorie und Notiz sowie der Aufgabe, auf die gebucht ist (todo_id und todo_title; beide null ohne Aufgabe, todo_title null fuer eine endgueltig geloeschte Aufgabe), dazu die Summen je Kategorie und die Gesamtdauer. Angegeben wird irgendein Tag der Woche; er wird auf den Montag seiner Woche zurueckgerechnet, wobei der Sonntag noch zur Woche davor gehoert. Der so bestimmte Montag steht im Ergebnis."
    )]
    async fn get_week_time(
        &self,
        Parameters(params): Parameters<GetWeekTime>,
    ) -> Result<CallToolResult, McpError> {
        respond(store::week_time(&self.pool, params.date.trim()).await)
    }

    #[tool(
        description = "Bucht einen zusammenhaengenden Block Arbeitszeit auf eine bestehende Kategorie, wahlweise zugeordnet zu einer Aufgabe (todo_id aus \"list_todos\"). Gebucht wird in Viertelstunden: Beginn und Ende muessen auf einer Viertelstunde liegen und werden nicht gerundet, und das Ende gehoert nicht mehr dazu -- 09:00 bis 10:00 ist genau eine Stunde. Bereits gebuchte Viertelstunden in diesem Zeitraum werden ersetzt, alles ausserhalb bleibt unangetastet."
    )]
    async fn book_time(
        &self,
        Parameters(params): Parameters<BookTime>,
    ) -> Result<CallToolResult, McpError> {
        let checked = check_text("Der Kategoriename", params.category.trim(), MAX_CATEGORY_CHARS)
            .and_then(|()| check_optional("Die Notiz", non_empty(&params.note), MAX_NOTE_CHARS));
        if let Err(message) = checked {
            return Ok(tool_error(message));
        }
        let from_slot = match parse_slot(params.from.trim()) {
            Ok(slot) => slot,
            Err(message) => return Ok(tool_error(message)),
        };
        let to_slot = match parse_slot(params.to.trim()) {
            Ok(slot) => slot,
            // "24:00" ist als Ende zulaessig, als Uhrzeit aber keine gueltige
            // Eingabe fuer `parse_slot` -- der Sonderfall gehoert hierher, nicht
            // in die Umrechnung.
            Err(_) if params.to.trim() == "24:00" => super::slots::SLOTS_PER_DAY,
            Err(message) => return Ok(tool_error(message)),
        };
        self.respond_write(
            store::book_time(
                &self.pool,
                params.date.trim(),
                from_slot,
                to_slot,
                params.category.trim(),
                non_empty(&params.note),
                params.todo_id,
            )
            .await,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::super::TodoServer;
    use super::super::store;
    use super::super::store::SCHEMA;
    use rmcp::handler::server::wrapper::Parameters;
    use rmcp::model::CallToolResult;
    use serde_json::Value;
    use sqlx::{Pool, Sqlite, SqlitePool};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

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

    /// Zaehlt, wie oft die Oberflaeche zum Nachladen aufgefordert wurde.
    #[derive(Default)]
    struct CountingNotifier(AtomicUsize);

    impl super::super::Notifier for CountingNotifier {
        fn data_changed(&self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    async fn server() -> (TodoServer, Pool<Sqlite>) {
        let (server, pool, _) = server_with_notifier().await;
        (server, pool)
    }

    /// Wie `server`, gibt den Zaehler aber mit heraus.
    async fn server_with_notifier() -> (TodoServer, Pool<Sqlite>, Arc<CountingNotifier>) {
        let pool = setup().await;
        let notifier = Arc::new(CountingNotifier::default());
        (
            TodoServer::new(pool.clone(), notifier.clone()),
            pool,
            notifier,
        )
    }

    /// Wie oft bisher gemeldet wurde.
    fn notified(notifier: &CountingNotifier) -> usize {
        notifier.0.load(Ordering::SeqCst)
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

    /// Der Text aller Textbloecke einer Antwort.
    fn text_of(result: &CallToolResult) -> String {
        result
            .content
            .iter()
            .filter_map(|block| block.as_text().map(|text| text.text.clone()))
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Erfolg: kein Fehler-Flag, und der Inhalt ist JSON.
    fn ok_json(result: &CallToolResult) -> Value {
        assert_ne!(
            result.is_error,
            Some(true),
            "should be a success, got: {}",
            text_of(result)
        );
        serde_json::from_str(&text_of(result)).expect("content should be JSON")
    }

    /// Tool-Fehler: `is_error`, und der Text benennt das Problem.
    fn tool_error(result: &CallToolResult, needle: &str) -> String {
        assert_eq!(
            result.is_error,
            Some(true),
            "should be a tool error, got: {}",
            text_of(result)
        );
        let message = text_of(result);
        assert!(
            message.contains(needle),
            "message should name the problem ({needle}), got: {message}"
        );
        message
    }

    // --- list_todos ---------------------------------------------------------

    #[tokio::test]
    async fn list_todos_returns_the_todos() {
        let (server, pool) = server().await;
        let id = category(&pool, "Kundenprojekt").await;
        sqlx::query(
            "INSERT INTO todos (title, description, created_at, category_id, due_date)
             VALUES ('Angebot schreiben', 'Zeile eins\nZeile zwei', '2026-01-02T00:00:00.000Z', ?, '2026-03-01')",
        )
        .bind(id)
        .execute(&pool)
        .await
        .expect("insert todo");

        let result = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: None,
                due_before: None,
                completed_since: None,
                completed_until: None,
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["count"], 1);
        assert_eq!(json["todos"][0]["title"], "Angebot schreiben");
        assert_eq!(json["todos"][0]["description"], "Zeile eins\nZeile zwei");
        assert_eq!(json["todos"][0]["category_name"], "Kundenprojekt");
    }

    #[tokio::test]
    async fn list_todos_reports_an_unknown_category_as_a_tool_error() {
        let (server, _pool) = server().await;
        let result = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: Some("Kundenprojekt".into()),
                due_before: None,
                completed_since: None,
                completed_until: None,
            }))
            .await
            .expect("an unknown category is not a protocol error");
        tool_error(&result, "Kundenprojekt");
    }

    #[tokio::test]
    async fn list_todos_reports_a_broken_completed_date_as_a_tool_error() {
        let (server, _pool) = server().await;
        let result = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: None,
                due_before: None,
                completed_since: Some("letzte Woche".into()),
                completed_until: None,
            }))
            .await
            .expect("a broken date is not a protocol error");
        let message = tool_error(&result, "completed_since");
        assert!(message.contains("YYYY-MM-DD"), "{message}");
    }

    #[tokio::test]
    async fn update_todo_to_done_reports_completed_at_and_the_filter_finds_it() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at) VALUES ('Abhaken', '2026-11-01T10:00:00.000Z') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                status: Some("done".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert!(json["completed_at"].is_string(), "{json}");

        let today: String = sqlx::query_scalar("SELECT date('now', 'localtime')")
            .fetch_one(&pool)
            .await
            .expect("today");
        let result = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: None,
                due_before: None,
                completed_since: Some(today.clone()),
                completed_until: Some(today),
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["count"], 1);
        assert_eq!(json["todos"][0]["id"], id);
    }

    // --- add_todo -----------------------------------------------------------

    #[tokio::test]
    async fn add_todo_creates_a_todo() {
        let (server, pool) = server().await;
        category(&pool, "Intern").await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Rechnung pruefen".into(),
                description: None,
                due_date: Some("2026-04-01".into()),
                category: Some("intern".into()),
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["title"], "Rechnung pruefen");
        assert_eq!(json["status"], "todo");
        assert_eq!(json["due_date"], "2026-04-01");
        assert_eq!(json["category_name"], "Intern");
    }

    #[tokio::test]
    async fn add_todo_reports_an_unknown_category_as_a_tool_error() {
        let (server, pool) = server().await;
        category(&pool, "Intern").await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Rechnung pruefen".into(),
                description: None,
                due_date: None,
                category: Some("Urlaub".into()),
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("an unknown category is not a protocol error");
        tool_error(&result, "Urlaub");

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM todos")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0, "nothing should have been written");
    }

    // --- update_todo --------------------------------------------------------

    #[tokio::test]
    async fn update_todo_changes_only_the_given_fields() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, description, due_date)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', 'bleibt stehen', '2026-05-05') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                status: Some("done".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["title"], "Alt", "title must be untouched");
        assert_eq!(
            json["description"], "bleibt stehen",
            "description must be untouched"
        );
        assert_eq!(json["due_date"], "2026-05-05");
        assert_eq!(json["status"], "done");
        assert_eq!(json["done"], true);
    }

    /// Issue #35: Ein Modell, das sein Parameterobjekt vollstaendig ausfuellt,
    /// schickt `null` fuer alles mit, was es nicht anfassen wollte. Das darf
    /// nichts loeschen.
    #[tokio::test]
    async fn update_todo_keeps_everything_that_arrives_as_null() {
        let (server, pool) = server().await;
        let category_id = category(&pool, "iteratec").await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, description, due_date, category_id)
             VALUES ('Angebot', '2026-01-02T00:00:00.000Z', 'Notiz', '2026-09-03', ?)
             RETURNING id",
        )
        .bind(category_id)
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let params: super::UpdateTodo = serde_json::from_str(&format!(
            r#"{{"id":{id},"status":"done","description":null,"due_date":null,"category":null}}"#
        ))
        .expect("params parse");

        let result = server
            .update_todo(Parameters(params))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["status"], "done");
        assert_eq!(json["done"], true);
        assert_eq!(json["due_date"], "2026-09-03", "null must not clear");
        assert_eq!(json["category_name"], "iteratec", "null must not clear");
        assert_eq!(json["description"], "Notiz", "null must not clear");
    }

    /// Ein leerer Text ist kein Wert, und er ist erst recht kein Loeschbefehl:
    /// `""` heisst genau wie `null` "dieses Feld nicht anfassen".
    #[tokio::test]
    async fn update_todo_keeps_everything_that_arrives_as_an_empty_string() {
        let (server, pool) = server().await;
        let category_id = category(&pool, "iteratec").await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, description, due_date, category_id)
             VALUES ('Angebot', '2026-01-02T00:00:00.000Z', 'Notiz', '2026-09-03', ?)
             RETURNING id",
        )
        .bind(category_id)
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let params: super::UpdateTodo = serde_json::from_str(&format!(
            r#"{{"id":{id},"status":"done","description":"","due_date":"","category":""}}"#
        ))
        .expect("params parse");

        let result = server
            .update_todo(Parameters(params))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["status"], "done");
        assert_eq!(json["due_date"], "2026-09-03", "an empty text must not clear");
        assert_eq!(
            json["category_name"], "iteratec",
            "an empty text must not clear"
        );
        assert_eq!(json["description"], "Notiz", "an empty text must not clear");
    }

    #[tokio::test]
    async fn update_todo_clears_a_due_date_when_the_clear_flag_is_set() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, due_date)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', '2026-05-05') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                clear_due_date: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert!(json["due_date"].is_null(), "due date should be cleared");
    }

    /// Ein Widerspruch ist ein Fehler des Aufrufers, und er darf die Aufgabe
    /// nicht halb angefasst zuruecklassen.
    #[tokio::test]
    async fn update_todo_refuses_to_set_and_clear_the_same_field() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, due_date)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', '2026-05-05') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                title: Some("Neu".into()),
                due_date: Some("2026-12-24".into()),
                clear_due_date: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "clear_due_date");

        let (title, due): (String, Option<String>) =
            sqlx::query_as("SELECT title, due_date FROM todos WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .expect("select todo");
        assert_eq!(title, "Alt", "a rejected call must not write anything");
        assert_eq!(due.as_deref(), Some("2026-05-05"));
    }

    /// Jedes der drei Felder muss sich im Fehlertext selbst wiedererkennen --
    /// sonst sucht der Aufrufer den Widerspruch am falschen Feld.
    #[tokio::test]
    async fn update_todo_names_the_field_it_refuses_to_set_and_clear() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at) VALUES ('Alt', '2026-01-02T00:00:00.000Z')
             RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let description = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                description: Some("Notiz".into()),
                clear_description: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&description, "clear_description");

        let category = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                category: Some("Kundenprojekt".into()),
                clear_category: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&category, "clear_category");
    }

    #[tokio::test]
    async fn update_todo_takes_a_todo_out_of_its_category() {
        let (server, pool) = server().await;
        let category_id = category(&pool, "Kundenprojekt").await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, category_id)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', ?) RETURNING id",
        )
        .bind(category_id)
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                clear_category: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert!(json["category_id"].is_null(), "category should be cleared");
        assert!(json["category_name"].is_null());
    }

    /// `false` ist kein Loeschbefehl, sondern ein ausgeschriebenes "nein".
    #[tokio::test]
    async fn update_todo_leaves_everything_alone_on_a_false_flag() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, description, due_date)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', 'Notiz', '2026-05-05') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                status: Some("done".into()),
                clear_description: Some(false),
                clear_due_date: Some(false),
                clear_category: Some(false),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["due_date"], "2026-05-05");
        assert_eq!(json["description"], "Notiz");
    }

    /// Die alte API unterschied `null` von einem fehlenden Feld. Sie tut es
    /// nicht mehr: beides heisst "unveraendert", und nur das Flag leert.
    #[test]
    fn null_and_a_missing_field_both_mean_leave_it_alone() {
        let with_nulls: super::UpdateTodo =
            serde_json::from_str(r#"{"id":1,"due_date":null,"category":null}"#)
                .expect("null parses");
        assert_eq!(with_nulls.due_date, None, "null must not mean: clear it");
        assert_eq!(with_nulls.category, None, "null must not mean: clear it");

        let missing: super::UpdateTodo =
            serde_json::from_str(r#"{"id":1,"status":"done"}"#).expect("missing fields parse");
        assert_eq!(missing.due_date, None);
        assert_eq!(missing.category, None);

        let cleared: super::UpdateTodo =
            serde_json::from_str(r#"{"id":1,"clear_due_date":true}"#).expect("the flag parses");
        assert_eq!(cleared.clear_due_date, Some(true));

        let set: super::UpdateTodo =
            serde_json::from_str(r#"{"id":1,"due_date":"2026-12-24"}"#).expect("a value parses");
        assert_eq!(set.due_date.as_deref(), Some("2026-12-24"));
    }

    #[tokio::test]
    async fn update_todo_reports_an_unknown_id_as_a_tool_error() {
        let (server, _pool) = server().await;
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: 404,
                title: Some("Neu".into()),
                ..Default::default()
            }))
            .await
            .expect("an unknown id is not a protocol error");
        tool_error(&result, "404");
    }

    // --- delete_todo --------------------------------------------------------

    #[tokio::test]
    async fn delete_todo_moves_the_todo_to_the_trash() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at) VALUES ('Weg damit', '2026-01-02T00:00:00.000Z')
             RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .delete_todo(Parameters(super::DeleteTodo { id }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["title"], "Weg damit");

        // Weich geloescht: die Zeile bleibt stehen, nur mit einem Zeitstempel.
        let stamp: Option<String> = sqlx::query_scalar("SELECT deleted_at FROM todos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("row");
        assert!(stamp.is_some(), "the row must survive with a deleted_at stamp");
    }

    #[tokio::test]
    async fn delete_todo_reports_an_id_already_in_the_trash_as_a_tool_error() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at) VALUES ('Weg damit', '2026-01-02T00:00:00.000Z')
             RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        server
            .delete_todo(Parameters(super::DeleteTodo { id }))
            .await
            .expect("first delete");
        let result = server
            .delete_todo(Parameters(super::DeleteTodo { id }))
            .await
            .expect("a second delete is not a protocol error");

        tool_error(&result, &id.to_string());
    }

    #[tokio::test]
    async fn delete_todo_reports_an_unknown_id_as_a_tool_error() {
        let (server, _pool) = server().await;
        let result = server
            .delete_todo(Parameters(super::DeleteTodo { id: 7 }))
            .await
            .expect("an unknown id is not a protocol error");
        tool_error(&result, "7");
    }

    // --- list_categories ----------------------------------------------------

    #[tokio::test]
    async fn list_categories_returns_them_sorted() {
        let (server, pool) = server().await;
        category(&pool, "Ärzte").await;
        category(&pool, "Backoffice").await;
        category(&pool, "Admin").await;

        let result = server.list_categories().await.expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["count"], 3);
        assert_eq!(json["categories"][0]["name"], "Admin");
        assert_eq!(json["categories"][1]["name"], "Ärzte");
        assert_eq!(json["categories"][2]["name"], "Backoffice");
    }

    /// `list_categories` nimmt keine Parameter, also kann der Aufrufer nichts
    /// falsch machen -- der einzige Fehler ist die Datenbank. Der muss die
    /// andere Haelfte der Abbildung nehmen: `Err`, nicht `is_error`.
    #[tokio::test]
    async fn a_broken_database_is_a_protocol_error_not_a_tool_error() {
        let (server, pool) = server().await;
        sqlx::query("DROP TABLE categories")
            .execute(&pool)
            .await
            .expect("drop table");
        let result = server.list_categories().await;
        assert!(
            result.is_err(),
            "a database failure the caller cannot act on must be a protocol error"
        );
    }

    // --- get_week_time ------------------------------------------------------

    #[tokio::test]
    async fn get_week_time_normalises_to_the_monday_and_sums_the_week() {
        let (server, pool) = server().await;
        let id = category(&pool, "Kundenprojekt").await;
        for slot in 36..40 {
            sqlx::query("INSERT INTO time_slots (date, slot, category_id, note) VALUES (?, ?, ?, '')")
                .bind("2026-09-02")
                .bind(slot)
                .bind(id)
                .execute(&pool)
                .await
                .expect("insert slot");
        }

        // Sonntag, 2026-09-06 -- gehoert zur Woche ab Montag, 2026-08-31.
        let result = server
            .get_week_time(Parameters(super::GetWeekTime {
                date: "2026-09-06".into(),
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["monday"], "2026-08-31");
        assert_eq!(json["total_slots"], 4);
        assert_eq!(json["total_duration"], "1:00");
        assert_eq!(json["totals"][0]["category_name"], "Kundenprojekt");
        assert_eq!(json["slots"][0]["time"], "09:00");
    }

    #[tokio::test]
    async fn get_week_time_reports_a_malformed_date_as_a_tool_error() {
        let (server, _pool) = server().await;
        let result = server
            .get_week_time(Parameters(super::GetWeekTime {
                date: "naechste Woche".into(),
            }))
            .await
            .expect("a malformed date is not a protocol error");
        tool_error(&result, "YYYY-MM-DD");
    }

    // --- book_time ----------------------------------------------------------

    #[tokio::test]
    async fn book_time_books_a_run_of_quarter_hours() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "09:00".into(),
                to: "10:00".into(),
                category: "kundenprojekt".into(),
                note: Some("Angebot".into()),
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["slot_count"], 4);
        assert_eq!(json["duration"], "1:00");
        assert_eq!(json["from"], "09:00");
        assert_eq!(json["to"], "10:00");
        assert_eq!(json["category_name"], "Kundenprojekt");

        let slots: Vec<(i64, String)> =
            sqlx::query_as("SELECT slot, note FROM time_slots WHERE date = ? ORDER BY slot")
                .bind("2026-09-02")
                .fetch_all(&pool)
                .await
                .expect("read slots");
        assert_eq!(slots.len(), 4);
        assert_eq!(slots.first().map(|s| s.0), Some(36));
        assert!(slots.iter().all(|s| s.1 == "Angebot"));
    }

    #[tokio::test]
    async fn book_time_books_onto_a_todo_and_names_it() {
        let (server, pool) = server().await;
        category(&pool, "Intern").await;
        let todo: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at) VALUES ('Login reparieren', '2026-01-01T00:00:00.000Z') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "09:00".into(),
                to: "09:30".into(),
                category: "Intern".into(),
                note: None,
                todo_id: Some(todo),
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["todo_id"], todo);
        assert_eq!(json["todo_title"], "Login reparieren");

        let week = server
            .get_week_time(Parameters(super::GetWeekTime {
                date: "2026-09-02".into(),
            }))
            .await
            .expect("no protocol error");
        let week = ok_json(&week);
        assert_eq!(week["slots"][0]["todo_id"], todo);
        assert_eq!(week["slots"][0]["todo_title"], "Login reparieren");
    }

    #[tokio::test]
    async fn book_time_reports_an_unknown_todo_as_a_tool_error() {
        let (server, pool, notifier) = server_with_notifier().await;
        category(&pool, "Intern").await;
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "09:00".into(),
                to: "09:30".into(),
                category: "Intern".into(),
                note: None,
                todo_id: Some(4711),
            }))
            .await
            .expect("an unknown todo is a tool error, not a protocol error");
        tool_error(&result, "4711");
        assert_eq!(notified(&notifier), 0, "nothing was written");
    }

    #[tokio::test]
    async fn get_week_time_reports_null_without_a_todo() {
        let (server, pool) = server().await;
        category(&pool, "Intern").await;
        server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "09:00".into(),
                to: "09:15".into(),
                category: "Intern".into(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        let week = server
            .get_week_time(Parameters(super::GetWeekTime {
                date: "2026-09-02".into(),
            }))
            .await
            .expect("no protocol error");
        let week = ok_json(&week);
        assert!(week["slots"][0]["todo_id"].is_null());
        assert!(week["slots"][0]["todo_title"].is_null());
    }

    #[tokio::test]
    async fn book_time_reports_a_time_off_the_quarter_hour_as_a_tool_error() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "09:07".into(),
                to: "10:00".into(),
                category: "Kundenprojekt".into(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("a malformed time is not a protocol error");
        tool_error(&result, "Viertelstunde");

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM time_slots")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0, "nothing should have been written");
    }

    // --- Die Meldung an die Oberflaeche --------------------------------------

    #[tokio::test]
    async fn a_write_tells_the_ui_to_reload() {
        let (server, _pool, notifier) = server_with_notifier().await;
        server
            .add_todo(Parameters(super::AddTodo {
                title: "Rechnung pruefen".into(),
                description: None,
                due_date: None,
                category: None,
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(notified(&notifier), 1);

        server
            .update_todo(Parameters(super::UpdateTodo {
                id: 1,
                title: Some("Rechnung bezahlen".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(notified(&notifier), 2);

        server
            .delete_todo(Parameters(super::DeleteTodo { id: 1 }))
            .await
            .expect("no protocol error");
        assert_eq!(notified(&notifier), 3);
    }

    #[tokio::test]
    async fn book_time_tells_the_ui_to_reload() {
        let (server, pool, notifier) = server_with_notifier().await;
        category(&pool, "Intern").await;
        server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "09:00".into(),
                to: "10:00".into(),
                category: "Intern".into(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(notified(&notifier), 1);
    }

    #[tokio::test]
    async fn a_read_tells_the_ui_nothing() {
        let (server, _pool, notifier) = server_with_notifier().await;
        server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: None,
                due_before: None,
                completed_since: None,
                completed_until: None,
            }))
            .await
            .expect("no protocol error");
        server
            .list_categories()
            .await
            .expect("no protocol error");
        server
            .get_week_time(Parameters(super::GetWeekTime {
                date: "2026-09-02".into(),
            }))
            .await
            .expect("no protocol error");
        assert_eq!(notified(&notifier), 0);
    }

    /// Ein Nachladen, dem kein Schreiben vorausging, waere eine Falschaussage
    /// ueber den Zustand -- die Oberflaeche wuerde sich neu laden, obwohl sich
    /// nichts geaendert hat.
    #[tokio::test]
    async fn a_failed_write_tells_the_ui_nothing() {
        let (server, _pool, notifier) = server_with_notifier().await;

        // Kategorie gibt es nicht: Tool-Fehler, nichts geschrieben.
        server
            .add_todo(Parameters(super::AddTodo {
                title: "Rechnung pruefen".into(),
                description: None,
                due_date: None,
                category: Some("Kundenprojekt".into()),
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("an unknown category is not a protocol error");

        // Id gibt es nicht.
        server
            .update_todo(Parameters(super::UpdateTodo {
                id: 404,
                title: Some("egal".into()),
                ..Default::default()
            }))
            .await
            .expect("an unknown id is not a protocol error");

        server
            .delete_todo(Parameters(super::DeleteTodo { id: 404 }))
            .await
            .expect("an unknown id is not a protocol error");

        // Ende vor Beginn: die Pruefung greift, bevor der Store ueberhaupt
        // gerufen wird.
        server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "10:00".into(),
                to: "09:00".into(),
                category: "Intern".into(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("an empty range is not a protocol error");

        // Auch eine unbrauchbare Uhrzeit, die schon in `book_time` selbst
        // abgefangen wird und den Store nie erreicht.
        server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "neun".into(),
                to: "10:00".into(),
                category: "Intern".into(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("a malformed time is not a protocol error");

        assert_eq!(notified(&notifier), 0);
    }

    // --- Robustheit ---------------------------------------------------------

    /// Ein Panic in einem Tool erzeugt gar keine Antwort: der Client wartet in
    /// sein eigenes Timeout und sieht einen toten Server. Also darf feindliche
    /// Eingabe hoechstens einen Fehler erzeugen -- nie einen Panic.
    #[tokio::test]
    async fn hostile_input_never_panics() {
        let (server, _pool) = server().await;

        let empty_title = server
            .add_todo(Parameters(super::AddTodo {
                title: "   ".into(),
                description: None,
                due_date: None,
                category: None,
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        tool_error(&empty_title, "Titel");

        let negative_id = server
            .delete_todo(Parameters(super::DeleteTodo { id: -1 }))
            .await
            .expect("no protocol error");
        tool_error(&negative_id, "-1");

        let huge_id = server
            .update_todo(Parameters(super::UpdateTodo {
                id: i64::MIN,
                title: Some("x".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(huge_id.is_error, Some(true));

        let bad_due = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: None,
                due_before: Some("irgendwann".into()),
                completed_since: None,
                completed_until: None,
            }))
            .await
            .expect("no protocol error");
        tool_error(&bad_due, "YYYY-MM-DD");

        let backwards = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-02".into(),
                from: "12:00".into(),
                to: "09:00".into(),
                category: "Egal".into(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(backwards.is_error, Some(true));

        let empty_time = server
            .book_time(Parameters(super::BookTime {
                date: String::new(),
                from: String::new(),
                to: String::new(),
                category: String::new(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(empty_time.is_error, Some(true));
    }

    // --- Der Router ---------------------------------------------------------

    #[test]
    fn the_router_lists_all_seven_tools_with_documented_parameters() {
        let tools = TodoServer::tool_router().list_all();
        let names: Vec<&str> = tools.iter().map(|tool| tool.name.as_ref()).collect();
        assert_eq!(
            names,
            [
                "add_todo",
                "book_time",
                "delete_todo",
                "get_week_time",
                "list_categories",
                "list_todos",
                "update_todo",
            ]
        );
        for tool in &tools {
            assert!(
                tool.description.as_ref().is_some_and(|d| !d.is_empty()),
                "{} needs a description",
                tool.name
            );
            // Die Doc-Kommentare der Felder sind die Doku, die das Modell liest.
            if let Some(properties) = tool.input_schema.get("properties") {
                let properties = properties.as_object().expect("properties is an object");
                for (field, schema) in properties {
                    assert!(
                        schema.get("description").is_some(),
                        "{}.{field} needs a description in the schema",
                        tool.name
                    );
                }
            }
        }
    }

    // --- Getrimmte Eingaben -------------------------------------------------

    /// Ein Datum mit Leerraum drumherum wurde bisher angenommen, eine Uhrzeit
    /// nicht. Beides geht denselben Weg, also gilt dieselbe Regel.
    #[tokio::test]
    async fn book_time_trims_its_string_fields() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;

        let result = server
            .book_time(Parameters(super::BookTime {
                date: " 2026-09-07 ".to_string(),
                from: " 09:00 ".to_string(),
                to: " 10:00 ".to_string(),
                category: " Kundenprojekt ".to_string(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["from"], "09:00");
        assert_eq!(json["to"], "10:00");
        assert_eq!(json["slot_count"], 4);
    }

    #[tokio::test]
    async fn book_time_still_refuses_a_time_that_is_not_a_quarter_hour() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;

        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-07".to_string(),
                from: " 09:07 ".to_string(),
                to: "10:00".to_string(),
                category: "Kundenprojekt".to_string(),
                note: None,
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Viertelstunde");
    }

    #[tokio::test]
    async fn get_week_time_trims_its_date() {
        let (server, _pool) = server().await;
        let result = server
            .get_week_time(Parameters(super::GetWeekTime {
                date: " 2026-09-07 ".to_string(),
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["monday"], "2026-09-07");
    }

    // --- Grenzen fuer freien Text -------------------------------------------

    /// Ein Titel aus `count` Zeichen.
    fn long(count: usize) -> String {
        "a".repeat(count)
    }

    fn add_todo_params(title: &str) -> super::AddTodo {
        super::AddTodo {
            title: title.to_string(),
            description: None,
            due_date: None,
            category: None,
            r#type: None,
            tags: None,
            recurrence: None,
        }
    }

    #[tokio::test]
    async fn add_todo_refuses_a_title_over_the_limit_and_names_it() {
        let (server, pool) = server().await;
        let result = server
            .add_todo(Parameters(add_todo_params(&long(super::MAX_TITLE_CHARS + 1))))
            .await
            .expect("no protocol error");
        let message = tool_error(&result, "Titel");
        assert!(
            message.contains(&super::MAX_TITLE_CHARS.to_string()),
            "the message should name the limit, got: {message}"
        );

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM todos")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0, "nothing should have been written");
    }

    #[tokio::test]
    async fn add_todo_accepts_a_title_right_at_the_limit() {
        let (server, _pool) = server().await;
        let title = long(super::MAX_TITLE_CHARS);
        let result = server
            .add_todo(Parameters(add_todo_params(&title)))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["title"], title);
    }

    /// Die Grenze zaehlt Zeichen, nicht Bytes -- sonst haette ein deutscher
    /// Titel nur die halbe Laenge zur Verfuegung.
    #[tokio::test]
    async fn the_title_limit_counts_characters_not_bytes() {
        let (server, _pool) = server().await;
        let title = "\u{e4}".repeat(super::MAX_TITLE_CHARS);
        assert!(title.len() > super::MAX_TITLE_CHARS, "the byte length is larger");
        let result = server
            .add_todo(Parameters(add_todo_params(&title)))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["title"], title);
    }

    #[tokio::test]
    async fn add_todo_refuses_control_characters_in_the_title() {
        let (server, _pool) = server().await;
        // Ein Nullbyte wird gespeichert und als Leerzeichen gerendert, ein
        // Zeilenumbruch ueberlebt die Speicherung ebenso. Beides wird
        // abgelehnt statt entfernt: eine stillschweigend veraenderte Eingabe
        // ist schlimmer als eine Absage, dieselbe Regel wie bei "09:07".
        for bad in ["Titel\u{0}mit Null", "Zeile eins\nZeile zwei", "Tab\there"] {
            let result = server
                .add_todo(Parameters(add_todo_params(bad)))
                .await
                .expect("no protocol error");
            tool_error(&result, "Steuerzeichen");
        }
    }

    #[tokio::test]
    async fn update_todo_refuses_an_over_long_title() {
        let (server, pool) = server().await;
        sqlx::query("INSERT INTO todos (title, created_at) VALUES ('Alt', '2026-01-01T00:00:00.000Z')")
            .execute(&pool)
            .await
            .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: 1,
                title: Some(long(super::MAX_TITLE_CHARS + 1)),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Titel");

        let title: String = sqlx::query_scalar("SELECT title FROM todos WHERE id = 1")
            .fetch_one(&pool)
            .await
            .expect("title");
        assert_eq!(title, "Alt", "nothing should have been written");
    }

    #[tokio::test]
    async fn book_time_refuses_an_over_long_note() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-07".to_string(),
                from: "09:00".to_string(),
                to: "10:00".to_string(),
                category: "Kundenprojekt".to_string(),
                note: Some(long(super::MAX_NOTE_CHARS + 1)),
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        let message = tool_error(&result, "Notiz");
        assert!(
            message.contains(&super::MAX_NOTE_CHARS.to_string()),
            "the message should name the limit, got: {message}"
        );

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM time_slots")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0, "nothing should have been written");
    }

    #[tokio::test]
    async fn book_time_accepts_a_note_right_at_the_limit() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-07".to_string(),
                from: "09:00".to_string(),
                to: "09:15".to_string(),
                category: "Kundenprojekt".to_string(),
                note: Some(long(super::MAX_NOTE_CHARS)),
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        ok_json(&result);
    }

    #[tokio::test]
    async fn book_time_refuses_control_characters_in_the_note() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let result = server
            .book_time(Parameters(super::BookTime {
                date: "2026-09-07".to_string(),
                from: "09:00".to_string(),
                to: "09:15".to_string(),
                category: "Kundenprojekt".to_string(),
                note: Some("Notiz\u{0}mit Null".to_string()),
                todo_id: None,
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Steuerzeichen");
    }

    #[tokio::test]
    async fn a_category_name_beyond_the_limit_is_refused_before_it_is_echoed_back() {
        let (server, _pool) = server().await;
        // Ohne Grenze wandert der ganze Name in die Absage ("Es gibt keine
        // Kategorie \"...\"") und blaeht die Antwort auf die Groesse der
        // Anfrage auf.
        let result = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: Some(long(super::MAX_CATEGORY_CHARS + 1)),
                due_before: None,
                completed_since: None,
                completed_until: None,
            }))
            .await
            .expect("no protocol error");
        let message = tool_error(&result, "Kategoriename");
        assert!(
            message.len() < super::MAX_CATEGORY_CHARS * 2,
            "the message must not repeat the whole name, got {} bytes",
            message.len()
        );
    }

    #[tokio::test]
    async fn a_category_name_with_control_characters_is_refused() {
        let (server, pool) = server().await;
        category(&pool, "Kundenprojekt").await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Angebot".to_string(),
                description: None,
                due_date: None,
                category: Some("Kunden\u{0}projekt".to_string()),
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Steuerzeichen");
    }

    // --- check_multiline -----------------------------------------------------

    #[test]
    fn a_line_break_is_allowed_in_a_multiline_field() {
        assert!(super::check_multiline("Die Beschreibung", "Zeile eins\nZeile zwei", 100).is_ok());
    }

    #[test]
    fn other_control_characters_stay_forbidden_in_a_multiline_field() {
        for (input, name) in [("a\rb", "carriage return"), ("a\tb", "tab"), ("a\0b", "nul")] {
            let error = super::check_multiline("Die Beschreibung", input, 100)
                .expect_err(&format!("{name} must be rejected"));
            assert!(error.contains("Steuerzeichen"), "got: {error}");
        }
    }

    #[test]
    fn the_message_names_the_line_break_that_is_allowed() {
        let error = super::check_multiline("Die Beschreibung", "a\rb", 100).expect_err("rejected");
        assert!(error.contains("\\n"), "got: {error}");
    }

    #[test]
    fn a_multiline_field_has_a_length_limit() {
        let error = super::check_multiline("Die Beschreibung", &"z".repeat(101), 100)
            .expect_err("too long");
        assert!(error.contains("101"), "got: {error}");
        assert!(error.contains("100"), "got: {error}");
    }

    #[test]
    fn the_description_limit_is_generous_but_finite() {
        assert!(super::check_multiline(
            "Die Beschreibung",
            &"z".repeat(super::MAX_DESCRIPTION_CHARS),
            super::MAX_DESCRIPTION_CHARS
        )
        .is_ok());
        assert!(super::check_multiline(
            "Die Beschreibung",
            &"z".repeat(super::MAX_DESCRIPTION_CHARS + 1),
            super::MAX_DESCRIPTION_CHARS
        )
        .is_err());
    }

    // --- Die Beschreibung an den Tools ---------------------------------------

    #[tokio::test]
    async fn add_todo_stores_a_multiline_description() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Angebot".into(),
                description: Some("Zeile eins\nZeile zwei".into()),
                due_date: None,
                category: None,
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(
            ok_json(&result)["description"],
            "Zeile eins\nZeile zwei"
        );
    }

    #[tokio::test]
    async fn add_todo_refuses_an_over_long_description() {
        let (server, pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Angebot".into(),
                description: Some(long(super::MAX_DESCRIPTION_CHARS + 1)),
                due_date: None,
                category: None,
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        let message = tool_error(&result, "Beschreibung");
        assert!(
            message.contains(&super::MAX_DESCRIPTION_CHARS.to_string()),
            "the message should name the limit, got: {message}"
        );

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM todos")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0, "nothing should have been written");
    }

    #[tokio::test]
    async fn add_todo_refuses_a_carriage_return_in_the_description() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Angebot".into(),
                description: Some("a\rb".into()),
                due_date: None,
                category: None,
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Steuerzeichen");
    }

    #[tokio::test]
    async fn update_todo_sets_and_clears_the_description() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, description)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', 'alt') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                description: Some("neu\nmit Umbruch".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["description"], "neu\nmit Umbruch");

        let cleared = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                clear_description: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&cleared)["description"], "");
    }

    #[tokio::test]
    async fn update_todo_refuses_an_over_long_description() {
        let (server, pool) = server().await;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, description)
             VALUES ('Alt', '2026-01-02T00:00:00.000Z', 'alt') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .expect("insert todo");

        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                description: Some(long(super::MAX_DESCRIPTION_CHARS + 1)),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Beschreibung");

        let description: String = sqlx::query_scalar("SELECT description FROM todos WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .expect("description");
        assert_eq!(description, "alt", "nothing should have been written");
    }

    #[tokio::test]
    async fn add_todo_creates_a_todo_with_a_type() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Login kaputt".to_string(),
                description: None,
                due_date: None,
                category: None,
                r#type: Some("bug".to_string()),
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["type"], "bug");
    }

    #[tokio::test]
    async fn add_todo_defaults_the_type_to_task() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Ohne Typ".to_string(),
                description: None,
                due_date: None,
                category: None,
                r#type: None,
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["type"], "task");
    }

    #[tokio::test]
    async fn add_todo_reports_an_unknown_type_as_a_tool_error() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                title: "Egal".to_string(),
                description: None,
                due_date: None,
                category: None,
                r#type: Some("epic".to_string()),
                tags: None,
                recurrence: None,
            }))
            .await
            .expect("no protocol error");
        // Ein Tool-Fehler, kein McpError: nur so liest das Modell, was erlaubt ist.
        let message = tool_error(&result, "epic");
        assert!(message.contains("bug, task, story"), "{message}");
    }

    #[tokio::test]
    async fn update_todo_changes_the_type() {
        let (server, pool) = server().await;
        let todo = store::add_todo(&pool, "Wird Story", None, None, None, None)
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                r#type: Some("story".to_string()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["type"], "story");
    }

    #[tokio::test]
    async fn update_todo_keeps_the_type_when_it_arrives_as_null() {
        let (server, pool) = server().await;
        let todo = store::add_todo(&pool, "Bleibt Bug", None, None, None, Some("bug"))
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                title: Some("Neuer Titel".to_string()),
                r#type: None,
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["type"], "bug");
    }

    // --- Tags ---------------------------------------------------------------

    #[tokio::test]
    async fn add_todo_stores_normalized_tags() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                tags: Some(vec!["Frontend".into(), "UX Review".into(), "frontend".into()]),
                ..add_todo_params("Mit Tags")
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["tags"], serde_json::json!(["frontend", "ux-review"]));
    }

    #[tokio::test]
    async fn add_todo_refuses_an_over_long_tag_and_writes_nothing() {
        let (server, pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                tags: Some(vec!["x".repeat(41)]),
                ..add_todo_params("Zu lang")
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "40");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM todos")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn add_todo_refuses_a_tag_with_control_characters() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                tags: Some(vec!["a\tb".into()]),
                ..add_todo_params("Tab")
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "Steuerzeichen");
    }

    #[test]
    fn check_tags_refuses_an_over_long_raw_tag_before_normalizing() {
        // Normalisiert bliebe nur "a" uebrig -- die Grenze greift vorher, damit
        // kein Aufrufer beliebig viel Text durch NFC schicken kann.
        let raw = format!("a{}", "\u{feff}".repeat(250));
        let error = super::check_tags(&[raw]).expect_err("raw tag too long");
        assert!(error.contains("ist kein Tag"), "{error}");
        assert!(error.contains("40"), "{error}");
    }

    #[test]
    fn check_tags_refuses_too_many_raw_entries_even_if_they_collapse() {
        // 101 Mal dasselbe Tag waere nach dem Entdoppeln eines.
        let raw: Vec<String> = (0..101).map(|_| "a".to_string()).collect();
        let error = super::check_tags(&raw).expect_err("too many raw entries");
        assert!(error.contains("20"), "{error}");
    }

    #[test]
    fn check_tags_accepts_a_hundred_raw_entries_that_collapse() {
        let raw: Vec<String> = (0..100).map(|_| "a".to_string()).collect();
        assert_eq!(super::check_tags(&raw).expect("100 is the limit"), vec!["a"]);
    }

    #[tokio::test]
    async fn add_todo_refuses_more_than_twenty_tags() {
        let (server, _pool) = server().await;
        let many: Vec<String> = (0..21).map(|i| format!("tag{i}")).collect();
        let result = server
            .add_todo(Parameters(super::AddTodo {
                tags: Some(many),
                ..add_todo_params("Viele")
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "20");
    }

    #[tokio::test]
    async fn update_todo_replaces_the_tags() {
        let (server, pool) = server().await;
        let todo = store::add_todo_tagged(&pool, "T", None, None, None, None, &["alt".into()])
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                tags: Some(vec!["neu".into()]),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["tags"], serde_json::json!(["neu"]));
    }

    /// Issue #35 auch fuer Tags: ein leeres Array ist "nicht angegeben".
    #[tokio::test]
    async fn update_todo_keeps_the_tags_on_an_empty_list() {
        let (server, pool) = server().await;
        let todo = store::add_todo_tagged(&pool, "T", None, None, None, None, &["alt".into()])
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                title: Some("Neu".into()),
                tags: Some(Vec::new()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["tags"], serde_json::json!(["alt"]));
    }

    #[tokio::test]
    async fn update_todo_clears_the_tags_with_the_flag() {
        let (server, pool) = server().await;
        let todo = store::add_todo_tagged(&pool, "T", None, None, None, None, &["alt".into()])
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                clear_tags: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["tags"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn update_todo_refuses_to_set_and_clear_the_tags() {
        let (server, pool) = server().await;
        let todo = store::add_todo(&pool, "T", None, None, None, None)
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                tags: Some(vec!["a".into()]),
                clear_tags: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "clear_tags");
    }

    // --- Wiederkehrende Aufgaben -------------------------------------------

    async fn insert_recurring(pool: &sqlx::Pool<sqlx::Sqlite>) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO todos (title, created_at, due_date, recurrence)
             VALUES ('Timesheet', '2026-01-02T00:00:00.000Z', '2999-01-04', 'weekly') RETURNING id",
        )
        .fetch_one(pool)
        .await
        .expect("insert todo")
    }

    #[tokio::test]
    async fn list_todos_reports_the_recurrence() {
        let (server, pool) = server().await;
        insert_recurring(&pool).await;
        let result = server
            .list_todos(Parameters(super::ListTodos {
                status: None,
                category: None,
                due_before: None,
                completed_since: None,
                completed_until: None,
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["todos"][0]["recurrence"], "weekly");
    }

    #[tokio::test]
    async fn add_todo_takes_a_recurrence_but_only_with_a_due_date() {
        let (server, _pool) = server().await;
        let result = server
            .add_todo(Parameters(super::AddTodo {
                recurrence: Some("monthly".into()),
                ..add_todo_params("Ohne Datum")
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "due_date");

        let result = server
            .add_todo(Parameters(super::AddTodo {
                due_date: Some("2026-12-31".into()),
                recurrence: Some("monthly".into()),
                ..add_todo_params("Reisekosten")
            }))
            .await
            .expect("no protocol error");
        assert_eq!(ok_json(&result)["recurrence"], "monthly");
    }

    #[tokio::test]
    async fn update_todo_names_the_allowed_recurrences() {
        let (server, pool) = server().await;
        let id = insert_recurring(&pool).await;
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                recurrence: Some("biweekly".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "daily, weekdays, weekly, monthly, yearly");
    }

    #[tokio::test]
    async fn update_todo_refuses_to_set_and_clear_the_recurrence() {
        let (server, pool) = server().await;
        let id = insert_recurring(&pool).await;
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                recurrence: Some("daily".into()),
                clear_recurrence: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        tool_error(&result, "clear_recurrence");
    }

    #[tokio::test]
    async fn update_todo_clears_the_recurrence_with_the_flag() {
        let (server, pool) = server().await;
        let id = insert_recurring(&pool).await;
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                clear_recurrence: Some(true),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        assert!(ok_json(&result)["recurrence"].is_null());
    }

    #[tokio::test]
    async fn completing_a_recurring_todo_reports_the_follow_up() {
        let (server, pool) = server().await;
        let id = insert_recurring(&pool).await;
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id,
                status: Some("done".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert_eq!(json["id"], id, "the todo itself stays flat in the result");
        assert_eq!(json["status"], "done");
        assert!(json["recurrence"].is_null());
        assert_eq!(json["follow_up"]["title"], "Timesheet");
        assert_eq!(json["follow_up"]["due_date"], "2999-01-11");
        assert_eq!(json["follow_up"]["recurrence"], "weekly");
        assert_eq!(json["follow_up"]["status"], "todo");
    }

    #[tokio::test]
    async fn update_todo_reports_no_follow_up_for_a_one_off_todo() {
        let (server, pool) = server().await;
        let todo = store::add_todo(&pool, "T", None, None, None, None)
            .await
            .expect("add");
        let result = server
            .update_todo(Parameters(super::UpdateTodo {
                id: todo.id,
                status: Some("done".into()),
                ..Default::default()
            }))
            .await
            .expect("no protocol error");
        let json = ok_json(&result);
        assert!(json.get("follow_up").is_some_and(|v| v.is_null()));
    }
}

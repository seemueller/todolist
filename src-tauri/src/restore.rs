//! Import einer exportierten Datei: ersetzt alle Daten in einer Transaktion.
//!
//! Das Frontend prueft die Datei schon (`parseBackup` in src/backupFormat.ts)
//! und schickt die bereinigten Daten. Dieser Command prueft die Invarianten,
//! an denen die Datenbank haengt, trotzdem noch einmal -- er ist von aussen
//! aufrufbar und darf sich nicht darauf verlassen, wer ihn ruft.
//!
//! Wer eine Spalte hinzufuegt, zieht sie hier mit (siehe AGENTS.md): Feld mit
//! `#[serde(default)]` bzw. `Option`, damit aeltere Dateien lesbar bleiben, und
//! im INSERT. Unbekannte Felder ignoriert serde von sich aus.

use std::collections::HashSet;

use serde::Deserialize;
use sqlx::{Pool, Sqlite};
use unicode_normalization::UnicodeNormalization;

use crate::mcp::store::category_name_key;
use crate::tags;

const STATUSES: [&str; 4] = ["waiting", "todo", "in_progress", "done"];
const TYPES: [&str; 3] = ["bug", "task", "story"];
const TIME_KINDS: [&str; 3] = ["none", "internal", "external"];
/// 24 Stunden zu je vier Viertelstunden, `SLOTS_PER_DAY` in src/timeSlots.ts.
const SLOTS_PER_DAY: i64 = 96;
/// Hoechste Sollzeit je Tag in Viertelstunden, `MAX_TARGET_SLOTS` in
/// src/timeSlots.ts (`clampTarget`).
const MAX_TARGET_SLOTS: i64 = 64;

#[derive(Deserialize)]
pub struct BackupCategory {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub created_at: String,
    pub time_kind: String,
}

#[derive(Deserialize)]
pub struct BackupTodo {
    pub id: i64,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub status: String,
    #[serde(rename = "type")]
    pub todo_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: String,
    pub due_date: Option<String>,
    pub category_id: Option<i64>,
    #[serde(default)]
    pub board_order: f64,
    pub deleted_at: Option<String>,
    /// Ab 0.23; in aelteren Dateien fehlend, dann `NULL`.
    #[serde(default)]
    pub completed_at: Option<String>,
    /// Ab 0.23; nur zusammen mit `due_date`.
    #[serde(default)]
    pub recurrence: Option<String>,
    /// Ankertag 1-31 der Wiederholung; fehlend oder null heisst: Tag der
    /// Faelligkeit.
    #[serde(default)]
    pub recurrence_anchor: Option<i64>,
}

#[derive(Deserialize)]
pub struct BackupTimeSlot {
    pub date: String,
    pub slot: i64,
    pub category_id: i64,
    #[serde(default)]
    pub note: String,
    /// Ab 0.23. Muss auf keine vorhandene Aufgabe zeigen: eine Buchung
    /// ueberlebt ihre Aufgabe, wie in der Datenbank (kein Fremdschluessel).
    #[serde(default)]
    pub todo_id: Option<i64>,
}

#[derive(Deserialize)]
pub struct BackupTimeSettings {
    pub target_slots_per_day: i64,
    pub show_weekend: bool,
}

/// Die Felder heissen wie in der Datei und wie die Spalten. Tauris
/// camelCase-Umwandlung betrifft nur die Argumentnamen des Commands.
#[derive(Deserialize)]
pub struct BackupData {
    pub categories: Vec<BackupCategory>,
    pub todos: Vec<BackupTodo>,
    pub time_slots: Vec<BackupTimeSlot>,
    pub time_settings: BackupTimeSettings,
}

/// Was nach der Pruefung geschrieben wird: Namen kanonisch, Schluessel
/// berechnet, Tags normalisiert.
struct Prepared {
    data: BackupData,
    category_keys: Vec<String>,
    todo_tags: Vec<Vec<String>>,
}

fn one_of(where_: &str, field: &str, value: &str, allowed: &[&str]) -> Result<(), String> {
    if allowed.contains(&value) {
        return Ok(());
    }
    Err(format!(
        "{where_}: \"{field}\" ist \"{value}\"; erlaubt sind {}.",
        allowed.join(", ")
    ))
}

fn validate(mut data: BackupData) -> Result<Prepared, String> {
    let mut category_ids = HashSet::new();
    let mut seen_keys = HashSet::new();
    let mut category_keys = Vec::with_capacity(data.categories.len());
    for (index, category) in data.categories.iter_mut().enumerate() {
        let where_ = format!("Kategorie {}", index + 1);
        if !category_ids.insert(category.id) {
            return Err(format!("{where_}: die Id {} kommt mehrfach vor.", category.id));
        }
        category.name = category.name.nfc().collect::<String>().trim().to_string();
        if category.name.is_empty() {
            return Err(format!("{where_}: der Name ist leer."));
        }
        let key = category_name_key(&category.name);
        if !seen_keys.insert(key.clone()) {
            return Err(format!(
                "{where_}: die Kategorie \"{}\" gibt es doppelt.",
                category.name
            ));
        }
        one_of(&where_, "time_kind", &category.time_kind, &TIME_KINDS)?;
        category_keys.push(key);
    }

    let mut todo_ids = HashSet::new();
    let mut todo_tags = Vec::with_capacity(data.todos.len());
    for (index, todo) in data.todos.iter().enumerate() {
        let where_ = format!("Aufgabe {}", index + 1);
        if !todo_ids.insert(todo.id) {
            return Err(format!("{where_}: die Id {} kommt mehrfach vor.", todo.id));
        }
        one_of(&where_, "status", &todo.status, &STATUSES)?;
        one_of(&where_, "type", &todo.todo_type, &TYPES)?;
        if let Some(due_date) = &todo.due_date {
            if !crate::backup::is_date_key(due_date) {
                return Err(format!(
                    "{where_}: Faelligkeit \"{due_date}\" ist kein Datum im Format YYYY-MM-DD."
                ));
            }
        }
        if let Some(category_id) = todo.category_id {
            if !category_ids.contains(&category_id) {
                return Err(format!(
                    "{where_}: verweist auf die Kategorie {category_id}, die in der Datei fehlt."
                ));
            }
        }
        if let Some(recurrence) = &todo.recurrence {
            one_of(&where_, "recurrence", recurrence, &crate::recurrence::RECURRENCES)?;
            if todo.due_date.is_none() {
                return Err(format!(
                    "{where_}: eine wiederkehrende Aufgabe braucht eine Faelligkeit."
                ));
            }
        }
        if let Some(anchor) = todo.recurrence_anchor {
            if !(1..=31).contains(&anchor) {
                return Err(format!(
                    "{where_}: \"recurrence_anchor\" muss ein Tag zwischen 1 und 31 sein."
                ));
            }
        }
        if !todo.board_order.is_finite() {
            return Err(format!("{where_}: \"board_order\" ist keine Zahl."));
        }
        for tag in &todo.tags {
            if tags::normalize_tag(tag).is_none() {
                return Err(format!("{where_}: \"{tag}\" ist kein gueltiges Tag."));
            }
        }
        todo_tags.push(tags::normalize_tags(&todo.tags));
    }

    let mut slots = HashSet::new();
    for (index, slot) in data.time_slots.iter().enumerate() {
        let where_ = format!("Zeitbuchung {}", index + 1);
        if !crate::backup::is_date_key(&slot.date) {
            return Err(format!("{where_}: \"{}\" ist kein Datum.", slot.date));
        }
        if !(0..SLOTS_PER_DAY).contains(&slot.slot) {
            return Err(format!("{where_}: Viertelstunde {} gibt es nicht.", slot.slot));
        }
        if !slots.insert((slot.date.as_str(), slot.slot)) {
            return Err(format!("{where_}: doppelt gebucht."));
        }
    }

    let target = data.time_settings.target_slots_per_day;
    if !(0..=MAX_TARGET_SLOTS).contains(&target) {
        return Err(format!(
            "Die Zeit-Einstellungen: Sollzeit {target} liegt nicht zwischen 0 und {MAX_TARGET_SLOTS} Viertelstunden."
        ));
    }

    Ok(Prepared {
        data,
        category_keys,
        todo_tags,
    })
}

/// Loescht alles ausser `app_settings` und schreibt die Datei hinein, auf
/// einer gehaltenen Verbindung in einer Transaktion. Jeder Fehler laesst den
/// Stand unveraendert (Drop der Transaktion = ROLLBACK).
async fn write_tx(pool: &Pool<Sqlite>, prepared: &Prepared) -> Result<(), sqlx::Error> {
    let data = &prepared.data;
    let mut tx = pool.begin().await?;

    // Reihenfolge: was verweist, zuerst.
    for table in ["time_slots", "todo_tags", "todos", "categories", "time_settings"] {
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *tx)
            .await?;
    }

    for (category, key) in data.categories.iter().zip(&prepared.category_keys) {
        sqlx::query(
            "INSERT INTO categories (id, name, color, created_at, time_kind, name_key)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(category.id)
        .bind(&category.name)
        .bind(&category.color)
        .bind(&category.created_at)
        .bind(&category.time_kind)
        .bind(key)
        .execute(&mut *tx)
        .await?;
    }

    for (todo, todo_tags) in data.todos.iter().zip(&prepared.todo_tags) {
        sqlx::query(
            "INSERT INTO todos (id, title, description, done, status, type, created_at,
                                due_date, category_id, board_order, deleted_at,
                                completed_at, recurrence, recurrence_anchor)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(todo.id)
        .bind(&todo.title)
        .bind(&todo.description)
        .bind(i64::from(todo.status == "done"))
        .bind(&todo.status)
        .bind(&todo.todo_type)
        .bind(&todo.created_at)
        .bind(&todo.due_date)
        .bind(todo.category_id)
        .bind(todo.board_order)
        .bind(&todo.deleted_at)
        .bind(&todo.completed_at)
        .bind(&todo.recurrence)
        .bind(todo.recurrence_anchor)
        .execute(&mut *tx)
        .await?;
        tags::replace_tags(&mut tx, todo.id, todo_tags).await?;
    }

    for slot in &data.time_slots {
        sqlx::query(
            "INSERT INTO time_slots (date, slot, category_id, note, todo_id) VALUES (?, ?, ?, ?, ?)",
        )
            .bind(&slot.date)
            .bind(slot.slot)
            .bind(slot.category_id)
            .bind(&slot.note)
            .bind(slot.todo_id)
            .execute(&mut *tx)
            .await?;
    }

    sqlx::query(
        "INSERT INTO time_settings (id, target_slots_per_day, show_weekend) VALUES (1, ?, ?)",
    )
    .bind(data.time_settings.target_slots_per_day)
    .bind(i64::from(data.time_settings.show_weekend))
    .execute(&mut *tx)
    .await?;

    tx.commit().await
}

/// Pruefen und schreiben, ohne Sicherung vorab -- der Weg des Commands ohne
/// AppHandle, fuer die Tests.
#[cfg(test)]
async fn import_tx(pool: &Pool<Sqlite>, data: BackupData) -> Result<(), String> {
    let prepared = validate(data)?;
    write_tx(pool, &prepared)
        .await
        .map_err(|e| format!("Import fehlgeschlagen, nichts geaendert: {e}"))
}

/// Ersetzt alle Daten durch `data`. Zuerst wird geprueft, dann gesichert
/// (`backups/todolist-<stamp>-vor-import.db`), dann geschrieben. Scheitert die
/// Sicherung, wird nicht importiert.
#[tauri::command]
pub async fn import_backup(
    app: tauri::AppHandle,
    data: BackupData,
    stamp: String,
) -> Result<(), String> {
    let pool = crate::loaded_pool(&app).await?;
    let prepared = validate(data)?;
    let dir = crate::backup::backup_dir(&app)?;
    crate::backup::run_pre_import(&pool, &dir, &stamp)
        .await
        .map_err(|e| format!("Sicherung vor dem Import fehlgeschlagen, nichts geaendert: {e}"))?;
    write_tx(&pool, &prepared)
        .await
        .map_err(|e| format!("Import fehlgeschlagen, nichts geaendert: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::store::SCHEMA;
    use sqlx::SqlitePool;

    async fn setup() -> Pool<Sqlite> {
        let pool = SqlitePool::connect("sqlite::memory:").await.expect("pool");
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .expect("fk");
        for statement in SCHEMA {
            sqlx::query(statement).execute(&pool).await.expect("schema");
        }
        // Bestand, der ersetzt werden muss -- und der Token, der bleiben muss.
        for statement in [
            "INSERT INTO categories (id, name, color, created_at, name_key) VALUES (5, 'Alt', '#000000', 'x', 'alt')",
            "INSERT INTO todos (id, title, created_at, category_id) VALUES (50, 'Alte Aufgabe', 'x', 5)",
            "INSERT INTO todo_tags (todo_id, name) VALUES (50, 'alt')",
            "INSERT INTO time_slots (date, slot, category_id, note) VALUES ('2026-01-01', 1, 5, '')",
            "INSERT INTO time_settings (id, target_slots_per_day, show_weekend) VALUES (1, 20, 1)",
            "INSERT INTO app_settings (key, value) VALUES ('mcp_token', 'geheim')",
        ] {
            sqlx::query(statement).execute(&pool).await.expect("seed");
        }
        pool
    }

    fn data() -> BackupData {
        serde_json::from_value(serde_json::json!({
            "categories": [
                { "id": 1, "name": " Kunde ", "color": "#7cc3f7", "created_at": "c1",
                  "time_kind": "external", "kommt_spaeter": true },
                { "id": 2, "name": "Ärzte", "color": "#ffd43b", "created_at": "c2", "time_kind": "none" }
            ],
            "todos": [
                { "id": 10, "title": "Offen", "description": "a\nb", "status": "in_progress",
                  "type": "story", "tags": ["Kunde A", "wichtig"], "created_at": "t1",
                  "due_date": "2026-12-24", "category_id": 1, "board_order": 1.5,
                  "deleted_at": null, "completed_at": null, "recurrence": "weekly",
                  "kommt_spaeter": "unbekannt" },
                { "id": 11, "title": "Weg", "description": "", "status": "done", "type": "bug",
                  "tags": [], "created_at": "t2", "due_date": null, "category_id": null,
                  "board_order": 0, "deleted_at": "2026-11-01T10:00:00.000Z",
                  "completed_at": "2026-10-31T09:00:00.000Z" }
            ],
            "time_slots": [
                { "date": "2026-11-30", "slot": 32, "category_id": 1, "note": "Call", "todo_id": 10 },
                { "date": "2026-11-30", "slot": 33, "category_id": 99, "note": "", "todo_id": 777 }
            ],
            "time_settings": { "target_slots_per_day": 30, "show_weekend": false }
        }))
        .expect("valid data")
    }

    type Snapshot = (
        Vec<(i64, String, String, String)>,
        Vec<(i64, String, i64, String, String, Option<i64>, Option<String>)>,
        Vec<(i64, String)>,
        Vec<(String, i64, i64, String)>,
        Vec<(i64, i64)>,
        Vec<(String, String)>,
    );

    async fn snapshot(pool: &Pool<Sqlite>) -> Snapshot {
        (
            sqlx::query_as("SELECT id, name, time_kind, name_key FROM categories ORDER BY id")
                .fetch_all(pool)
                .await
                .expect("categories"),
            sqlx::query_as(
                "SELECT id, title, done, status, type, category_id, deleted_at FROM todos ORDER BY id",
            )
            .fetch_all(pool)
            .await
            .expect("todos"),
            sqlx::query_as("SELECT todo_id, name FROM todo_tags ORDER BY todo_id, name")
                .fetch_all(pool)
                .await
                .expect("tags"),
            sqlx::query_as("SELECT date, slot, category_id, note FROM time_slots ORDER BY date, slot")
                .fetch_all(pool)
                .await
                .expect("slots"),
            sqlx::query_as("SELECT target_slots_per_day, show_weekend FROM time_settings")
                .fetch_all(pool)
                .await
                .expect("settings"),
            sqlx::query_as("SELECT key, value FROM app_settings")
                .fetch_all(pool)
                .await
                .expect("app settings"),
        )
    }

    #[tokio::test]
    async fn the_import_replaces_everything_but_the_token() {
        let pool = setup().await;

        import_tx(&pool, data()).await.expect("import");

        let (categories, todos, tags, slots, settings, app_settings) = snapshot(&pool).await;
        assert_eq!(
            categories,
            vec![
                (1, "Kunde".into(), "external".into(), "kunde".into()),
                (2, "Ärzte".into(), "none".into(), "ärzte".into()),
            ]
        );
        assert_eq!(
            todos,
            vec![
                (10, "Offen".into(), 0, "in_progress".into(), "story".into(), Some(1), None),
                (
                    11,
                    "Weg".into(),
                    1,
                    "done".into(),
                    "bug".into(),
                    None,
                    Some("2026-11-01T10:00:00.000Z".into())
                ),
            ]
        );
        assert_eq!(tags, vec![(10, "kunde-a".into()), (10, "wichtig".into())]);
        assert_eq!(
            slots,
            vec![
                ("2026-11-30".into(), 32, 1, "Call".into()),
                ("2026-11-30".into(), 33, 99, "".into()),
            ]
        );
        assert_eq!(settings, vec![(30, 0)]);
        assert_eq!(app_settings, vec![("mcp_token".into(), "geheim".into())]);
    }

    #[tokio::test]
    async fn the_import_carries_completed_at_recurrence_and_todo_id() {
        let pool = setup().await;

        import_tx(&pool, data()).await.expect("import");

        let todos: Vec<(i64, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT id, completed_at, recurrence FROM todos ORDER BY id")
                .fetch_all(&pool)
                .await
                .expect("todos");
        assert_eq!(
            todos,
            vec![
                (10, None, Some("weekly".into())),
                (11, Some("2026-10-31T09:00:00.000Z".into()), None),
            ]
        );
        // 777 gibt es nicht -- die Buchung ueberlebt ihre Aufgabe.
        let slots: Vec<(i64, Option<i64>)> =
            sqlx::query_as("SELECT slot, todo_id FROM time_slots ORDER BY slot")
                .fetch_all(&pool)
                .await
                .expect("slots");
        assert_eq!(slots, vec![(32, Some(10)), (33, Some(777))]);
    }

    #[tokio::test]
    async fn an_unknown_recurrence_or_one_without_due_date_is_rejected() {
        expect_rejected(
            |d| d.todos[0].recurrence = Some("hourly".into()),
            "\"recurrence\"",
        )
        .await;
        expect_rejected(|d| d.todos[0].due_date = None, "braucht eine Faelligkeit").await;
    }

    #[tokio::test]
    async fn the_import_carries_the_recurrence_anchor_and_checks_its_range() {
        let pool = setup().await;
        let mut with_anchor = data();
        with_anchor.todos[0].recurrence_anchor = Some(31);
        import_tx(&pool, with_anchor).await.expect("import");
        let anchors: Vec<(i64, Option<i64>)> =
            sqlx::query_as("SELECT id, recurrence_anchor FROM todos ORDER BY id")
                .fetch_all(&pool)
                .await
                .expect("todos");
        assert_eq!(anchors, vec![(10, Some(31)), (11, None)]);

        expect_rejected(|d| d.todos[0].recurrence_anchor = Some(32), "\"recurrence_anchor\"").await;
        expect_rejected(|d| d.todos[0].recurrence_anchor = Some(0), "\"recurrence_anchor\"").await;
    }

    #[tokio::test]
    async fn a_failure_mid_write_leaves_everything_unchanged() {
        let pool = setup().await;
        let before = snapshot(&pool).await;
        // Die zweite Aufgabe scheitert -- da sind Kategorien, erste Aufgabe
        // und ihre Tags schon geschrieben und der Bestand schon geloescht.
        sqlx::query(
            "CREATE TRIGGER fail_on_weg BEFORE INSERT ON todos
             WHEN NEW.title = 'Weg' BEGIN SELECT RAISE(ABORT, 'kaputt'); END;",
        )
        .execute(&pool)
        .await
        .expect("trigger");

        let error = import_tx(&pool, data()).await.expect_err("must fail");

        assert!(error.contains("nichts geaendert"), "{error}");
        assert_eq!(snapshot(&pool).await, before);
    }

    async fn expect_rejected(change: impl FnOnce(&mut BackupData), needle: &str) {
        let pool = setup().await;
        let before = snapshot(&pool).await;
        let mut data = data();
        change(&mut data);
        let error = import_tx(&pool, data).await.expect_err("must be rejected");
        assert!(error.contains(needle), "expected {needle:?} in {error:?}");
        assert_eq!(snapshot(&pool).await, before);
    }

    #[tokio::test]
    async fn an_invalid_tag_is_rejected() {
        expect_rejected(|d| d.todos[0].tags.push("   ".into()), "kein gueltiges Tag").await;
    }

    #[tokio::test]
    async fn category_names_that_only_differ_in_case_are_rejected() {
        expect_rejected(|d| d.categories[1].name = "KUNDE".into(), "gibt es doppelt").await;
    }

    #[tokio::test]
    async fn an_empty_category_name_is_rejected() {
        expect_rejected(|d| d.categories[1].name = "  ".into(), "Name ist leer").await;
    }

    #[tokio::test]
    async fn unknown_values_are_rejected() {
        expect_rejected(|d| d.todos[0].status = "fertig".into(), "\"status\"").await;
        expect_rejected(|d| d.todos[0].todo_type = "epic".into(), "\"type\"").await;
        expect_rejected(|d| d.categories[0].time_kind = "x".into(), "\"time_kind\"").await;
    }

    #[tokio::test]
    async fn impossible_dates_and_settings_are_rejected() {
        expect_rejected(|d| d.todos[0].due_date = Some("2026-02-31".into()), "Faelligkeit").await;
        expect_rejected(|d| d.todos[1].due_date = Some("morgen".into()), "Faelligkeit").await;
        expect_rejected(|d| d.time_slots[0].date = "2026-02-30".into(), "kein Datum").await;
        expect_rejected(|d| d.time_settings.target_slots_per_day = 65, "Sollzeit 65").await;
        expect_rejected(|d| d.time_settings.target_slots_per_day = -1, "Sollzeit -1").await;
    }

    #[tokio::test]
    async fn a_reference_to_a_missing_category_is_rejected() {
        expect_rejected(|d| d.todos[0].category_id = Some(42), "Kategorie 42").await;
    }

    #[tokio::test]
    async fn duplicate_ids_and_slots_are_rejected() {
        expect_rejected(|d| d.todos[1].id = 10, "Id 10").await;
        expect_rejected(|d| d.categories[1].id = 1, "Id 1").await;
        expect_rejected(|d| d.time_slots[1].slot = 32, "doppelt gebucht").await;
        expect_rejected(|d| d.time_slots[1].slot = 96, "Viertelstunde 96").await;
        expect_rejected(|d| d.time_slots[1].date = "30.11.2026".into(), "kein Datum").await;
    }

    #[test]
    fn older_files_without_optional_fields_still_deserialize() {
        let data: BackupData = serde_json::from_value(serde_json::json!({
            "categories": [],
            "todos": [{ "id": 1, "title": "A", "status": "todo", "type": "task",
                        "created_at": "x" }],
            "time_slots": [{ "date": "2026-11-30", "slot": 1, "category_id": 1 }],
            "time_settings": { "target_slots_per_day": 32, "show_weekend": false }
        }))
        .expect("deserialize");
        assert_eq!(data.todos[0].description, "");
        assert!(data.todos[0].tags.is_empty());
        assert_eq!(data.todos[0].due_date, None);
        assert_eq!(data.time_slots[0].note, "");
        assert_eq!(data.todos[0].completed_at, None);
        assert_eq!(data.todos[0].recurrence, None);
        assert_eq!(data.time_slots[0].todo_id, None);
    }
}

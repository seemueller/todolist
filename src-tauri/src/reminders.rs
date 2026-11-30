//! Das Protokoll der Faelligkeits-Erinnerungen fuer Leser ausserhalb der App:
//! die Datei `reminders.jsonl` neben der Datenbank, eine JSON-Zeile je
//! Erinnerung. claude-sessions liest sie, um die Leitung einer Kategorie zu
//! wecken.
//!
//! **Die Datei ist eine oeffentliche Schnittstelle, die Datenbank nicht.** Jede
//! Zeile traegt eine Kopie aller Felder, die ein Leser braucht, Stand zum
//! Zeitpunkt der Erinnerung -- so darf sich das Schema von `todos` und
//! `categories` aendern, ohne dass ein Leser bricht. Felder werden nur
//! hinzugefuegt, nie umbenannt oder entfernt; ein Bruch hebt `v`. Der Test
//! `a_line_keeps_its_published_shape` haelt das Format fest.
//!
//! Den Zeitplan haelt das Frontend (`src/useDueReminder.ts`); es ruft
//! `record_reminder`, wenn die Erinnerung des Tages faellig ist und dabei
//! etwas faellig war -- auch bei abgeschalteter Benachrichtigung.
//!
//! Regeln fuer die Datei:
//! - Es wird nur angehaengt, jede Zeile in einem `write`. Ein Leser, der eine
//!   letzte Zeile ohne Zeilenumbruch findet, liest sie spaeter noch einmal.
//! - `id` steigt immer. Sie wird beim ersten Schreiben eines Prozesses aus der
//!   Datei gelesen; die neueste Zeile bleibt darum beim Aufraeumen stehen,
//!   egal wie alt sie ist.
//! - Aufgeraeumt wird einmal pro Prozess, vor dem ersten Schreiben: Zeilen,
//!   deren Tag mehr als `KEEP_DAYS` vor dem neuen liegt, und kaputte Zeilen
//!   fallen weg; die bereinigte Datei ersetzt die alte. Scheitert das (ein
//!   Leser haelt sie gerade offen), bleibt sie stehen bis zum naechsten Start.
//! - Hoechstens eine Zeile pro Tag.
//! - Nicht Teil von Export und Import.

use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::Manager;

/// Formatversion jeder Zeile (`v`). Steigt nur bei einem Bruch.
pub const FORMAT_VERSION: u32 = 1;
/// So viele Tage vor dem neuen Ereignis bleiben stehen.
pub const KEEP_DAYS: i64 = 30;
pub const FILE_NAME: &str = "reminders.jsonl";

/// Eine faellige Aufgabe, wie sie in der Zeile steht. Das Frontend fuellt sie
/// (`reminderTodos` in src/dueReminder.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReminderTodo {
    pub id: i64,
    pub title: String,
    /// Name der Kategorie, `null` ohne Kategorie.
    pub category: Option<String>,
    /// `todo`, `in_progress` oder `waiting` -- erledigte sind nie faellig.
    pub status: String,
    pub recurrence: Option<String>,
    pub due_date: Option<String>,
    /// Leer, wenn es keine gibt.
    pub description: String,
}

#[derive(Serialize)]
struct Line<'a> {
    v: u32,
    id: i64,
    day: &'a str,
    fired_at: &'a str,
    todos: &'a [ReminderTodo],
}

/// Was beim Einlesen einer vorhandenen Zeile zaehlt; der Rest bleibt, wie er ist.
#[derive(Deserialize)]
struct Head {
    id: i64,
    day: String,
}

/// Was ueber die Datei bekannt ist, nachdem sie einmal gelesen wurde.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Known {
    last_id: i64,
    last_day: Option<String>,
}

/// Tauri-State: `None`, bis die Datei in diesem Prozess gelesen wurde.
#[derive(Default)]
pub struct ReminderLog(Mutex<Option<Known>>);

/// Liest die Datei, merkt sich hoechste `id` und juengsten Tag und raeumt auf.
fn load_and_prune(path: &Path, day: &str) -> Result<Known, String> {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Known::default()),
        Err(e) => return Err(e.to_string()),
    };
    let cutoff = crate::recurrence::shift_date_key(day, -KEEP_DAYS)
        .ok_or_else(|| format!("Ungueltiges Datum: {day:?}"))?;

    // Eine letzte Zeile ohne Zeilenumbruch ist ein abgebrochenes Schreiben.
    let complete = content.split_inclusive('\n').filter(|l| l.ends_with('\n'));
    let mut lines: Vec<(Head, &str)> = Vec::new();
    let mut dropped = !content.is_empty() && !content.ends_with('\n');
    for line in complete {
        match serde_json::from_str::<Head>(line.trim_end()) {
            Ok(head) => lines.push((head, line)),
            Err(_) => dropped = true,
        }
    }

    let known = Known {
        last_id: lines.iter().map(|(h, _)| h.id).max().unwrap_or(0),
        last_day: lines.iter().map(|(h, _)| h.day.clone()).max(),
    };
    let newest = known.last_id;
    let before = lines.len();
    lines.retain(|(h, _)| h.day >= cutoff || h.id == newest);
    dropped |= lines.len() != before;

    if dropped {
        let kept: String = lines.iter().map(|(_, line)| *line).collect();
        if let Err(e) = replace_file(path, &kept) {
            eprintln!(
                "reminders: Aufraeumen von {} fehlgeschlagen: {e}",
                path.display()
            );
        }
    }
    Ok(known)
}

fn replace_file(path: &Path, content: &str) -> io::Result<()> {
    let tmp = path.with_extension("jsonl.tmp");
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

/// Haengt `line` an; steht am Ende noch eine abgebrochene Zeile (Aufraeumen
/// gescheitert), beginnt die neue trotzdem auf einer eigenen Zeile.
fn append_line(path: &Path, line: &str) -> io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(path)?;
    let mut text = String::new();
    if file.seek(SeekFrom::End(0))? > 0 {
        file.seek(SeekFrom::End(-1))?;
        let mut last = [0u8; 1];
        file.read_exact(&mut last)?;
        if last[0] != b'\n' {
            text.push('\n');
        }
    }
    text.push_str(line);
    text.push('\n');
    file.write_all(text.as_bytes())?;
    file.flush()
}

/// Schreibt das Ereignis fuer `day` nach `path`. Liefert die neue `id`, oder
/// `None`, wenn fuer diesen oder einen spaeteren Tag schon eine Zeile steht.
pub fn record(
    path: &Path,
    known: &mut Option<Known>,
    day: &str,
    fired_at: &str,
    todos: &[ReminderTodo],
) -> Result<Option<i64>, String> {
    if !crate::recurrence::is_date_key(day) {
        return Err(format!("Ungueltiges Datum: {day:?}"));
    }
    if todos.is_empty() {
        return Err("Keine faelligen Aufgaben: ein leerer Tag bekommt kein Ereignis".into());
    }
    let state = match known {
        Some(state) => state,
        None => known.insert(load_and_prune(path, day)?),
    };
    if state.last_day.as_deref().is_some_and(|last| last >= day) {
        return Ok(None);
    }

    let id = state.last_id.checked_add(1).ok_or("id laeuft ueber")?;
    let line = serde_json::to_string(&Line {
        v: FORMAT_VERSION,
        id,
        day,
        fired_at,
        todos,
    })
    .map_err(|e| e.to_string())?;
    append_line(path, &line).map_err(|e| e.to_string())?;
    state.last_id = id;
    state.last_day = Some(day.to_string());
    Ok(Some(id))
}

/// Jetzt in UTC als `2026-11-30T08:00:00.123Z`.
fn utc_now() -> String {
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = i64::try_from(since.as_secs()).unwrap_or(0);
    let date = crate::recurrence::date_key_from_unix_days(secs.div_euclid(86_400));
    let rest = secs.rem_euclid(86_400);
    format!(
        "{date}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60,
        since.subsec_millis()
    )
}

/// Neben der Datenbank: `tauri-plugin-sql` legt sie in `app_config_dir` ab.
fn log_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join(FILE_NAME))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn record_reminder(
    app: tauri::AppHandle,
    log: tauri::State<'_, ReminderLog>,
    day: String,
    todos: Vec<ReminderTodo>,
) -> Result<Option<i64>, String> {
    let path = log_path(&app)?;
    let mut known = log.0.lock().map_err(|e| e.to_string())?;
    record(&path, &mut known, &day, &utc_now(), &todos)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo(id: i64) -> ReminderTodo {
        ReminderTodo {
            id,
            title: format!("Aufgabe {id}"),
            category: Some("Privat".into()),
            status: "todo".into(),
            recurrence: Some("monthly".into()),
            due_date: Some("2026-11-30".into()),
            description: String::new(),
        }
    }

    const AT: &str = "2026-11-30T08:00:00.123Z";

    fn lines(path: &Path) -> Vec<serde_json::Value> {
        fs::read_to_string(path)
            .expect("read")
            .lines()
            .map(|l| serde_json::from_str(l).expect("json line"))
            .collect()
    }

    fn ids(path: &Path) -> Vec<i64> {
        lines(path)
            .iter()
            .map(|l| l["id"].as_i64().expect("id"))
            .collect()
    }

    fn write_lines(path: &Path, days: &[(i64, &str)]) {
        let text: String = days
            .iter()
            .map(|(id, day)| format!("{{\"v\":1,\"id\":{id},\"day\":\"{day}\",\"fired_at\":\"{AT}\",\"todos\":[]}}\n"))
            .collect();
        fs::write(path, text).expect("write");
    }

    #[test]
    fn a_line_keeps_its_published_shape() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);
        let mut known = None;
        let mut item = todo(4711);
        item.category = None;
        item.description = "cwd: ~/git/finanzen\nRechnung".into();

        record(&path, &mut known, "2026-11-30", AT, &[item]).expect("record");

        let text = fs::read_to_string(&path).expect("read");
        assert_eq!(
            text,
            concat!(
                r#"{"v":1,"id":1,"day":"2026-11-30","fired_at":"2026-11-30T08:00:00.123Z","#,
                r#""todos":[{"id":4711,"title":"Aufgabe 4711","category":null,"status":"todo","#,
                r#""recurrence":"monthly","due_date":"2026-11-30","#,
                r#""description":"cwd: ~/git/finanzen\nRechnung"}]}"#,
                "\n"
            )
        );
    }

    #[test]
    fn one_line_per_day_and_rising_ids() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);
        let mut known = None;

        assert_eq!(
            record(&path, &mut known, "2026-11-29", AT, &[todo(1)]),
            Ok(Some(1))
        );
        assert_eq!(
            record(&path, &mut known, "2026-11-29", AT, &[todo(2)]),
            Ok(None)
        );
        assert_eq!(
            record(&path, &mut known, "2026-11-30", AT, &[todo(3)]),
            Ok(Some(2))
        );
        assert_eq!(ids(&path), [1, 2]);
    }

    #[test]
    fn a_new_process_continues_the_ids_and_skips_a_day_already_written() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);
        write_lines(&path, &[(7, "2026-11-29")]);

        assert_eq!(
            record(&path, &mut None, "2026-11-29", AT, &[todo(1)]),
            Ok(None)
        );
        assert_eq!(
            record(&path, &mut None, "2026-11-30", AT, &[todo(1)]),
            Ok(Some(8))
        );
    }

    #[test]
    fn pruning_keeps_thirty_days_and_always_the_newest_line() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);
        // 2026-11-30 minus 30 Tage = 2026-10-31: der bleibt, der 30. Oktober geht.
        write_lines(
            &path,
            &[(1, "2026-10-30"), (2, "2026-10-31"), (3, "2026-11-01")],
        );
        record(&path, &mut None, "2026-11-30", AT, &[todo(1)]).expect("record");
        assert_eq!(ids(&path), [2, 3, 4]);

        // Alles alt: die neueste bleibt, damit die id nicht zurueckspringt.
        write_lines(&path, &[(5, "2026-01-01"), (6, "2026-02-01")]);
        let mut known = None;
        load_and_prune(&path, "2026-11-30")
            .map(|k| known = Some(k))
            .expect("load");
        assert_eq!(ids(&path), [6]);
        assert_eq!(
            record(&path, &mut known, "2026-11-30", AT, &[todo(1)]),
            Ok(Some(7))
        );
    }

    #[test]
    fn a_broken_or_torn_line_is_dropped_and_the_next_starts_on_its_own_line() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);
        write_lines(&path, &[(1, "2026-11-28")]);
        let mut text = fs::read_to_string(&path).expect("read");
        text.push_str("kein json\n{\"v\":1,\"id\":2,\"da");
        fs::write(&path, text).expect("write");

        assert_eq!(
            record(&path, &mut None, "2026-11-30", AT, &[todo(1)]),
            Ok(Some(2))
        );
        assert_eq!(ids(&path), [1, 2]);
    }

    #[test]
    fn append_starts_a_new_line_after_a_torn_one() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, "{\"halb").expect("write");

        append_line(&path, "{}").expect("append");

        assert_eq!(fs::read_to_string(&path).expect("read"), "{\"halb\n{}\n");
    }

    #[test]
    fn rejects_a_broken_day_and_an_empty_list() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(FILE_NAME);

        assert!(record(&path, &mut None, "30.11.2026", AT, &[todo(1)]).is_err());
        assert!(record(&path, &mut None, "2026-11-30", AT, &[]).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn utc_now_has_the_published_shape() {
        let now = utc_now();
        assert_eq!(now.len(), 24, "{now}");
        assert!(now.ends_with('Z') && now.as_bytes()[10] == b'T', "{now}");
        assert!(crate::recurrence::is_date_key(&now[..10]), "{now}");
    }

    #[test]
    fn shift_and_unix_days_agree_with_the_calendar() {
        assert_eq!(
            crate::recurrence::shift_date_key("2026-03-01", -1).as_deref(),
            Some("2026-02-28")
        );
        assert_eq!(crate::recurrence::date_key_from_unix_days(0), "1970-01-01");
        assert_eq!(
            crate::recurrence::date_key_from_unix_days(20_422),
            "2025-11-30"
        );
    }
}

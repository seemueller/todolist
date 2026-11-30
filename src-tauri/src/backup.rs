//! Sicherungskopien der Datenbank: einmal am Tag beim Start und einmal vor
//! jedem Import. Dazu das Schreiben einer exportierten Datei.
//!
//! Die Kopie entsteht per `VACUUM INTO` auf dem Pool, den das Frontend geoeffnet
//! hat. Das ist konsistent, auch waehrend die App schreibt -- anders als ein
//! Kopieren der Datei, das eine halbe Transaktion erwischen kann.
//!
//! Das Datum kommt vom Frontend: "Kalendertag" heisst Ortszeit, und die kennt
//! Rust ohne zusaetzliche Crate nicht. Es wird darum streng geprueft, bevor es
//! in einen Dateinamen geht.

use std::path::{Path, PathBuf};

use sqlx::{Pool, Sqlite};
use tauri::Manager;

/// So viele Sicherungen jeder Art bleiben stehen.
pub const KEEP: usize = 14;

const PREFIX: &str = "todolist-";
const DAILY_SUFFIX: &str = ".db";
const PRE_IMPORT_SUFFIX: &str = "-vor-import.db";

fn all_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// `YYYY-MM-DD` mit Monat 1..=12 und Tag 1..=31. Genauer muss es nicht sein:
/// es geht um einen Dateinamen, nicht um einen Kalender.
pub fn is_date_key(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    let [y, m, d] = parts.as_slice() else {
        return false;
    };
    if y.len() != 4 || m.len() != 2 || d.len() != 2 {
        return false;
    }
    if !(all_digits(y) && all_digits(m) && all_digits(d)) {
        return false;
    }
    let (Ok(month), Ok(day)) = (m.parse::<u32>(), d.parse::<u32>()) else {
        return false;
    };
    (1..=12).contains(&month) && (1..=31).contains(&day)
}

/// `YYYY-MM-DD-HHMMSS`, wie `localStampKey` in src/backupFormat.ts.
pub fn is_stamp_key(s: &str) -> bool {
    match s.rsplit_once('-') {
        Some((date, time)) => is_date_key(date) && time.len() == 6 && all_digits(time),
        None => false,
    }
}

pub fn daily_file_name(date: &str) -> String {
    format!("{PREFIX}{date}{DAILY_SUFFIX}")
}

pub fn pre_import_file_name(stamp: &str) -> String {
    format!("{PREFIX}{stamp}{PRE_IMPORT_SUFFIX}")
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Kind {
    Daily,
    PreImport,
}

/// Welche Art Sicherung ein Dateiname ist, samt Sortierschluessel. Alles, was
/// nicht exakt dem Schema entspricht, ist `None` -- die Rotation fasst fremde
/// Dateien im Ordner nicht an.
fn classify(name: &str) -> Option<(Kind, String)> {
    let rest = name.strip_prefix(PREFIX)?;
    if let Some(stamp) = rest.strip_suffix(PRE_IMPORT_SUFFIX) {
        return is_stamp_key(stamp).then(|| (Kind::PreImport, stamp.to_string()));
    }
    let date = rest.strip_suffix(DAILY_SUFFIX)?;
    is_date_key(date).then(|| (Kind::Daily, date.to_string()))
}

/// Loescht je Art alle bis auf die `keep` juengsten Sicherungen und gibt die
/// geloeschten Pfade zurueck. Juenger heisst: groesseres Datum im Namen -- die
/// Zeitstempel der Dateien zaehlen nicht, ein Kopieren aendert sie.
pub fn prune(dir: &Path, keep: usize) -> std::io::Result<Vec<PathBuf>> {
    let mut found: Vec<(Kind, String, PathBuf)> = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if let Some((kind, key)) = classify(name) {
            found.push((kind, key, entry.path()));
        }
    }

    let mut removed = Vec::new();
    for kind in [Kind::Daily, Kind::PreImport] {
        let mut of_kind: Vec<&(Kind, String, PathBuf)> =
            found.iter().filter(|(k, _, _)| *k == kind).collect();
        of_kind.sort_by(|a, b| b.1.cmp(&a.1));
        for (_, _, path) in of_kind.into_iter().skip(keep) {
            std::fs::remove_file(path)?;
            removed.push(path.clone());
        }
    }
    Ok(removed)
}

/// Schreibt eine konsistente Kopie der Datenbank nach `target`. `VACUUM INTO`
/// lehnt ein vorhandenes Ziel selbst ab; die Pruefung vorab macht daraus eine
/// lesbare Meldung.
pub async fn snapshot(pool: &Pool<Sqlite>, target: &Path) -> Result<(), String> {
    if target.exists() {
        return Err(format!("{} gibt es schon", target.display()));
    }
    let Some(path) = target.to_str() else {
        return Err(format!("{} ist kein gueltiger Pfad", target.display()));
    };
    sqlx::query("VACUUM INTO ?")
        .bind(path)
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|e| format!("Sicherung nach {path} fehlgeschlagen: {e}"))
}

#[derive(Debug, PartialEq, Eq)]
pub enum DailyOutcome {
    Created(PathBuf),
    AlreadyThere(PathBuf),
}

/// Die Tagessicherung: liegt die fuer `today` schon da, passiert nichts.
/// Sonst Kopie anlegen und danach rotieren. Eine gescheiterte Rotation kostet
/// keine Daten und macht die frische Sicherung nicht ungueltig -- sie landet
/// nur im Log.
pub async fn run_daily(
    pool: &Pool<Sqlite>,
    dir: &Path,
    today: &str,
) -> Result<DailyOutcome, String> {
    if !is_date_key(today) {
        return Err(format!("{today:?} ist kein Datum im Format YYYY-MM-DD"));
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let target = dir.join(daily_file_name(today));
    if target.exists() {
        return Ok(DailyOutcome::AlreadyThere(target));
    }
    snapshot(pool, &target).await?;
    if let Err(e) = prune(dir, KEEP) {
        eprintln!("Backup: alte Sicherungen nicht aufgeraeumt: {e}");
    }
    Ok(DailyOutcome::Created(target))
}

/// Die Sicherung vor einem Import. Scheitert sie, darf der Import nicht laufen.
pub async fn run_pre_import(
    pool: &Pool<Sqlite>,
    dir: &Path,
    stamp: &str,
) -> Result<PathBuf, String> {
    if !is_stamp_key(stamp) {
        return Err(format!("{stamp:?} ist kein Zeitstempel im Format YYYY-MM-DD-HHMMSS"));
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let target = dir.join(pre_import_file_name(stamp));
    snapshot(pool, &target).await?;
    if let Err(e) = prune(dir, KEEP) {
        eprintln!("Backup: alte Sicherungen nicht aufgeraeumt: {e}");
    }
    Ok(target)
}

pub fn backup_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("backups"))
        .map_err(|e| e.to_string())
}

/// Vom Frontend beim Start gerufen, ohne darauf zu warten.
#[tauri::command]
pub async fn run_daily_backup(app: tauri::AppHandle, today: String) -> Result<String, String> {
    let result = async {
        let pool = crate::loaded_pool(&app).await?;
        let dir = backup_dir(&app)?;
        run_daily(&pool, &dir, &today).await
    }
    .await;
    match result {
        Ok(DailyOutcome::Created(path)) => Ok(format!("angelegt: {}", path.display())),
        Ok(DailyOutcome::AlreadyThere(path)) => Ok(format!("schon vorhanden: {}", path.display())),
        Err(e) => {
            eprintln!("Backup: {e}");
            Err(e)
        }
    }
}

/// Schreibt eine exportierte Datei an den Ort, den der Speichern-Dialog
/// geliefert hat. Nur `.json` -- der Command soll kein allgemeines
/// Dateischreiben sein.
#[tauri::command]
pub async fn save_export_file(path: String, contents: String) -> Result<(), String> {
    write_export(Path::new(&path), &contents)
}

fn write_export(path: &Path, contents: &str) -> Result<(), String> {
    let is_json = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"));
    if !is_json {
        return Err(format!("{} ist keine .json-Datei", path.display()));
    }
    std::fs::write(path, contents).map_err(|e| format!("{}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::SqlitePool;

    /// Eine Datei-Datenbank wie in der App, nicht `sqlite::memory:` -- sqlx
    /// oeffnet die als URI mit `mode=memory`, und dann landet auch das Ziel
    /// von `VACUUM INTO` im Speicher statt auf der Platte.
    async fn pool_with_data() -> (Pool<Sqlite>, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("db dir");
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(dir.path().join("todolist.db"))
            .create_if_missing(true);
        let pool = SqlitePool::connect_with(options).await.expect("pool");
        sqlx::query("CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT NOT NULL)")
            .execute(&pool)
            .await
            .expect("schema");
        sqlx::query("INSERT INTO todos (title) VALUES ('Gesichert')")
            .execute(&pool)
            .await
            .expect("insert");
        (pool, dir)
    }

    fn touch(dir: &Path, name: &str) {
        std::fs::write(dir.join(name), b"x").expect("touch");
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .expect("read dir")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn the_names_follow_the_scheme() {
        assert_eq!(daily_file_name("2026-11-30"), "todolist-2026-11-30.db");
        assert_eq!(
            pre_import_file_name("2026-11-30-143005"),
            "todolist-2026-11-30-143005-vor-import.db"
        );
        assert_eq!(
            classify("todolist-2026-11-30.db"),
            Some((Kind::Daily, "2026-11-30".to_string()))
        );
        assert_eq!(
            classify("todolist-2026-11-30-143005-vor-import.db"),
            Some((Kind::PreImport, "2026-11-30-143005".to_string()))
        );
    }

    #[test]
    fn dates_and_stamps_are_checked_strictly() {
        assert!(is_date_key("2026-11-30"));
        for bad in ["2026-13-01", "2026-1-01", "../../etc", "2026-11-30x", "", "2026-11-00"] {
            assert!(!is_date_key(bad), "{bad} should not pass");
        }
        assert!(is_stamp_key("2026-11-30-235959"));
        for bad in ["2026-11-30", "2026-11-30-2359", "2026-11-30-23595a", "x-123456"] {
            assert!(!is_stamp_key(bad), "{bad} should not pass");
        }
    }

    #[test]
    fn foreign_files_are_not_backups() {
        for name in [
            "todolist.db",
            "todolist-2026-11-30.db-journal",
            "todolist-2026-11-30.json",
            "notizen-2026-11-30.db",
            "todolist-heute.db",
            "todolist-2026-11-30-vor-import.db",
        ] {
            assert_eq!(classify(name), None, "{name}");
        }
    }

    #[test]
    fn pruning_keeps_the_newest_of_each_kind_and_leaves_other_files_alone() {
        let dir = tempfile::tempdir().expect("tempdir");
        for day in 1..=20 {
            touch(dir.path(), &daily_file_name(&format!("2026-11-{day:02}")));
        }
        for second in 0..3 {
            touch(dir.path(), &pre_import_file_name(&format!("2026-11-30-1200{second:02}")));
        }
        touch(dir.path(), "notizen.txt");

        let removed = prune(dir.path(), 2).expect("prune");

        assert_eq!(removed.len(), 18 + 1);
        assert_eq!(
            names(dir.path()),
            vec![
                "notizen.txt",
                "todolist-2026-11-19.db",
                "todolist-2026-11-20.db",
                "todolist-2026-11-30-120001-vor-import.db",
                "todolist-2026-11-30-120002-vor-import.db",
            ]
        );
    }

    #[test]
    fn pruning_with_fewer_files_than_kept_removes_nothing() {
        let dir = tempfile::tempdir().expect("tempdir");
        touch(dir.path(), &daily_file_name("2026-11-30"));
        assert!(prune(dir.path(), KEEP).expect("prune").is_empty());
    }

    #[tokio::test]
    async fn the_daily_backup_is_a_readable_copy_of_the_database() {
        let (pool, _db) = pool_with_data().await;
        let dir = tempfile::tempdir().expect("tempdir");
        let backups = dir.path().join("backups");

        let outcome = run_daily(&pool, &backups, "2026-11-30").await.expect("backup");

        let target = backups.join("todolist-2026-11-30.db");
        assert_eq!(outcome, DailyOutcome::Created(target.clone()));
        let copy = SqlitePool::connect(&format!("sqlite:{}", target.display()))
            .await
            .expect("open copy");
        let title: String = sqlx::query_scalar("SELECT title FROM todos")
            .fetch_one(&copy)
            .await
            .expect("read copy");
        assert_eq!(title, "Gesichert");
    }

    #[tokio::test]
    async fn a_backup_already_made_today_is_left_alone() {
        let (pool, _db) = pool_with_data().await;
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join(daily_file_name("2026-11-30"));
        std::fs::write(&target, b"vom Morgen").expect("earlier backup");

        let outcome = run_daily(&pool, dir.path(), "2026-11-30").await.expect("backup");

        assert_eq!(outcome, DailyOutcome::AlreadyThere(target.clone()));
        assert_eq!(std::fs::read(&target).expect("read"), b"vom Morgen");
    }

    #[tokio::test]
    async fn the_daily_backup_rotates_old_ones() {
        let (pool, _db) = pool_with_data().await;
        let dir = tempfile::tempdir().expect("tempdir");
        for day in 1..=KEEP {
            touch(dir.path(), &daily_file_name(&format!("2026-10-{day:02}")));
        }

        run_daily(&pool, dir.path(), "2026-11-30").await.expect("backup");

        let left = names(dir.path());
        assert_eq!(left.len(), KEEP);
        assert!(!left.contains(&"todolist-2026-10-01.db".to_string()));
        assert!(left.contains(&"todolist-2026-11-30.db".to_string()));
    }

    #[tokio::test]
    async fn a_bad_date_never_reaches_the_file_system() {
        let (pool, _db) = pool_with_data().await;
        let dir = tempfile::tempdir().expect("tempdir");
        let result = run_daily(&pool, dir.path(), "../2026-11-30").await;
        assert!(result.is_err());
        assert!(names(dir.path()).is_empty());
    }

    #[tokio::test]
    async fn the_pre_import_backup_refuses_to_overwrite() {
        let (pool, _db) = pool_with_data().await;
        let dir = tempfile::tempdir().expect("tempdir");
        run_pre_import(&pool, dir.path(), "2026-11-30-120000")
            .await
            .expect("first");
        assert!(run_pre_import(&pool, dir.path(), "2026-11-30-120000")
            .await
            .is_err());
    }

    #[test]
    fn the_export_writes_only_json_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        let json = dir.path().join("export.JSON");
        write_export(&json, "{}").expect("json");
        assert_eq!(std::fs::read_to_string(&json).expect("read"), "{}");
        assert!(write_export(&dir.path().join("export.db"), "{}").is_err());
        assert!(write_export(&dir.path().join("export"), "{}").is_err());
    }
}

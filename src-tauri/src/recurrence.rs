//! Wiederkehrende Aufgaben: die Regel fuer die naechste Faelligkeit und das
//! Anlegen der Folgeaufgabe.
//!
//! `next_due_date` spiegelt `nextDueDate` in src/types.ts. Beide pruefen sich
//! gegen dieselbe Tabelle `recurrence_cases.json` -- laeuft eine Seite weg,
//! faellt ihr Test, statt dass Oberflaeche und MCP verschiedene Termine
//! erzeugen.
//!
//! Kein Panic: `spawn_follow_up` laeuft auch im Rumpf von `update_todo`
//! (MCP), und die Datumsrechnung bekommt dort Werte aus der Datenbank. Darum
//! keine Indizes, kein `unwrap`, und das Weiterschalten ist begrenzt.

use sqlx::SqliteConnection;

/// Die fuenf erlaubten Werte, in der Reihenfolge der Oberflaeche
/// (`RECURRENCES` in src/types.ts).
pub const RECURRENCES: [&str; 5] = ["daily", "weekdays", "weekly", "monthly", "yearly"];

/// Obergrenze fuer das Weiterschalten, wie `MAX_RECURRENCE_STEPS` in
/// src/types.ts.
const MAX_STEPS: u32 = 100_000;

pub fn is_recurrence(value: &str) -> bool {
    RECURRENCES.contains(&value)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Civil {
    y: i64,
    m: i64,
    d: i64,
}

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        2 if is_leap(y) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// "2026-11-30" streng gelesen; ein 30. Februar ist `None`.
fn parse(key: &str) -> Option<Civil> {
    let mut parts = key.split('-');
    let (y, m, d) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || y.len() != 4 || m.len() != 2 || d.len() != 2 {
        return None;
    }
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !all_digits(y) || !all_digits(m) || !all_digits(d) {
        return None;
    }
    let (y, m, d) = (y.parse().ok()?, m.parse().ok()?, d.parse().ok()?);
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    Some(Civil { y, m, d })
}

/// Ob `key` ein Tag im Format `YYYY-MM-DD` ist, den es gibt. Fuer Pruefungen
/// ausserhalb dieses Moduls (Sicherung, Import), damit es nur einen Parser gibt.
pub fn is_valid_date(key: &str) -> bool {
    parse(key).is_some()
}

fn format(c: Civil) -> String {
    format!("{:04}-{:02}-{:02}", c.y, c.m, c.d)
}

/// Tage seit 1970-01-01 (Howard Hinnant, `days_from_civil`).
fn days_from_civil(c: Civil) -> i64 {
    let y = if c.m <= 2 { c.y - 1 } else { c.y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (c.m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + c.d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> Civil {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    Civil { y, m, d }
}

fn add_days(c: Civil, days: i64) -> Civil {
    civil_from_days(days_from_civil(c) + days)
}

/// 0 = Sonntag ... 6 = Samstag, wie `Date.getDay` -- der 1.1.1970 war ein
/// Donnerstag.
fn weekday(c: Civil) -> i64 {
    (days_from_civil(c) + 4).rem_euclid(7)
}

/// Monate weiter, ein fehlender Tag wird geklemmt. `sticky_end`: war `c` ein
/// Monatsletzter, wird es das Ergebnis auch.
fn add_months(c: Civil, months: i64, sticky_end: bool) -> Civil {
    let index = c.y * 12 + (c.m - 1) + months;
    let y = index.div_euclid(12);
    let m = index.rem_euclid(12) + 1;
    let last = days_in_month(y, m);
    let was_last = c.d == days_in_month(c.y, c.m);
    let d = if sticky_end && was_last {
        last
    } else {
        c.d.min(last)
    };
    Civil { y, m, d }
}

fn step(c: Civil, recurrence: &str) -> Option<Civil> {
    Some(match recurrence {
        "daily" => add_days(c, 1),
        "weekdays" => {
            let mut next = add_days(c, 1);
            while weekday(next) == 0 || weekday(next) == 6 {
                next = add_days(next, 1);
            }
            next
        }
        "weekly" => add_days(c, 7),
        "monthly" => add_months(c, 1, true),
        "yearly" => add_months(c, 12, false),
        _ => return None,
    })
}

/// Die Faelligkeit der Folgeaufgabe -- dieselbe Regel wie `nextDueDate` in
/// src/types.ts: mindestens ein Intervall weiter, dann so lange, bis der
/// Termin nicht mehr vor `today` liegt. Ohne bisherigen Termin zaehlt `today`.
/// `None` bei kaputtem Datum oder unbekannter Wiederholung.
pub fn next_due_date(due: Option<&str>, recurrence: &str, today: &str) -> Option<String> {
    let today = parse(today)?;
    let start = match due {
        Some(due) => parse(due)?,
        None => today,
    };
    let mut next = step(start, recurrence)?;
    let mut steps = 0;
    while next < today {
        steps += 1;
        if steps > MAX_STEPS {
            return None;
        }
        next = step(next, recurrence)?;
    }
    Some(format(next))
}

/// Legt die Folgeaufgabe einer gerade erledigten Aufgabe an, kopiert ihre Tags
/// und nimmt der erledigten die Wiederholung -- auf der Verbindung des
/// Aufrufers, damit er alles mit dem Statuswechsel in eine Transaktion stellt.
///
/// Der Aufrufer entscheidet, dass es ein Uebergang nach "done" war; diese
/// Funktion sieht nur nach, ob die Aufgabe eine Wiederholung traegt. Ohne
/// (oder mit einem unbekannten Wert) aendert sie nichts und gibt `None`
/// zurueck. Kopiert werden Titel, Beschreibung, Typ, Kategorie, Wiederholung
/// und Tags; Status "todo", `board_order` 0, `created_at` jetzt im selben
/// ISO-Format wie `toISOString()`.
pub async fn spawn_follow_up(
    conn: &mut SqliteConnection,
    id: i64,
    today: &str,
) -> Result<Option<i64>, sqlx::Error> {
    type Row = (
        String,
        String,
        String,
        Option<i64>,
        Option<String>,
        Option<String>,
    );
    let row: Option<Row> = sqlx::query_as(
        "SELECT title, description, type, category_id, due_date, recurrence
         FROM todos WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((title, description, todo_type, category_id, due_date, Some(recurrence))) = row else {
        return Ok(None);
    };
    let Some(next) = next_due_date(due_date.as_deref(), &recurrence, today) else {
        return Ok(None);
    };

    let new_id: i64 = sqlx::query_scalar(
        "INSERT INTO todos
           (title, description, done, status, type, created_at, due_date, category_id, recurrence)
         VALUES (?, ?, 0, 'todo', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?, ?)
         RETURNING id",
    )
    .bind(&title)
    .bind(&description)
    .bind(&todo_type)
    .bind(&next)
    .bind(category_id)
    .bind(&recurrence)
    .fetch_one(&mut *conn)
    .await?;

    sqlx::query(
        "INSERT INTO todo_tags (todo_id, name) SELECT ?, name FROM todo_tags WHERE todo_id = ?",
    )
    .bind(new_id)
    .bind(id)
    .execute(&mut *conn)
    .await?;

    sqlx::query("UPDATE todos SET recurrence = NULL WHERE id = ?")
        .bind(id)
        .execute(&mut *conn)
        .await?;

    Ok(Some(new_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        due: Option<String>,
        recurrence: String,
        today: String,
        next: Option<String>,
    }

    #[test]
    fn matches_the_shared_case_table() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("recurrence_cases.json"))
            .expect("recurrence_cases.json");
        assert!(!cases.is_empty());
        for case in cases {
            assert_eq!(
                next_due_date(case.due.as_deref(), &case.recurrence, &case.today),
                case.next,
                "{:?} {} {}",
                case.due,
                case.recurrence,
                case.today
            );
        }
    }

    #[test]
    fn civil_days_round_trip_across_leap_years() {
        for key in ["1970-01-01", "2000-02-29", "2026-11-30", "2100-03-01"] {
            let c = parse(key).expect("valid");
            assert_eq!(civil_from_days(days_from_civil(c)), c, "{key}");
        }
        assert_eq!(weekday(parse("2026-11-30").expect("valid")), 1, "a Monday");
    }

    #[test]
    fn rejects_malformed_dates_without_panicking() {
        for key in [
            "",
            "2026-1-01",
            "2026-13-01",
            "2026-00-10",
            "abcd-ef-gh",
            "2026-02-29",
            "+026-01-01",
        ] {
            assert_eq!(parse(key), None, "{key}");
        }
    }

    #[test]
    fn knows_exactly_the_five_values() {
        assert!(is_recurrence("weekdays"));
        assert!(!is_recurrence("Weekly"));
        assert!(!is_recurrence(""));
    }
}

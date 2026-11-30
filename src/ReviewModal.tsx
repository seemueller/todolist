// Rueckblick der Woche: pro Tag, was erledigt wurde, und die gebuchte
// Arbeitszeit des Tages. Geoeffnet aus der Kopfzeile der Zeiterfassung, neben
// der Auswertung (TimeStatsModal) und im selben Modal-Format.
//
// Die Aufgaben kommen ueber das bestehende listTodos -- kein eigenes
// Store-Interface fuer "erledigt zwischen". Bei einer Handvoll hundert
// Aufgaben ist das Filtern in JavaScript billiger als ein zweiter Vertrag in
// zwei Backends. Die Zeit kommt wie in der Auswertung ueber timeDb.listRange,
// immer Montag bis Sonntag. Was zusammengehoert, entscheidet buildWeekReview
// in review.ts.

import { useEffect, useMemo, useState } from "react";
import { listTodos } from "./db";
import * as timeDb from "./timeDb";
import { buildWeekReview } from "./review";
import { addDays, formatDayLabel, formatDuration, formatWeekLabel } from "./timeSlots";
import { TimeSlotRecord } from "./timeTypes";
import { Category, TimeKind, Todo } from "./types";
import { CategoryBadge, Modal, TypeBadge } from "./ui";

export interface ReviewModalProps {
  categories: Category[];
  /** Montag der Woche, die die Zeiterfassung gerade zeigt. */
  monday: string;
  onClose: () => void;
}

interface Loaded {
  todos: Todo[];
  records: TimeSlotRecord[];
}

export function ReviewModal({ categories, monday, onClose }: ReviewModalProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([listTodos(), timeDb.listRange(monday, addDays(monday, 6))])
      .then(([todos, records]) => {
        if (active) setLoaded({ todos, records });
      })
      .catch(() => {
        if (active) setError("Rückblick konnte nicht geladen werden.");
      });
    return () => {
      active = false;
    };
  }, [monday]);

  const days = useMemo(() => {
    if (!loaded) return null;
    const kindById = new Map<number, TimeKind>(categories.map((c) => [c.id, c.time_kind]));
    // Eine Kategorie, die es nicht mehr gibt, gilt als Arbeitszeit -- dieselbe
    // Regel wie in der Wochenansicht und der Auswertung.
    const kindOf = (id: number): TimeKind => kindById.get(id) ?? "internal";
    return buildWeekReview(monday, loaded.todos, loaded.records, kindOf);
  }, [loaded, categories, monday]);

  return (
    <Modal variant="stats" title="Rückblick" onClose={onClose} closeLabel="Schließen">
      <div className="time-stats">
        <h3 className="time-stats-title">Woche {formatWeekLabel(monday)}</h3>
        {error && <p className="error">{error}</p>}

        {!error && days === null && <p className="muted">Wird geladen …</p>}
        {days !== null && days.length === 0 && (
          <p className="muted">In dieser Woche wurde nichts erledigt und keine Arbeitszeit gebucht.</p>
        )}

        {days?.map((day) => (
          <section key={day.date} className="time-stats-section" aria-label={formatDayLabel(day.date)}>
            <div className="time-stats-head">
              <h4 className="time-stats-title">{formatDayLabel(day.date)}</h4>
              <span className="time-stats-total" title="Gebuchte Arbeitszeit">
                {formatDuration(day.workSlots)}
              </span>
            </div>
            {day.todos.length === 0 ? (
              <p className="review-none">Nichts erledigt.</p>
            ) : (
              <ul className="review-list">
                {day.todos.map((todo) => (
                  <li key={todo.id} className="review-item">
                    <span className="review-title">{todo.title}</span>
                    {todo.category_name && (
                      <CategoryBadge variant="list" color={todo.category_color}>
                        {todo.category_name}
                      </CategoryBadge>
                    )}
                    <TypeBadge variant="list" type={todo.type} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <p className="time-stats-hint">
          Gezählt wird nur Arbeitszeit. Aufgaben, die vor diesem Update erledigt wurden, haben
          keinen Erledigt-Zeitpunkt und erscheinen hier nicht.
        </p>
      </div>
    </Modal>
  );
}

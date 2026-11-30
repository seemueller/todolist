// Fortschritt der Checkliste in der Beschreibung, etwa "2/5", fuer Listenzeile
// und Brett-Karte. Rendert nichts, wenn die Beschreibung keine Checkboxen hat.
// Gezaehlt wird ueber `checklistProgress` -- dieselbe Regel, nach der das
// Detailfenster die Haken setzt.
//
// variant="list"   -> .checklist-badge                         (Listenzeile)
// variant="kanban" -> .checklist-badge.checklist-badge--kanban (Karte im Brett)
// Vollstaendig erledigt: zusaetzlich .checklist-badge--complete.

import type { HTMLAttributes } from "react";
import { checklistProgress } from "../markdown";

export type ChecklistBadgeVariant = "list" | "kanban";

export interface ChecklistBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: ChecklistBadgeVariant;
  /** Die Beschreibung der Aufgabe, als Markdown-Quelltext. */
  description: string;
}

export function ChecklistBadge({
  variant = "list",
  description,
  className,
  ...rest
}: ChecklistBadgeProps) {
  const progress = checklistProgress(description);
  if (progress === null) return null;
  const { done, total } = progress;

  const classes = [
    "checklist-badge",
    variant === "kanban" ? "checklist-badge--kanban" : "",
    done === total ? "checklist-badge--complete" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={classes}
      role="img"
      aria-label={`${done} von ${total} Punkten erledigt`}
      title={`${done} von ${total} Punkten erledigt`}
      {...rest}
    >
      {done}/{total}
    </span>
  );
}

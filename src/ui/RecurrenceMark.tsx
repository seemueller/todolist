// Kleines Wiederholungs-Symbol an Listenzeile und Brettkarte. Kein Knopf,
// traegt aber eine Information -- darum role="img" mit aria-label statt
// aria-hidden (STYLEGUIDE.md, Abschnitt 3), und derselbe Text als Tooltip.

import type { HTMLAttributes } from "react";
import { RECURRENCE_LABELS, type Recurrence } from "../types";
import { RepeatIcon } from "./icons";

export interface RecurrenceMarkProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  recurrence: Recurrence;
}

/** "Wiederholt sich wöchentlich". */
function recurrenceText(recurrence: Recurrence): string {
  return `Wiederholt sich ${RECURRENCE_LABELS[recurrence].toLocaleLowerCase("de")}`;
}

export function RecurrenceMark({ recurrence, className, ...rest }: RecurrenceMarkProps) {
  const text = recurrenceText(recurrence);
  const classes = ["recurrence-mark", className ?? ""].filter(Boolean).join(" ");
  return (
    <span className={classes} role="img" aria-label={text} title={text} {...rest}>
      <RepeatIcon />
    </span>
  );
}

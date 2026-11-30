// Auswahlfeld fuer die Wiederholung einer Aufgabe: "Einmalig" plus die fuenf
// festen Werte aus RECURRENCES. Gebaut wie TypeSelect und mit derselben Pille
// (.type-select); .recurrence-select ist der eigene Griff fuer Tests. Gewaehlt
// wird nur im Detailfenster.

import type { SelectHTMLAttributes } from "react";
import { RECURRENCES, RECURRENCE_LABELS, toRecurrence, type Recurrence } from "../types";

export interface RecurrenceSelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange" | "children"> {
  /** `null` heisst einmalig. */
  value: Recurrence | null;
  onValueChange: (recurrence: Recurrence | null) => void;
}

export function RecurrenceSelect({ value, onValueChange, className, ...rest }: RecurrenceSelectProps) {
  const classes = ["type-select", "recurrence-select", className ?? ""].filter(Boolean).join(" ");

  return (
    <select
      className={classes}
      value={value ?? ""}
      // Der leere Optionswert ist "einmalig"; toRecurrence macht daraus null.
      onChange={(e) => onValueChange(toRecurrence(e.currentTarget.value))}
      {...rest}
    >
      <option value="">Einmalig</option>
      {RECURRENCES.map((recurrence) => (
        <option key={recurrence} value={recurrence}>
          {RECURRENCE_LABELS[recurrence]}
        </option>
      ))}
    </select>
  );
}

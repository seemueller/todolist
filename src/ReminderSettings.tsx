// Der Einstellungsabschnitt zur Erinnerung an faellige Aufgaben: ein Schalter.
// Der Wert liegt in localStorage (`listPrefs.ts`); `useDueReminder` liest ihn
// bei jeder Pruefung frisch, darum muss hier nichts weitergereicht werden.

import { useState } from "react";
import { loadDueReminderEnabled, saveDueReminderEnabled } from "./listPrefs";
import { isTauri } from "./sqlClient";
import { CheckIcon, IconButton } from "./ui";

export function ReminderSettings() {
  const [enabled, setEnabled] = useState(loadDueReminderEnabled);

  function toggle() {
    const next = !enabled;
    saveDueReminderEnabled(next);
    setEnabled(next);
  }

  return (
    <div className="reminder-settings">
      <div className="reminder-setting">
        <IconButton
          variant="checkbox"
          role="switch"
          aria-checked={enabled}
          aria-labelledby="reminder-setting-label"
          onClick={toggle}
        >
          {enabled && <CheckIcon />}
        </IconButton>
        <span id="reminder-setting-label" className="reminder-setting-label">
          Erinnerung an fällige Aufgaben
        </span>
      </div>
      <p className="reminder-hint">
        {isTauri()
          ? "Einmal am Tag — beim Start, sonst ab 9 Uhr — meldet eine Systembenachrichtigung, was heute fällig oder überfällig ist."
          : "Die Benachrichtigung gibt es nur in der App, nicht im Browser."}
      </p>
    </div>
  );
}

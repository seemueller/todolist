/* Neuer Wert von todos.completed_at bei einem Statuswechsel -- die SQL-Fassung
   von nextCompletedAt (src/types.ts), gegen completed_cases.json getestet.
   Eingebettet in ein UPDATE: "status" und "completed_at" sind dort die ALTEN
   Werte. :status ist der neue Status, :now der Zeitpunkt (UTC-ISO). Gelesen
   von src/todoStoreSql.ts und src-tauri/src/mcp/store.rs. */
CASE WHEN :status = 'done' THEN (CASE WHEN status = 'done' THEN completed_at ELSE :now END) ELSE NULL END

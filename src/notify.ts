// Duenne Schicht um `@tauri-apps/plugin-notification`. Im Browser -- Vite-Dev,
// Playwright, Vitest -- gibt es keine Systembenachrichtigung; dort tut die
// Funktion nichts. Das Plugin wird erst beim ersten Aufruf und nur in Tauri
// geladen, wie `plugin-opener` in `ui/Markdown.tsx`.

import { isTauri } from "./sqlClient";

/**
 * Zeigt eine Systembenachrichtigung. Fragt beim ersten Mal nach der
 * Erlaubnis; ist sie verweigert, passiert still nichts. Wirft nie: eine
 * Erinnerung, die nicht ankommt, darf die App nicht stoeren.
 *
 * @returns ob die Benachrichtigung abgeschickt wurde
 */
export async function sendSystemNotification(title: string, body: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const { isPermissionGranted, requestPermission, sendNotification } = await import(
      "@tauri-apps/plugin-notification"
    );
    let granted = await isPermissionGranted();
    if (!granted) granted = (await requestPermission()) === "granted";
    if (!granted) return false;
    sendNotification({ title, body });
    return true;
  } catch {
    return false;
  }
}

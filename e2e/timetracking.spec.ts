import { test, expect, type Page } from "@playwright/test";

/**
 * Die View zeigt immer die laufende Arbeitswoche. Die Zellen werden darum ueber
 * ihre Position im Raster angesprochen: 20 Spalten je Stundenzeile, vier je Tag.
 */
const COLUMNS_PER_DAY = 4;
const DAYS = 5;
const START_HOUR = 6;

function cell(page: Page, dayIndex: number, hour: number, quarter: number, days = DAYS) {
  const index =
    (hour - START_HOUR) * COLUMNS_PER_DAY * days + dayIndex * COLUMNS_PER_DAY + quarter;
  return page.locator(".time-cell").nth(index);
}

test.describe("Zeiterfassung", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "TodoList" })).toBeVisible();
  });

  /** Legt eine Kategorie an; ohne Kategorie kann nicht gebucht werden. */
  async function addCategory(page: Page, name: string) {
    await page.getByRole("button", { name: /Kategorien verwalten/i }).click();
    await page.getByPlaceholder(/Neue Kategorie/i).fill(name);
    await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
    await expect(page.locator(".category-name").getByText(name)).toBeVisible();
    await page.getByRole("button", { name: /Schließen/i }).click();
  }

  /** Stellt die Zeitart einer bestehenden Kategorie im Kategorien-Fenster um. */
  async function setTimeKind(page: Page, name: string, kind: "Keine" | "Intern" | "Extern") {
    await page.getByRole("button", { name: /Kategorien verwalten/i }).click();
    await page.getByRole("button", { name: `Zeitart ${name}: ${kind}` }).click();
    await page.getByRole("button", { name: /Schließen/i }).click();
  }

  /** Oeffnet das Einstellungs-Popup der Zeiterfassung. */
  async function openSettings(page: Page) {
    await page.getByRole("button", { name: /Einstellungen der Zeiterfassung/i }).click();
    await expect(page.locator(".time-settings")).toBeVisible();
  }

  async function openTimeView(page: Page) {
    await page.getByRole("button", { name: /Zur Ansicht Zeit wechseln/i }).click();
    await expect(page.locator(".time-daybar")).toBeVisible();
  }

  test("zeigt ohne Kategorie den Leerzustand", async ({ page }) => {
    await openTimeView(page);

    await expect(page.locator(".time-empty")).toBeVisible();
    await expect(page.locator(".time-grid")).toHaveCount(0);
  });

  test("blendet das Hinzufügen-Formular in der Zeit-Ansicht aus", async ({ page }) => {
    await expect(page.locator(".add-form")).toBeVisible();
    await openTimeView(page);

    await expect(page.locator(".add-form")).toHaveCount(0);
  });

  test("zeigt fünf Tagesspalten mit je vier Viertelstunden", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await expect(page.locator(".time-day-label")).toHaveCount(DAYS);
    await expect(page.locator(".time-cell")).toHaveCount(17 * COLUMNS_PER_DAY * DAYS);
    await expect(page.locator(".time-day-sum")).toHaveCount(DAYS);
  });

  test("bucht eine Viertelstunde und zeigt sie als Block", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).click();

    await expect(page.getByText("09:00–09:15")).toBeVisible();
    await expect(page.locator(".time-block-duration")).toHaveText("0:15");
    await expect(page.locator(".time-total strong")).toHaveText("0:15");
    await expect(page.locator(".time-day-sum").nth(0)).toHaveText("0:15");
    // Eine Kategorie ist von Haus aus Arbeitszeit, also kein Zusatz daneben.
    await expect(page.locator(".time-non-work")).toHaveCount(0);
  });

  test("zählt eine Kategorie ohne Arbeitszeit nicht gegen das Soll", async ({ page }) => {
    await addCategory(page, "Pause");
    await setTimeKind(page, "Pause", "Keine");
    await openTimeView(page);

    await cell(page, 0, 9, 0).click();
    await expect(page.locator(".time-block")).toHaveCount(1);

    // Die Buchung steht als Block und als Tagessumme, zaehlt aber weder in der
    // Wochensumme noch gegen das Soll — sie steht nur im Zusatz daneben.
    await expect(page.locator(".time-block-duration")).toHaveText("0:15");
    await expect(page.locator(".time-total strong")).toHaveText("0:00");
    await expect(page.locator(".time-non-work")).toHaveText("+ 0:15 keine Arbeitszeit");
    await expect(page.locator(".time-difference")).toHaveText("-40:00");
    await expect(page.locator(".time-day-sum").nth(0)).toHaveText("0:00");
  });

  test("zählt eine wieder auf Arbeitszeit gestellte Kategorie mit", async ({ page }) => {
    await addCategory(page, "Kunde");
    await setTimeKind(page, "Kunde", "Keine");
    await openTimeView(page);
    await cell(page, 0, 9, 0).click();
    await expect(page.locator(".time-total strong")).toHaveText("0:00");

    // Das Kategorien-Fenster haengt an der Filterleiste der Liste, also zurueck.
    await page.getByRole("button", { name: /Zur Ansicht Liste wechseln/i }).click();
    await setTimeKind(page, "Kunde", "Extern");
    await openTimeView(page);

    await expect(page.locator(".time-total strong")).toHaveText("0:15");
    await expect(page.locator(".time-non-work")).toHaveCount(0);
    await expect(page.locator(".time-difference")).toHaveText("-39:45");
  });

  test("malt beim Ziehen den ganzen Bereich einer Spalte", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 2, 9, 0).hover();
    await page.mouse.down();
    await cell(page, 2, 10, 3).hover();
    await page.mouse.up();

    await expect(page.getByText("09:00–11:00")).toBeVisible();
    await expect(page.locator(".time-block-duration")).toHaveText("2:00");
    await expect(page.locator(".time-day-sum").nth(2)).toHaveText("2:00");
  });

  test("malt nicht über die Tagesgrenze hinweg", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).hover();
    await page.mouse.down();
    await cell(page, 1, 9, 0).hover();
    await page.mouse.up();

    await expect(page.locator(".time-day-sum").nth(0)).toHaveText("0:15");
    await expect(page.locator(".time-day-sum").nth(1)).toHaveText("0:00");
  });

  test("leert eine Buchung beim zweiten Klick", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).click();
    await expect(page.locator(".time-block")).toHaveCount(1);

    await cell(page, 0, 9, 0).click();

    await expect(page.locator(".time-block")).toHaveCount(0);
  });

  test("gruppiert die Blockliste nach Tag", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).click();
    await cell(page, 3, 14, 0).click();

    await expect(page.locator(".time-block-group")).toHaveCount(2);
    await expect(page.locator(".time-block")).toHaveCount(2);
  });

  test("speichert eine Notiz am Block über einen Neuladevorgang hinweg", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).click();
    const note = page.locator(".time-note-input");
    await note.fill("Refactoring");
    await note.press("Enter");

    await page.reload();
    await openTimeView(page);

    await expect(page.locator(".time-note-input")).toHaveValue("Refactoring");
  });

  test("ordnet einen Block einer Aufgabe zu und zeigt die Zeit im Detailfenster", async ({
    page,
  }) => {
    await addCategory(page, "Alpha");
    await page.getByPlaceholder(/Was steht an/i).fill("Login reparieren");
    await page.getByRole("button", { name: /Aufgabe hinzufügen/i }).click();
    await expect(page.getByText("Login reparieren")).toBeVisible();

    await openTimeView(page);
    await cell(page, 0, 9, 0).click();
    await cell(page, 0, 9, 1).click();
    await expect(page.getByText("09:00–09:30")).toBeVisible();

    await page.locator(".time-todo-select").selectOption({ label: "Login reparieren" });

    // Ohne Notiz steht der Aufgabentitel im Raster und als Vorschlag im Notizfeld.
    await expect(page.locator(".time-note-label")).toHaveText("Login reparieren");
    await expect(page.locator(".time-note-input")).toHaveAttribute(
      "placeholder",
      "Login reparieren"
    );

    await page.reload();
    await openTimeView(page);
    await expect(page.locator(".time-todo-select option:checked")).toHaveText("Login reparieren");

    await page.getByRole("button", { name: /Zur Ansicht Liste wechseln/i }).click();
    await page.getByText("Login reparieren").dblclick();
    await expect(page.locator(".todo-modal-booked")).toHaveText("Gebucht: 30 min");
  });

  test("blättert Wochen und hält die Buchungen je Woche getrennt", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).click();
    await expect(page.locator(".time-total strong")).toHaveText("0:15");
    const label = await page.locator(".time-date").textContent();

    await page.getByRole("button", { name: /Nächste Woche/i }).click();
    await expect(page.locator(".time-total strong")).toHaveText("0:00");
    await expect(page.locator(".time-date")).not.toHaveText(label ?? "");

    await page.getByRole("button", { name: /Vorherige Woche/i }).click();
    await expect(page.locator(".time-total strong")).toHaveText("0:15");
    await expect(page.locator(".time-date")).toHaveText(label ?? "");
  });

  test("löscht einen ganzen Block", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await cell(page, 0, 9, 0).hover();
    await page.mouse.down();
    await cell(page, 0, 9, 1).hover();
    await page.mouse.up();
    await expect(page.locator(".time-block-duration")).toHaveText("0:30");

    await page.locator(".time-block .action-btn").click();

    await expect(page.locator(".time-block")).toHaveCount(0);
    await expect(page.locator(".time-total strong")).toHaveText("0:00");
  });

  test("zeigt die Differenz in der Kopfzeile, das Soll erst im Popup", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await expect(page.locator(".time-difference")).toHaveText("-40:00");
    await expect(page.locator(".time-difference")).toHaveClass(/behind/);
    // Die Kopfzeile bleibt frei von Einstellungen.
    await expect(page.locator(".time-target-value")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Woche als CSV exportieren/i })).toHaveCount(0);

    await cell(page, 0, 9, 0).click();
    await expect(page.locator(".time-difference")).toHaveText("-39:45");

    await openSettings(page);
    await expect(page.locator(".time-target-value")).toHaveText("8:00");
    await expect(page.locator(".time-setting-hint strong")).toHaveText("40:00");
  });

  test("schließt das Einstellungs-Popup über Escape und Overlay", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await openSettings(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".time-settings")).toHaveCount(0);

    await openSettings(page);
    await page.locator(".modal-overlay").click({ position: { x: 5, y: 5 } });
    await expect(page.locator(".time-settings")).toHaveCount(0);
  });

  test("verstellt die Sollzeit in Viertelstunden-Schritten und merkt sie sich", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    await openSettings(page);
    await page
      .getByRole("button", { name: /Sollzeit je Tag um 15 Minuten verringern/i })
      .click();
    await expect(page.locator(".time-target-value")).toHaveText("7:45");

    await page.reload();
    await openTimeView(page);
    await openSettings(page);
    await expect(page.locator(".time-target-value")).toHaveText("7:45");
  });

  test("schaltet das Wochenende zu und merkt es sich", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);
    await expect(page.locator(".time-day-label")).toHaveCount(5);

    await openSettings(page);
    await page.getByRole("button", { name: /Wochenende anzeigen/i }).click();

    await expect(page.locator(".time-day-label")).toHaveCount(7);
    await expect(page.locator(".time-cell.weekend")).toHaveCount(17 * COLUMNS_PER_DAY * 2);
    // Das Soll haengt an den Arbeitstagen, nicht an den Spalten.
    await expect(page.locator(".time-setting-hint strong")).toHaveText("40:00");

    await page.reload();
    await openTimeView(page);
    await expect(page.locator(".time-day-label")).toHaveCount(7);
  });

  test("legt bei sichtbarem Wochenende alle sieben Tage in eine Rasterzeile", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);
    await openSettings(page);
    await page.getByRole("button", { name: /Wochenende anzeigen/i }).click();
    await page.getByRole("button", { name: /Schließen/i }).click();
    await expect(page.locator(".time-day-label")).toHaveCount(7);

    // Erste und letzte Zelle der Stundenzeile liegen auf derselben Hoehe, die
    // erste Zelle der naechsten Stunde darunter. Faengt einen Umbruch im Grid.
    const cells = page.locator(".time-grid-row").first().locator(".time-cell");
    await expect(cells).toHaveCount(7 * COLUMNS_PER_DAY);
    const first = await cells.first().boundingBox();
    const last = await cells.nth(7 * COLUMNS_PER_DAY - 1).boundingBox();
    expect(last?.y).toBeCloseTo(first?.y ?? 0, 0);

    // Auch die Tagessummen stehen in einer Zeile.
    const sums = page.locator(".time-day-sum");
    const firstSum = await sums.first().boundingBox();
    const lastSum = await sums.nth(6).boundingBox();
    expect(lastSum?.y).toBeCloseTo(firstSum?.y ?? 0, 0);
  });

  test("bucht am Wochenende, wenn es sichtbar ist", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);
    await openSettings(page);
    await page.getByRole("button", { name: /Wochenende anzeigen/i }).click();
    await page.getByRole("button", { name: /Schließen/i }).click();
    await expect(page.locator(".time-day-label")).toHaveCount(7);

    await cell(page, 5, 10, 0, 7).click();

    await expect(page.locator(".time-total strong")).toHaveText("0:15");
    await expect(page.locator(".time-day-sum").nth(5)).toHaveText("0:15");
  });

  test("exportiert die Woche als CSV", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);
    await cell(page, 0, 9, 0).click();
    await expect(page.locator(".time-block")).toHaveCount(1);
    const note = page.locator(".time-note-input");
    await note.fill("Ticket 4711; Teil A");
    await note.press("Enter");

    await openSettings(page);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /Woche als CSV exportieren/i }).click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/^zeiterfassung-\d{4}-\d{2}-\d{2}\.csv$/);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const csv = Buffer.concat(chunks).toString("utf8");
    expect(csv).toContain("Datum;Von;Bis;Dauer;Minuten;Kategorie;Art;Notiz");
    expect(csv).toContain('09:00;09:15;0:15;15;Alpha;intern;"Ticket 4711; Teil A"');
  });

  test("zeigt die Notiz mitten im Block und zieht sie mit", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);

    // 09:00-10:00 buchen und eine Notiz an den Block schreiben.
    await cell(page, 0, 9, 0).hover();
    await page.mouse.down();
    await cell(page, 0, 9, 3).hover();
    await page.mouse.up();
    const note = page.getByRole("textbox", { name: /Notiz für .* 09:00/ });
    await note.fill("Ticket 4711");
    await note.press("Enter");

    const label = page.locator(".time-note-label");
    await expect(label).toHaveCount(1);
    await expect(label).toHaveText("Ticket 4711");
    await expect(label).toHaveCSS("pointer-events", "none");

    // Der Block waechst bis 10:30; die Beschriftung sitzt danach in der
    // breitesten Stundenzeile, also weiterhin in der ersten.
    await cell(page, 0, 10, 0).hover();
    await page.mouse.down();
    await cell(page, 0, 10, 1).hover();
    await page.mouse.up();

    await expect(page.locator(".time-block-duration")).toHaveText("1:30");
    await expect(label).toHaveCount(1);
    await expect(label).toHaveText("Ticket 4711");

    // Eine einzelne Viertelstunde traegt keine Beschriftung.
    await cell(page, 1, 9, 0).click();
    const short = page.getByRole("textbox", { name: /Notiz für .* 09:00/ }).last();
    await short.fill("Zu kurz");
    await short.press("Enter");

    await expect(page.locator(".time-note-label")).toHaveCount(1);
  });

  test("zeigt die Auswertung als Prozentanteile der Arbeitszeit", async ({ page }) => {
    await addCategory(page, "Alpha");
    await addCategory(page, "Pause");
    await setTimeKind(page, "Pause", "Keine");
    await openTimeView(page);

    // Alpha 45 Minuten, Pause 15 Minuten: Alpha traegt die ganze Arbeitszeit.
    await page.getByRole("button", { name: "Pinsel Alpha" }).click();
    await cell(page, 0, 9, 0).click();
    await cell(page, 0, 9, 1).click();
    await cell(page, 0, 9, 2).click();
    await page.getByRole("button", { name: "Pinsel Pause" }).click();
    await cell(page, 0, 12, 0).click();

    await page.getByRole("button", { name: /Auswertung der Zeiterfassung/i }).click();
    await expect(page.locator(".time-stats")).toBeVisible();

    const week = page.locator(".time-stats-section").first();
    await expect(week.locator(".time-share")).toHaveCount(1);
    await expect(week.locator(".time-share-duration")).toHaveText("0:45");
    await expect(week.locator(".time-share-percent")).toHaveText("100,0 %");
    await expect(week.locator(".time-stats-total")).toHaveText("0:45");
  });

  test("blättert den Monat in der Auswertung unabhängig von der Woche", async ({ page }) => {
    await addCategory(page, "Alpha");
    await openTimeView(page);
    await cell(page, 0, 9, 0).click();

    const weekLabel = await page.locator(".time-date").textContent();

    await page.getByRole("button", { name: /Auswertung der Zeiterfassung/i }).click();
    const month = page.locator(".time-stats-section").nth(1);
    const before = await month.locator(".time-stats-title").textContent();

    await page.getByRole("button", { name: "Nächster Monat" }).click();
    await expect(month.locator(".time-stats-title")).not.toHaveText(before ?? "");
    // Der leere Folgemonat faellt auf null zurueck, die Woche bleibt stehen.
    await expect(month.locator(".time-stats-total")).toHaveText("0:00");
    await expect(page.locator(".time-stats-section").first().locator(".time-stats-total")).toHaveText(
      "0:15"
    );

    await page.keyboard.press("Escape");
    await expect(page.locator(".time-stats")).toHaveCount(0);
    await expect(page.locator(".time-date")).toHaveText(weekLabel ?? "");
  });

  test("wechselt zwischen allen drei Ansichten", async ({ page }) => {
    await openTimeView(page);
    await page.getByRole("button", { name: /Zur Ansicht Brett wechseln/i }).click();
    await expect(page.locator(".kanban-wrapper")).toBeVisible();

    await page.getByRole("button", { name: /Zur Ansicht Liste wechseln/i }).click();
    await expect(page.locator(".filter-bar")).toBeVisible();
  });
});

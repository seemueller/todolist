import { describe, it, expect, beforeEach } from "vitest";
import { localTimeStore } from "./timeStoreLocal";
import { DEFAULT_SETTINGS } from "./timeTypes";

describe("localTimeStore", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("liefert die Vorgabe, wenn noch keine Einstellungen gespeichert sind", async () => {
    const settings = await localTimeStore.getSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it("kappt ein absurdes Ziel beim Speichern der Einstellungen", async () => {
    const saved = await localTimeStore.saveSettings({
      targetSlotsPerDay: 999,
      showWeekend: true,
    });
    expect(saved.targetSlotsPerDay).toBe(64);
    expect(saved.showWeekend).toBe(true);

    const reloaded = await localTimeStore.getSettings();
    expect(reloaded.targetSlotsPerDay).toBe(64);
  });

  it("faellt bei einem nicht endlichen Ziel auf die Vorgabe zurueck", async () => {
    const saved = await localTimeStore.saveSettings({
      targetSlotsPerDay: NaN,
      showWeekend: false,
    });
    expect(saved.targetSlotsPerDay).toBe(DEFAULT_SETTINGS.targetSlotsPerDay);
  });

  it("schreibt einen Tag und liest ihn sortiert nach Slot zurueck", async () => {
    await localTimeStore.saveDay("2026-09-03", [
      { slot: 40, category_id: 1, note: "", todo_id: null },
      { slot: 33, category_id: 1, note: "", todo_id: null },
      { slot: 36, category_id: 2, note: "", todo_id: null },
    ]);

    const slots = await localTimeStore.listSlots("2026-09-03");
    expect(slots.map((s) => s.slot)).toEqual([33, 36, 40]);
  });

  it("ersetzt den Tagesstand statt anzuhaengen", async () => {
    await localTimeStore.saveDay("2026-09-03", [{ slot: 33, category_id: 1, note: "", todo_id: null }]);
    await localTimeStore.saveDay("2026-09-03", [{ slot: 40, category_id: 2, note: "", todo_id: null }]);

    const slots = await localTimeStore.listSlots("2026-09-03");
    expect(slots).toEqual([{ slot: 40, category_id: 2, note: "", todo_id: null }]);
  });

  it("laesst Buchungen anderer Tage beim Ersetzen unangetastet", async () => {
    await localTimeStore.saveDay("2026-09-02", [{ slot: 10, category_id: 1, note: "", todo_id: null }]);
    await localTimeStore.saveDay("2026-09-03", [{ slot: 20, category_id: 2, note: "", todo_id: null }]);

    const day1 = await localTimeStore.listSlots("2026-09-02");
    expect(day1).toEqual([{ slot: 10, category_id: 1, note: "", todo_id: null }]);
  });

  it("liefert mit listRange alle Buchungen eines Zeitraums, nach Datum und Slot sortiert", async () => {
    await localTimeStore.saveDay("2026-09-03", [{ slot: 20, category_id: 2, note: "", todo_id: null }]);
    await localTimeStore.saveDay("2026-09-01", [
      { slot: 33, category_id: 1, note: "a", todo_id: null },
      { slot: 32, category_id: 1, note: "a", todo_id: null },
    ]);

    const records = await localTimeStore.listRange("2026-09-01", "2026-09-03");

    expect(records).toEqual([
      { date: "2026-09-01", slot: 32, category_id: 1, note: "a", todo_id: null },
      { date: "2026-09-01", slot: 33, category_id: 1, note: "a", todo_id: null },
      { date: "2026-09-03", slot: 20, category_id: 2, note: "", todo_id: null },
    ]);
  });

  it("schliesst bei listRange beide Grenztage ein und laesst alles davor und danach weg", async () => {
    await localTimeStore.saveDay("2026-08-31", [{ slot: 32, category_id: 1, note: "", todo_id: null }]);
    await localTimeStore.saveDay("2026-09-01", [{ slot: 32, category_id: 1, note: "", todo_id: null }]);
    await localTimeStore.saveDay("2026-09-30", [{ slot: 32, category_id: 1, note: "", todo_id: null }]);
    await localTimeStore.saveDay("2026-10-01", [{ slot: 32, category_id: 1, note: "", todo_id: null }]);

    const records = await localTimeStore.listRange("2026-09-01", "2026-09-30");

    expect(records.map((r) => r.date)).toEqual(["2026-09-01", "2026-09-30"]);
  });

  it("liest alte Eintraege ohne Aufgabe als todo_id null", async () => {
    localStorage.setItem(
      "todolist_timeslots",
      JSON.stringify([
        { date: "2026-09-03", slot: 32, category_id: 1, note: "alt" },
        { date: "2026-09-03", slot: 33, category_id: 1, note: "", todo_id: "kaputt" },
      ])
    );
    const slots = await localTimeStore.listSlots("2026-09-03");
    expect(slots).toEqual([
      { slot: 32, category_id: 1, note: "alt", todo_id: null },
      { slot: 33, category_id: 1, note: "", todo_id: null },
    ]);
  });

  it("setzt die Aufgabe eines Blocks und zaehlt ihre Viertelstunden ueber alle Tage", async () => {
    await localTimeStore.saveDay("2026-09-02", [{ slot: 10, category_id: 1, note: "", todo_id: 5 }]);
    await localTimeStore.saveDay("2026-09-03", [
      { slot: 32, category_id: 1, note: "", todo_id: null },
      { slot: 33, category_id: 1, note: "", todo_id: null },
      { slot: 40, category_id: 1, note: "", todo_id: null },
    ]);

    const saved = await localTimeStore.setBlockTodo("2026-09-03", 33, 5);

    expect(saved.map((s) => s.todo_id)).toEqual([5, 5, null]);
    expect(await localTimeStore.countTodoSlots(5)).toBe(3);
    expect(await localTimeStore.countTodoSlots(6)).toBe(0);
  });

  it("leert einen ganzen Block mit clearBlock", async () => {
    await localTimeStore.saveDay("2026-09-03", [
      { slot: 32, category_id: 1, note: "", todo_id: null },
      { slot: 33, category_id: 1, note: "", todo_id: null },
      { slot: 34, category_id: 1, note: "", todo_id: null },
      { slot: 40, category_id: 1, note: "", todo_id: null },
    ]);

    await localTimeStore.clearBlock("2026-09-03", 32, 35);

    const slots = await localTimeStore.listSlots("2026-09-03");
    expect(slots.map((s) => s.slot)).toEqual([40]);
  });
});

import { describe, it, expect, beforeEach, vi } from "vitest";

const isTauri = vi.fn();
const select = vi.fn();
vi.mock("./sqlClient", () => ({
  isTauri: () => isTauri(),
  getDb: () => Promise.resolve({ select }),
}));

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const save = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => save(...args),
}));

import { exportData, offerFile, runDailyBackup } from "./backupDb";

describe("backupDb", () => {
  beforeEach(() => {
    isTauri.mockReset();
    select.mockReset();
    invoke.mockReset();
    save.mockReset();
    localStorage.clear();
  });

  it("exportiert im Browser aus dem localStorage", async () => {
    isTauri.mockReturnValue(false);
    const data = await exportData();
    expect(data.todos).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it("exportiert in Tauri aus SQLite", async () => {
    isTauri.mockReturnValue(true);
    select.mockResolvedValue([]);
    await exportData();
    expect(select).toHaveBeenCalled();
  });

  describe("runDailyBackup", () => {
    it("ruft den Command mit dem Kalendertag in Ortszeit", async () => {
      isTauri.mockReturnValue(true);
      invoke.mockResolvedValue("angelegt: x");
      const info = vi.spyOn(console, "info").mockImplementation(() => {});

      await runDailyBackup(new Date(2026, 10, 30, 23, 59));

      expect(invoke).toHaveBeenCalledWith("run_daily_backup", { today: "2026-11-30" });
      info.mockRestore();
    });

    it("tut im Browser nichts", async () => {
      isTauri.mockReturnValue(false);
      await runDailyBackup();
      expect(invoke).not.toHaveBeenCalled();
    });
  });

  describe("offerFile", () => {
    it("speichert in Tauri ueber Dialog und Command", async () => {
      isTauri.mockReturnValue(true);
      save.mockResolvedValue("C:\\Users\\x\\export.json");
      invoke.mockResolvedValue(undefined);

      expect(await offerFile("{}", "todolist-export-2026-11-30.json")).toBe(true);

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ defaultPath: "todolist-export-2026-11-30.json" })
      );
      expect(invoke).toHaveBeenCalledWith("save_export_file", {
        path: "C:\\Users\\x\\export.json",
        contents: "{}",
      });
    });

    it("schreibt nichts, wenn der Dialog abgebrochen wird", async () => {
      isTauri.mockReturnValue(true);
      save.mockResolvedValue(null);

      expect(await offerFile("{}", "x.json")).toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    });

    it("laedt im Browser ueber ein Blob herunter", async () => {
      isTauri.mockReturnValue(false);
      const createObjectURL = vi.fn(() => "blob:x");
      const revokeObjectURL = vi.fn();
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

      expect(await offerFile("{}", "todolist-export.json")).toBe(true);

      expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
      expect(click).toHaveBeenCalledTimes(1);
      const link = click.mock.contexts[0] as HTMLAnchorElement;
      expect(link.download).toBe("todolist-export.json");
      expect(save).not.toHaveBeenCalled();
      click.mockRestore();
    });
  });
});

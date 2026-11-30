import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ value: false }));
const plugin = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));

vi.mock("./sqlClient", () => ({ isTauri: () => tauri.value }));
vi.mock("@tauri-apps/plugin-notification", () => plugin);

import { sendSystemNotification } from "./notify";

describe("sendSystemNotification", () => {
  beforeEach(() => {
    tauri.value = true;
    plugin.isPermissionGranted.mockReset();
    plugin.requestPermission.mockReset();
    plugin.sendNotification.mockReset();
  });

  it("tut im Browser nichts", async () => {
    tauri.value = false;
    expect(await sendSystemNotification("T", "B")).toBe(false);
    expect(plugin.isPermissionGranted).not.toHaveBeenCalled();
  });

  it("schickt ohne Nachfrage, wenn die Erlaubnis schon da ist", async () => {
    plugin.isPermissionGranted.mockResolvedValue(true);
    expect(await sendSystemNotification("T", "B")).toBe(true);
    expect(plugin.requestPermission).not.toHaveBeenCalled();
    expect(plugin.sendNotification).toHaveBeenCalledWith({ title: "T", body: "B" });
  });

  it("fragt beim ersten Mal nach der Erlaubnis", async () => {
    plugin.isPermissionGranted.mockResolvedValue(false);
    plugin.requestPermission.mockResolvedValue("granted");
    expect(await sendSystemNotification("T", "B")).toBe(true);
    expect(plugin.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("bleibt still, wenn die Erlaubnis verweigert wird", async () => {
    plugin.isPermissionGranted.mockResolvedValue(false);
    plugin.requestPermission.mockResolvedValue("denied");
    expect(await sendSystemNotification("T", "B")).toBe(false);
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });

  it("wirft nicht, wenn das Plugin ausfaellt", async () => {
    plugin.isPermissionGranted.mockRejectedValue(new Error("nicht registriert"));
    expect(await sendSystemNotification("T", "B")).toBe(false);
  });
});

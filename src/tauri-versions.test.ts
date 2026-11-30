import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
// Aliased wie in migrations.test.ts: jsdom ersetzt das globale URL.
import { URL as NodeURL } from "node:url";

// `tauri build` bricht ab, wenn ein @tauri-apps-Paket und sein Rust-Crate
// nicht dieselbe Major/Minor haben ("Found version mismatched Tauri
// packages"). Das faellt sonst erst im Release-Workflow auf -- schon zweimal
// passiert, zuletzt bei 0.23.0, als neue Plugins @tauri-apps/api still auf eine
// neuere Minor zogen. Darum hier, wo CI es bei jedem Push sieht.

const PAIRS: Record<string, string> = {
  "@tauri-apps/api": "tauri",
  "@tauri-apps/plugin-dialog": "tauri-plugin-dialog",
  "@tauri-apps/plugin-notification": "tauri-plugin-notification",
  "@tauri-apps/plugin-opener": "tauri-plugin-opener",
  "@tauri-apps/plugin-sql": "tauri-plugin-sql",
  "@tauri-apps/plugin-updater": "tauri-plugin-updater",
};

function read(path: string): string {
  return readFileSync(new NodeURL(path, import.meta.url), "utf8");
}

const npmLock = JSON.parse(read("../package-lock.json")) as {
  packages: Record<string, { version?: string }>;
};
const cargoLock = read("../src-tauri/Cargo.lock");

function cargoVersion(crate: string): string | undefined {
  const match = cargoLock.match(new RegExp(`\\[\\[package\\]\\]\\nname = "${crate}"\\nversion = "([^"]+)"`));
  return match?.[1];
}

const minor = (version: string) => version.split(".").slice(0, 2).join(".");

describe("Tauri-Versionen", () => {
  it.each(Object.entries(PAIRS))("%s und %s haben dieselbe Minor", (npmName, crate) => {
    const npm = npmLock.packages[`node_modules/${npmName}`]?.version;
    const rust = cargoVersion(crate);
    // Ein Paarteil, das es nicht (mehr) gibt, ist kein Fehler dieses Tests --
    // aber beide muessen dann fehlen, sonst ist eins vergessen worden.
    if (npm === undefined && rust === undefined) return;
    expect(npm, `${npmName} fehlt in package-lock.json`).toBeDefined();
    expect(rust, `${crate} fehlt in Cargo.lock`).toBeDefined();
    expect(minor(npm!)).toBe(minor(rust!));
  });

  it("hat genau eine Kopie von @tauri-apps/api", () => {
    const copies = Object.keys(npmLock.packages).filter((k) => k.endsWith("node_modules/@tauri-apps/api"));
    expect(copies).toEqual(["node_modules/@tauri-apps/api"]);
  });
});

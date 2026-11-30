import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
// Aliased: the jsdom test environment replaces the global `URL` with its own
// implementation, which resolves relative URLs against a fake page origin
// instead of the file system. Importing Node's URL under a distinct name
// sidesteps that shadowing so the relative path below resolves to a real file.
import { URL as NodeURL } from "node:url";

const source = readFileSync(new NodeURL("../src-tauri/src/lib.rs", import.meta.url), "utf8");

function migrationVersions(): number[] {
  return [...source.matchAll(/version:\s*(\d+)/g)].map((m) => Number(m[1]));
}

describe("sql migrations", () => {
  // Parallel entwickelte Zweige reservieren ihre Versionsnummer vorab, darum
  // darf zwischen zwei Migrationen eine Luecke stehen, bis der andere Zweig
  // gemergt ist (Migration 18 kam vor 17). Was nie passieren darf: eine
  // doppelte Nummer oder eine, die kleiner ist als ihr Vorgaenger -- dann
  // liefe eine Migration auf bestehenden Installationen nie.
  it("numbers migrations from 1 strictly ascending without duplicates", () => {
    const versions = migrationVersions();
    expect(versions[0]).toBe(1);
    for (let i = 1; i < versions.length; i++) {
      expect(versions[i]).toBeGreaterThan(versions[i - 1]);
    }
  });

  it("creates the tables the time tracking needs", () => {
    expect(source).toContain("CREATE TABLE IF NOT EXISTS time_slots");
    expect(source).toContain("CREATE TABLE IF NOT EXISTS time_settings");
    expect(source).toContain("CREATE TABLE IF NOT EXISTS app_settings");
  });

  it("gives todos a status column", () => {
    expect(source).toContain("ALTER TABLE todos ADD COLUMN status");
  });

  it("gives todos a description column", () => {
    expect(source).toContain("ALTER TABLE todos ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  });

  it("adds the deleted_at column the trash needs", () => {
    expect(source).toContain("add_deleted_at_to_todos");
    expect(source).toContain("ALTER TABLE todos ADD COLUMN deleted_at TEXT DEFAULT NULL;");
  });

  it("gives categories a time_kind column defaulting to internal", () => {
    expect(source).toContain("add_time_kind_to_categories");
    expect(source).toContain(
      "ALTER TABLE categories ADD COLUMN time_kind TEXT NOT NULL DEFAULT 'internal';"
    );
  });

  it("gives todos a board_order column defaulting to zero", () => {
    expect(source).toContain("add_board_order_to_todos");
    expect(source).toContain(
      "ALTER TABLE todos ADD COLUMN board_order REAL NOT NULL DEFAULT 0;"
    );
  });

  it("gives todos a type column defaulting to task", () => {
    expect(source).toContain("add_type_to_todos");
    expect(source).toContain("ALTER TABLE todos ADD COLUMN type TEXT NOT NULL DEFAULT 'task';");
  });

  it("gives categories a name_key column with a unique index (dedup backstop)", () => {
    expect(source).toContain("add_name_key_to_categories");
    expect(source).toContain("ALTER TABLE categories ADD COLUMN name_key TEXT;");
    expect(source).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_name_key ON categories(name_key);"
    );
  });

  it("adds the todo_tags table with a cascading foreign key", () => {
    expect(source).toContain("add_todo_tags");
    expect(source).toContain("CREATE TABLE IF NOT EXISTS todo_tags");
    expect(source).toContain("REFERENCES todos(id) ON DELETE CASCADE");
  });

  it("gives time_slots a todo_id column without a foreign key (migration 18)", () => {
    expect(source).toContain("add_todo_id_to_time_slots");
    expect(source).toContain("ALTER TABLE time_slots ADD COLUMN todo_id INTEGER DEFAULT NULL;");
    expect(source).not.toMatch(/todo_id INTEGER DEFAULT NULL REFERENCES/);
    expect(migrationVersions()).toContain(18);
  });

  it("gives todos a nullable completed_at column without backfill", () => {
    expect(source).toContain("add_completed_at_to_todos");
    expect(source).toContain("ALTER TABLE todos ADD COLUMN completed_at TEXT DEFAULT NULL;");
    // Altbestand bleibt NULL -- kein UPDATE, das den Zeitpunkt aus created_at raet.
    expect(source).not.toMatch(/UPDATE todos SET completed_at/);
  });

  it("gives todos a nullable recurrence column", () => {
    expect(source).toContain("add_recurrence_to_todos");
    expect(source).toContain("ALTER TABLE todos ADD COLUMN recurrence TEXT DEFAULT NULL;");
  });

  it("gives todos a nullable recurrence_anchor column (migration 20)", () => {
    expect(source).toContain("add_recurrence_anchor_to_todos");
    expect(source).toContain("ALTER TABLE todos ADD COLUMN recurrence_anchor INTEGER DEFAULT NULL;");
    expect(migrationVersions()).toContain(20);
  });
});

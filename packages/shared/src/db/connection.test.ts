import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { META_KEYS } from "../types.js";
import { closeDb, migrate, openDb } from "./connection.js";
import { getMeta } from "./meta.js";
import { createPulse, getPulse } from "./pulses.js";
import { makeTempDb, type TempDbHandle } from "./test-helpers.js";

describe("openDb / migrate / closeDb", () => {
  let h: TempDbHandle;

  beforeEach(() => {
    h = makeTempDb();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("creates missing parent directories for the db file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-db-nested-"));
    try {
      const nestedPath = path.join(dir, "a", "b", "c", "pulse.db");
      expect(fs.existsSync(path.dirname(nestedPath))).toBe(false);
      const db = openDb(nestedPath);
      expect(fs.existsSync(nestedPath)).toBe(true);
      closeDb(db);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sets journal_mode=WAL, foreign_keys=ON, busy_timeout=5000", () => {
    const journal = h.db.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
    expect(journal.journal_mode).toBe("wal");
    const fk = h.db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
    expect(fk.foreign_keys).toBe(1);
    const busy = h.db.prepare("PRAGMA busy_timeout").get() as { timeout: number };
    expect(busy.timeout).toBe(5000);
  });

  it("records schema_version=1 in meta", () => {
    expect(getMeta(h.db, META_KEYS.schemaVersion)).toBe("1");
  });

  it("creates all schema-v1 tables", () => {
    const rows = h.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    const names = rows.map((r) => r.name);
    for (const table of [
      "meta",
      "pulses",
      "tickets",
      "ticket_events",
      "findings",
      "actions",
      "pulse_requests",
    ]) {
      expect(names).toContain(table);
    }
  });

  it("migrate is idempotent on an already-migrated db", () => {
    expect(() => migrate(h.db)).not.toThrow();
    expect(getMeta(h.db, META_KEYS.schemaVersion)).toBe("1");
  });

  it("reopening an existing db keeps data and does not re-run migrations", () => {
    const pulse = createPulse(h.db, "manual");
    const db2 = h.reopen();
    expect(getMeta(db2, META_KEYS.schemaVersion)).toBe("1");
    expect(getPulse(db2, pulse.id)?.trigger).toBe("manual");
  });

  it("two connections to the same file see each other's writes (daemon + dashboard)", () => {
    const other = openDb(h.dbPath);
    try {
      const pulse = createPulse(h.db, "schedule");
      expect(getPulse(other, pulse.id)?.status).toBe("running");
    } finally {
      closeDb(other);
    }
  });

  it("enforces foreign keys (finding referencing a missing pulse throws)", () => {
    expect(() =>
      h.db
        .prepare("INSERT INTO findings (pulse_id, title, severity) VALUES (999, 't', 'info')")
        .run(),
    ).toThrow(/FOREIGN KEY|constraint/i);
  });

  it("enforces CHECK constraints (invalid pulse status throws)", () => {
    expect(() =>
      h.db
        .prepare(
          "INSERT INTO pulses (trigger, status, started_at) VALUES ('manual', 'bogus', '2026-01-01T00:00:00.000Z')",
        )
        .run(),
    ).toThrow(/CHECK|constraint/i);
  });

  it("closeDb closes the connection (subsequent queries throw)", () => {
    closeDb(h.db);
    expect(() => h.db.prepare("SELECT 1").get()).toThrow();
    h.db = openDb(h.dbPath); // so cleanup's close has something to close
  });
});

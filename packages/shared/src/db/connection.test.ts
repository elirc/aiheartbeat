import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { META_KEYS } from "../types.js";
import { closeDb, migrate, openDb } from "./connection.js";
import { getMeta } from "./meta.js";
import { createPulse, getPulse } from "./pulses.js";
import {
  DB_MODULE_URL,
  makeTempDb,
  runConcurrentChildren,
  type TempDbHandle,
} from "./test-helpers.js";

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

  it("sets busy_timeout before journal_mode (the WAL switch must be able to wait)", () => {
    // Order matters, not just the final values: the one-time journal_mode
    // switch takes an exclusive lock, and with busy_timeout still at its 0
    // default a concurrent first open fails immediately with SQLITE_BUSY.
    const source = fs.readFileSync(new URL("./connection.ts", import.meta.url), "utf8");
    const busyAt = source.indexOf("PRAGMA busy_timeout");
    const walAt = source.indexOf("PRAGMA journal_mode");
    expect(busyAt).toBeGreaterThan(-1);
    expect(walAt).toBeGreaterThan(-1);
    expect(busyAt).toBeLessThan(walAt);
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

  it("a connection whose version check went stale skips the migration instead of re-running it", () => {
    // The migration race, made deterministic: the loser reads schema_version
    // (0), and the winner applies v1 in full before the loser reaches the
    // write lock. Re-reading the version INSIDE the transaction is what turns
    // this from "table pulses already exists" into a clean skip.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-db-stale-"));
    try {
      const dbPath = path.join(dir, "pulse.db");
      const loser = new DatabaseSync(dbPath);
      const winner = new DatabaseSync(dbPath);
      try {
        for (const db of [loser, winner]) db.exec("PRAGMA busy_timeout = 5000;");

        let winnerRan = false;
        migrate(loser, {
          beforeWriteLock: () => {
            if (winnerRan) return;
            winnerRan = true;
            migrate(winner);
          },
        });

        expect(winnerRan).toBe(true);
        expect(getMeta(loser, META_KEYS.schemaVersion)).toBe("1");
        expect(
          loser
            .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='pulses'")
            .get(),
        ).toEqual({ n: 1 });
        // The db is usable from both connections afterwards.
        expect(createPulse(winner, "manual").id).toBe(1);
        expect(getPulse(loser, 1)?.trigger).toBe("manual");
      } finally {
        loser.close();
        winner.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("two processes opening the same brand-new db both succeed (migration race)", async () => {
    // The daemon and the dashboard can be started together against a db file
    // that does not exist yet. Both then run migration v1: the loser used to
    // die with "table pulses already exists" (its version read happened before
    // the write transaction), or with SQLITE_BUSY on the WAL switch.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-db-race-"));
    try {
      const dbPath = path.join(dir, "fresh", "pulse.db");
      const results = await runConcurrentChildren(
        [
          // A static import is hoisted above the start barrier, so module
          // loading is not part of what the children race on.
          `import { openDb, closeDb, getMeta } from ${JSON.stringify(DB_MODULE_URL)};`,
          `const db = openDb(dbPath);`,
          `process.stdout.write(JSON.stringify({`,
          `  index,`,
          `  version: getMeta(db, "schema_version"),`,
          `  tables: (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='pulses'").get() as { n: number }).n,`,
          `}));`,
          `closeDb(db);`,
        ].join("\n"),
        2,
        dbPath,
      );

      for (const result of results) {
        expect(
          { code: result.code, stderr: result.stderr },
          `child failed: ${result.stderr}`,
        ).toMatchObject({ code: 0 });
        expect(JSON.parse(result.stdout)).toMatchObject({ version: "1", tables: 1 });
      }

      // And the file is a normal, singly-migrated db afterwards.
      const db = openDb(dbPath);
      try {
        expect(getMeta(db, META_KEYS.schemaVersion)).toBe("1");
        expect(createPulse(db, "manual").id).toBe(1);
      } finally {
        closeDb(db);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("closeDb closes the connection (subsequent queries throw)", () => {
    closeDb(h.db);
    expect(() => h.db.prepare("SELECT 1").get()).toThrow();
    h.db = openDb(h.dbPath); // so cleanup's close has something to close
  });
});

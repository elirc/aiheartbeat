import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { META_KEYS } from "../types.js";

// SQLite connection + versioned migrations for the Pulse schema (v1).
// Two processes (daemon + dashboard) share the file; WAL + busy_timeout handle it.

/**
 * Open (creating if needed) the Pulse database at `dbPath`.
 * Creates the parent directory, sets the required pragmas, and runs migrations.
 */
export function openDb(dbPath: string): DatabaseSync {
  const parentDir = path.dirname(path.resolve(dbPath));
  fs.mkdirSync(parentDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  // busy_timeout FIRST: the one-time journal_mode switch takes an exclusive
  // lock, and with busy_timeout still 0 a concurrent first open fails outright
  // with SQLITE_BUSY instead of waiting its turn.
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

export function closeDb(db: DatabaseSync): void {
  db.close();
}

export interface MigrateHooks {
  /**
   * Test seam: invoked after the unlocked version pre-check and before the
   * write lock is taken. That gap is exactly where a second process can slip
   * in and apply the same migration, and it is unreachable from a single
   * thread otherwise — the test uses this to make that race deterministic.
   */
  beforeWriteLock?: (version: number) => void;
}

/**
 * Run all pending migrations. Each migration runs in its own transaction and
 * records its version in `meta.schema_version`. Safe to call repeatedly, and
 * safe to call from two processes opening the same fresh file at once: the
 * version is re-checked INSIDE the write transaction, so the process that
 * loses the race sees the winner's committed version and skips instead of
 * dying on "table pulses already exists".
 */
export function migrate(db: DatabaseSync, hooks: MigrateHooks = {}): void {
  // The meta table must exist before we can read the schema version.
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
  for (const migration of MIGRATIONS) {
    // Cheap unlocked pre-check: the common case is "nothing to do".
    if (migration.version <= readSchemaVersion(db)) continue;
    hooks.beforeWriteLock?.(migration.version);
    db.exec("BEGIN IMMEDIATE;");
    try {
      // Authoritative check, now that we hold the write lock. Another process
      // may have applied this exact migration while we waited for it.
      if (migration.version <= readSchemaVersion(db)) {
        db.exec("COMMIT;");
        continue;
      }
      migration.up(db);
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(META_KEYS.schemaVersion, String(migration.version));
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }
}

function readSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(META_KEYS.schemaVersion) as
    | { value: string }
    | undefined;
  if (!row) return 0;
  const version = Number(row.value);
  return Number.isFinite(version) ? version : 0;
}

/**
 * Internal helper for multi-statement store operations (not part of the public
 * store API). BEGIN IMMEDIATE so the write lock is taken up front; commits on
 * success, rolls back on throw.
 */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

interface Migration {
  version: number;
  up: (db: DatabaseSync) => void;
}

const MIGRATIONS: readonly Migration[] = [{ version: 1, up: migrateV1 }];

function migrateV1(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE pulses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger TEXT NOT NULL CHECK (trigger IN ('schedule','manual','startup')),
      status TEXT NOT NULL CHECK (status IN ('running','success','error','timeout','parse_error')),
      started_at TEXT NOT NULL,
      finished_at TEXT,
      summary TEXT,
      prompt TEXT,
      raw_response TEXT,
      error TEXT,
      num_turns INTEGER,
      duration_ms INTEGER,
      cost_usd REAL
    );

    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','in_progress','blocked','done','wont_do')),
      priority TEXT NOT NULL DEFAULT 'medium'
        CHECK (priority IN ('low','medium','high','critical')),
      labels TEXT NOT NULL DEFAULT '[]',
      created_by_pulse_id INTEGER REFERENCES pulses(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT
    );

    CREATE TABLE ticket_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES tickets(id),
      pulse_id INTEGER REFERENCES pulses(id),
      kind TEXT NOT NULL CHECK (kind IN ('created','updated','status_changed','commented','closed')),
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE findings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pulse_id INTEGER NOT NULL REFERENCES pulses(id),
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
      playbook TEXT,
      ticket_key TEXT
    );

    CREATE TABLE actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pulse_id INTEGER NOT NULL REFERENCES pulses(id),
      type TEXT NOT NULL,
      params TEXT NOT NULL,
      risk TEXT NOT NULL CHECK (risk IN ('safe','risky')),
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN
        ('pending_approval','approved','rejected','executing','executed','failed','skipped')),
      result TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      executed_at TEXT
    );

    CREATE TABLE pulse_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requested_at TEXT NOT NULL,
      consumed_at TEXT
    );

    CREATE INDEX idx_pulses_status ON pulses(status);
    CREATE INDEX idx_tickets_status ON tickets(status);
    CREATE INDEX idx_tickets_updated_at ON tickets(updated_at);
    CREATE INDEX idx_ticket_events_ticket_id ON ticket_events(ticket_id);
    CREATE INDEX idx_findings_pulse_id ON findings(pulse_id);
    CREATE INDEX idx_actions_status ON actions(status);
    CREATE INDEX idx_actions_pulse_id ON actions(pulse_id);
    CREATE INDEX idx_pulse_requests_consumed ON pulse_requests(consumed_at);
  `);
}

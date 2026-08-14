import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { closeDb, openDb } from "./connection.js";

// Shared helpers for the colocated db store tests. Not part of the public API.

export interface TempDbHandle {
  dir: string;
  dbPath: string;
  db: DatabaseSync;
  /** Close (ignoring "already closed") then delete the temp dir. */
  cleanup: () => void;
  /** Close the current handle and reopen the same file (persistence tests). */
  reopen: () => DatabaseSync;
}

export function makeTempDb(): TempDbHandle {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-db-test-"));
  const dbPath = path.join(dir, "pulse.db");
  const handle: TempDbHandle = {
    dir,
    dbPath,
    db: openDb(dbPath),
    cleanup: () => {
      try {
        closeDb(handle.db);
      } catch {
        // already closed by the test — fine
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
    reopen: () => {
      try {
        closeDb(handle.db);
      } catch {
        // already closed — fine
      }
      handle.db = openDb(dbPath);
      return handle.db;
    },
  };
  return handle;
}

/**
 * Deterministic injectable clock: returns the given ISO strings in order and
 * keeps returning the last one when exhausted.
 */
export function isoClock(...values: [string, ...string[]]): () => string {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)] as string;
}

/** Fixed timestamps used across the store tests. */
export const T0 = "2026-08-13T10:00:00.000Z";
export const T1 = "2026-08-13T11:00:00.000Z";
export const T2 = "2026-08-13T12:00:00.000Z";
export const T3 = "2026-08-13T13:00:00.000Z";

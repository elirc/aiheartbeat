import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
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

// ---------------------------------------------------------------------------
// Real multi-process helpers
//
// Some guards here are cross-PROCESS (SQLite write locks), and two connections
// inside one process can only ever interleave the way the test author writes
// them. These helpers run the same code in real child processes, released at
// one shared wall-clock instant, so the OS decides the interleaving.
// ---------------------------------------------------------------------------

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** file:// URL of the db barrel, for `import` inside a generated child script. */
export const DB_MODULE_URL = pathToFileURL(
  fileURLToPath(new URL("./index.ts", import.meta.url)),
).href;

export interface ChildResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run `body` (a TypeScript module body; `dbPath` and `index` are in scope) in
 * `count` child processes that all start their real work at the same instant.
 * `body` may contain static imports — they are hoisted above the barrier, so
 * module loading is not part of what the children race on.
 * Returns one result per child, in spawn order.
 */
export async function runConcurrentChildren(
  body: string,
  count: number,
  dbPath: string,
  opts: { delayMs?: number } = {},
): Promise<ChildResult[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-db-child-"));
  const scriptPath = path.join(dir, "child.ts");
  fs.writeFileSync(
    scriptPath,
    [
      `const dbPath = process.argv[2] as string;`,
      `const startAt = Number(process.argv[3]);`,
      `const index = Number(process.argv[4]);`,
      // Barrier: spin (not sleep) so every child leaves at the same tick.
      `while (Date.now() < startAt) { /* spin */ }`,
      body,
    ].join("\n"),
  );

  const startAt = Date.now() + (opts.delayMs ?? 400);
  try {
    return await Promise.all(
      Array.from({ length: count }, (_unused, index) =>
        runChild(scriptPath, [dbPath, String(startAt), String(index)]),
      ),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runChild(scriptPath: string, args: string[]): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    // `--import tsx` is resolved from cwd, hence the repo root.
    const child = spawn(process.execPath, ["--import", "tsx", scriptPath, ...args], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Fixed timestamps used across the store tests. */
export const T0 = "2026-08-13T10:00:00.000Z";
export const T1 = "2026-08-13T11:00:00.000Z";
export const T2 = "2026-08-13T12:00:00.000Z";
export const T3 = "2026-08-13T13:00:00.000Z";

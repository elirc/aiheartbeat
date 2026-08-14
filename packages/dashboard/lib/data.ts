// Lazy, memoized access to the Pulse config + SQLite handle.
//
// HARD RULE: nothing here runs at module scope. `next build` executes with no
// pulse.config.json present and must succeed, so the config is only loaded
// inside request handlers (every page is `dynamic = "force-dynamic"`), and a
// missing/broken config degrades to a friendly setup notice instead of a crash.

import { loadConfig, type LoadedConfig } from "@pulse/shared";
import { openDb } from "@pulse/shared/db";

type Db = ReturnType<typeof openDb>;

export interface PulseContext {
  config: LoadedConfig;
  db: Db;
}

export type ContextResult =
  | { ok: true; ctx: PulseContext }
  | { ok: false; error: string; stage: "config" | "db" };

// Memoized only on SUCCESS: while the user has not run `npm run pulse:init`
// yet, every request retries so the dashboard heals itself once the file
// appears — no restart required.
let cached: PulseContext | null = null;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Config + DB for this request, or a describable failure. Never throws. */
export function getPulseContext(): ContextResult {
  if (cached) return { ok: true, ctx: cached };

  let config: LoadedConfig;
  try {
    config = loadConfig();
  } catch (err) {
    return { ok: false, error: message(err), stage: "config" };
  }

  let db: Db;
  try {
    db = openDb(config.dbPath);
  } catch (err) {
    return {
      ok: false,
      error: `Cannot open the database at ${config.dbPath}: ${message(err)}`,
      stage: "db",
    };
  }

  cached = { config, db };
  return { ok: true, ctx: cached };
}

/** Convenience for read paths that only need the handle (null when unusable). */
export function getPulseContextOrNull(): PulseContext | null {
  const result = getPulseContext();
  return result.ok ? result.ctx : null;
}

/** Test/dev seam: drop the memoized handle (e.g. after a config change). */
export function resetPulseContext(): void {
  cached = null;
}

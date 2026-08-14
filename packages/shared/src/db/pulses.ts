import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "../types.js";
import type { PulseRow, PulseStatus, PulseTrigger } from "../types.js";
import { withTransaction } from "./connection.js";

// Pulse store: one row per heartbeat run.

interface PulseDbRow {
  id: number;
  trigger: PulseTrigger;
  status: PulseStatus;
  started_at: string;
  finished_at: string | null;
  summary: string | null;
  prompt: string | null;
  raw_response: string | null;
  error: string | null;
  num_turns: number | null;
  duration_ms: number | null;
  cost_usd: number | null;
}

function mapPulse(r: PulseDbRow): PulseRow {
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    summary: r.summary,
    prompt: r.prompt,
    rawResponse: r.raw_response,
    error: r.error,
    numTurns: r.num_turns,
    durationMs: r.duration_ms,
    costUsd: r.cost_usd,
  };
}

const SELECT = "SELECT * FROM pulses";

/** Insert a new pulse in status 'running' and return it. */
export function createPulse(
  db: DatabaseSync,
  trigger: PulseTrigger,
  now: () => string = nowIso,
): PulseRow {
  const res = db
    .prepare("INSERT INTO pulses (trigger, status, started_at) VALUES (?, 'running', ?)")
    .run(trigger, now());
  const row = getPulse(db, Number(res.lastInsertRowid));
  if (!row) throw new Error("createPulse: inserted pulse row not found");
  return row;
}

export type FinishPulsePatch = Partial<
  Pick<
    PulseRow,
    "status" | "summary" | "prompt" | "rawResponse" | "error" | "numTurns" | "durationMs" | "costUsd"
  >
> & { status: PulseStatus };

/** Set final status + finished_at, plus any provided result fields. */
export function finishPulse(
  db: DatabaseSync,
  id: number,
  patch: FinishPulsePatch,
  now: () => string = nowIso,
): void {
  const sets: string[] = ["status = ?", "finished_at = ?"];
  const values: (string | number | null)[] = [patch.status, now()];
  const columns = {
    summary: "summary",
    prompt: "prompt",
    rawResponse: "raw_response",
    error: "error",
    numTurns: "num_turns",
    durationMs: "duration_ms",
    costUsd: "cost_usd",
  } as const;
  for (const [field, column] of Object.entries(columns) as [keyof typeof columns, string][]) {
    const value = patch[field];
    if (value !== undefined) {
      sets.push(`${column} = ?`);
      values.push(value);
    }
  }
  db.prepare(`UPDATE pulses SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
}

export function setPulsePrompt(db: DatabaseSync, id: number, prompt: string): void {
  db.prepare("UPDATE pulses SET prompt = ? WHERE id = ?").run(prompt, id);
}

export function getPulse(db: DatabaseSync, id: number): PulseRow | undefined {
  const row = db.prepare(`${SELECT} WHERE id = ?`).get(id) as PulseDbRow | undefined;
  return row ? mapPulse(row) : undefined;
}

/** Newest first. */
export function listPulses(
  db: DatabaseSync,
  opts: { limit?: number; offset?: number } = {},
): PulseRow[] {
  const rows = db
    .prepare(`${SELECT} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(opts.limit ?? 50, opts.offset ?? 0) as unknown as PulseDbRow[];
  return rows.map(mapPulse);
}

export function getRunningPulse(db: DatabaseSync): PulseRow | undefined {
  const row = db.prepare(`${SELECT} WHERE status = 'running' ORDER BY id DESC LIMIT 1`).get() as
    | PulseDbRow
    | undefined;
  return row ? mapPulse(row) : undefined;
}

/** Most recent pulse with any non-running status. */
export function getLastFinishedPulse(db: DatabaseSync): PulseRow | undefined {
  const row = db.prepare(`${SELECT} WHERE status <> 'running' ORDER BY id DESC LIMIT 1`).get() as
    | PulseDbRow
    | undefined;
  return row ? mapPulse(row) : undefined;
}

/**
 * Recovery sweep: any pulse still 'running' that started before
 * `olderThanIso` is flipped to 'error'. Returns the number of rows updated.
 * ISO 8601 UTC strings compare correctly as text.
 *
 * Runs at daemon start, on every daemon poll tick, and inside
 * `claimPulseStart` — an orphan (hard kill, Ctrl+C on `pulse once`) must not
 * be able to wedge every later pulse until the next restart.
 */
export function failStaleRunningPulses(
  db: DatabaseSync,
  olderThanIso: string,
  now: () => string = nowIso,
): number {
  const res = db
    .prepare(
      "UPDATE pulses SET status = 'error', finished_at = ?, " +
        "error = 'Stale running pulse marked failed (stale recovery)' " +
        "WHERE status = 'running' AND started_at < ?",
    )
    .run(now(), olderThanIso);
  return Number(res.changes);
}

export type ClaimPulseStartResult =
  | { created: true; pulse: PulseRow }
  | { created: false; running: PulseRow };

/**
 * Atomically start a pulse, or report the one already running.
 *
 * This is the cross-process overlap guard. A bare `getRunningPulse` followed
 * by a bare `createPulse` is a check-then-act race: the daemon's cron tick and
 * a `pulse once` (or two daemons) can both read "nothing running" and both
 * insert, producing two concurrent pulses with duplicate gh side effects.
 * Here the whole read-decide-insert sequence happens under one BEGIN IMMEDIATE
 * write lock, so exactly one caller can ever get `created: true`.
 *
 * The same transaction ALSO expires a 'running' row that started before
 * `opts.staleBefore`, which makes the claim self-healing: an orphaned pulse is
 * cleared by the next caller instead of blocking every pulse until the daemon
 * happens to restart. Callers derive `staleBefore` from the longest a pulse
 * could legitimately still be alive (claude's timeout plus a grace margin).
 */
export function claimPulseStart(
  db: DatabaseSync,
  trigger: PulseTrigger,
  opts: { staleBefore: string },
  now: () => string = nowIso,
): ClaimPulseStartResult {
  return withTransaction(db, () => {
    let running = getRunningPulse(db);
    // Only sweep when there is actually something that looks abandoned, so the
    // common path is one indexed read instead of a table-wide UPDATE.
    if (running && running.startedAt < opts.staleBefore) {
      failStaleRunningPulses(db, opts.staleBefore, now);
      running = getRunningPulse(db);
    }
    if (running) return { created: false, running };
    return { created: true, pulse: createPulse(db, trigger, now) };
  });
}

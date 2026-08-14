import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "../types.js";
import type { ActionRisk, ActionRow, ActionStatus } from "../types.js";

// Actions store: proposed/executed gh actions with the claim/decide guards
// that defend against double execution.

interface ActionDbRow {
  id: number;
  pulse_id: number;
  type: string;
  params: string;
  risk: ActionRisk;
  reason: string;
  status: ActionStatus;
  result: string | null;
  error: string | null;
  created_at: string;
  decided_at: string | null;
  executed_at: string | null;
}

function mapAction(r: ActionDbRow): ActionRow {
  return {
    id: r.id,
    pulseId: r.pulse_id,
    type: r.type,
    params: JSON.parse(r.params) as Record<string, unknown>,
    risk: r.risk,
    reason: r.reason,
    status: r.status,
    result: r.result,
    error: r.error,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    executedAt: r.executed_at,
  };
}

export interface InsertActionInput {
  pulseId: number;
  type: string;
  params: Record<string, unknown>;
  risk: ActionRisk;
  reason: string;
  status: ActionStatus;
}

export function insertAction(
  db: DatabaseSync,
  input: InsertActionInput,
  now: () => string = nowIso,
): ActionRow {
  const res = db
    .prepare(
      "INSERT INTO actions (pulse_id, type, params, risk, reason, status, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      input.pulseId,
      input.type,
      JSON.stringify(input.params),
      input.risk,
      input.reason,
      input.status,
      now(),
    );
  const row = getAction(db, Number(res.lastInsertRowid));
  if (!row) throw new Error("insertAction: inserted action row not found");
  return row;
}

export function getAction(db: DatabaseSync, id: number): ActionRow | undefined {
  const row = db.prepare("SELECT * FROM actions WHERE id = ?").get(id) as ActionDbRow | undefined;
  return row ? mapAction(row) : undefined;
}

/**
 * Oldest first (FIFO — the daemon executes approved actions in this order).
 * `statuses` filters when provided and non-empty.
 */
export function listActions(
  db: DatabaseSync,
  opts: { statuses?: ActionStatus[]; pulseId?: number; limit?: number } = {},
): ActionRow[] {
  const statuses = opts.statuses ?? [];
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (statuses.length > 0) {
    clauses.push(`status IN (${statuses.map(() => "?").join(", ")})`);
    params.push(...statuses);
  }
  if (opts.pulseId !== undefined) {
    clauses.push("pulse_id = ?");
    params.push(opts.pulseId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT * FROM actions ${where} ORDER BY id ASC LIMIT ?`)
    .all(...params, opts.limit ?? 100) as unknown as ActionDbRow[];
  return rows.map(mapAction);
}

export function countActions(db: DatabaseSync, statuses?: ActionStatus[]): number {
  const filter = statuses ?? [];
  const where = filter.length > 0 ? `WHERE status IN (${filter.map(() => "?").join(", ")})` : "";
  const row = db.prepare(`SELECT COUNT(*) AS n FROM actions ${where}`).get(...filter) as {
    n: number;
  };
  return row.n;
}

/**
 * Atomically move an action to 'executing' — but only from one of
 * `fromStatuses`. A single guarded UPDATE with a changes===1 check is the
 * double-execution defense: two claimants can never both succeed.
 */
export function claimAction(db: DatabaseSync, id: number, fromStatuses: ActionStatus[]): boolean {
  if (fromStatuses.length === 0) return false;
  const placeholders = fromStatuses.map(() => "?").join(", ");
  const res = db
    .prepare(`UPDATE actions SET status = 'executing' WHERE id = ? AND status IN (${placeholders})`)
    .run(id, ...fromStatuses);
  return Number(res.changes) === 1;
}

/** Record the outcome of an executed action ('executed' or 'failed'). */
export function finalizeAction(
  db: DatabaseSync,
  id: number,
  outcome: { status: "executed" | "failed"; result?: string; error?: string },
  now: () => string = nowIso,
): void {
  db.prepare(
    "UPDATE actions SET status = ?, result = ?, error = ?, executed_at = ? WHERE id = ?",
  ).run(outcome.status, outcome.result ?? null, outcome.error ?? null, now(), id);
}

/**
 * Record a human decision. Guarded UPDATE from 'pending_approval' only —
 * returns false if the action was already decided (or in any other status).
 */
export function decideAction(
  db: DatabaseSync,
  id: number,
  decision: "approved" | "rejected",
  now: () => string = nowIso,
): boolean {
  const res = db
    .prepare(
      "UPDATE actions SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending_approval'",
    )
    .run(decision, now(), id);
  return Number(res.changes) === 1;
}

/**
 * Recovery sweep: an action still 'executing' long after any gh call could
 * still be alive was abandoned (crash, hard kill) — mark it failed.
 *
 * `olderThanIso` is mandatory and compared against `created_at`, because this
 * also runs while other processes are alive: a `pulse once` in another process
 * can legitimately hold an 'executing' row for the length of its gh call, and
 * flipping THAT row to 'failed' would both lie about the outcome and let the
 * same action be executed twice. Only rows older than the cutoff are touched.
 * ISO 8601 UTC strings compare correctly as text. Returns rows updated.
 */
export function failStaleExecutingActions(
  db: DatabaseSync,
  olderThanIso: string,
  now: () => string = nowIso,
): number {
  const res = db
    .prepare(
      "UPDATE actions SET status = 'failed', executed_at = ?, " +
        "error = 'Marked failed: action was abandoned while executing (stale recovery)' " +
        "WHERE status = 'executing' AND created_at < ?",
    )
    .run(now(), olderThanIso);
  return Number(res.changes);
}

import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "../types.js";

// Pulse requests: the dashboard's "Run pulse now" button inserts a row; the
// daemon's poll loop consumes them oldest-first.

export function requestPulse(db: DatabaseSync, now: () => string = nowIso): void {
  db.prepare("INSERT INTO pulse_requests (requested_at) VALUES (?)").run(now());
}

/**
 * Mark the oldest unconsumed request as consumed. Returns true if one was
 * consumed, false when none were pending. Single guarded UPDATE, so two
 * consumers cannot consume the same request.
 */
export function consumePulseRequest(db: DatabaseSync, now: () => string = nowIso): boolean {
  const res = db
    .prepare(
      "UPDATE pulse_requests SET consumed_at = ? WHERE id = " +
        "(SELECT id FROM pulse_requests WHERE consumed_at IS NULL ORDER BY id ASC LIMIT 1)",
    )
    .run(now());
  return Number(res.changes) === 1;
}

export function hasPendingPulseRequest(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT 1 AS present FROM pulse_requests WHERE consumed_at IS NULL LIMIT 1")
    .get();
  return row !== undefined;
}

// Read-only queries the store API in "@pulse/shared/db" does not expose.
//
// The pulse detail page has to show "ticket work attributed to THIS pulse", but
// the store only offers listTicketEvents(db, ticketId). Rather than N+1 walking
// every ticket, this module runs one parameterised read-only SELECT. Nothing
// here writes — all mutations go through the store API.

import type { ActionStatus, TicketEventKind } from "@pulse/shared";
import type { PulseContext } from "./data";

type Db = PulseContext["db"];

export interface PulseTicketEvent {
  id: number;
  ticketId: number;
  ticketKey: string;
  ticketTitle: string;
  kind: TicketEventKind;
  detail: string;
  createdAt: string;
}

interface RawRow {
  id: number;
  ticket_id: number;
  ticket_key: string;
  ticket_title: string;
  kind: string;
  detail: string;
  created_at: string;
}

/** Ticket events written by one pulse, oldest first. */
export function listTicketEventsByPulse(db: Db, pulseId: number, limit = 200): PulseTicketEvent[] {
  const rows = db
    .prepare(
      "SELECT e.id AS id, e.ticket_id AS ticket_id, t.key AS ticket_key, t.title AS ticket_title, " +
        "e.kind AS kind, e.detail AS detail, e.created_at AS created_at " +
        "FROM ticket_events e JOIN tickets t ON t.id = e.ticket_id " +
        "WHERE e.pulse_id = ? ORDER BY e.id ASC LIMIT ?",
    )
    .all(pulseId, limit) as unknown as RawRow[];

  return rows.map((row) => ({
    id: Number(row.id),
    ticketId: Number(row.ticket_id),
    ticketKey: String(row.ticket_key),
    ticketTitle: String(row.ticket_title),
    kind: row.kind as TicketEventKind,
    detail: String(row.detail ?? ""),
    createdAt: String(row.created_at),
  }));
}

/**
 * IDs of the most recently *decided or executed* actions in the given statuses,
 * newest first.
 *
 * Recency here is when the row last changed, NOT when it was created: an action
 * proposed days ago and approved a second ago belongs at the top of a "recent
 * decisions" panel. Ordering by id (creation order) would bury it behind every
 * action proposed since — and drop it off the panel entirely once more than
 * `limit` newer actions exist, which is the common case (safe actions execute
 * automatically every pulse while a risky one waits for a human).
 *
 * So: COALESCE(decided_at, executed_at, created_at) — decided_at covers
 * approve/reject, executed_at covers auto-executed safe actions (never decided
 * by a human), created_at covers 'skipped' rows, which get neither. Ties break
 * on id DESC so the order is total and stable. ISO 8601 UTC strings sort
 * lexicographically the same way they sort chronologically.
 *
 * The store's listActions() is ascending-only (the daemon needs FIFO), so a
 * panel built on it would freeze on the oldest rows once there are more actions
 * than the limit. Only the ids come from this query — the rows themselves are
 * still read through getAction(), so the row mapping lives in exactly one place.
 */
export function recentActionIds(db: Db, statuses: ActionStatus[], limit = 25): number[] {
  if (statuses.length === 0) return [];
  const placeholders = statuses.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT id FROM actions WHERE status IN (${placeholders}) ` +
        "ORDER BY COALESCE(decided_at, executed_at, created_at) DESC, id DESC LIMIT ?",
    )
    .all(...statuses, limit) as unknown as { id: number }[];
  return rows.map((row) => Number(row.id));
}

/** Per-pulse finding/action tallies for the pulses table (one query each). */
export interface PulseTallies {
  findings: Map<number, number>;
  actions: Map<number, number>;
}

interface TallyRow {
  pulse_id: number;
  n: number;
}

export function tallyByPulse(db: Db, pulseIds: number[]): PulseTallies {
  const findings = new Map<number, number>();
  const actions = new Map<number, number>();
  if (pulseIds.length === 0) return { findings, actions };

  const placeholders = pulseIds.map(() => "?").join(", ");
  const findingRows = db
    .prepare(
      `SELECT pulse_id, COUNT(*) AS n FROM findings WHERE pulse_id IN (${placeholders}) GROUP BY pulse_id`,
    )
    .all(...pulseIds) as unknown as TallyRow[];
  for (const row of findingRows) findings.set(Number(row.pulse_id), Number(row.n));

  const actionRows = db
    .prepare(
      `SELECT pulse_id, COUNT(*) AS n FROM actions WHERE pulse_id IN (${placeholders}) GROUP BY pulse_id`,
    )
    .all(...pulseIds) as unknown as TallyRow[];
  for (const row of actionRows) actions.set(Number(row.pulse_id), Number(row.n));

  return { findings, actions };
}

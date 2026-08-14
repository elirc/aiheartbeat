import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "../types.js";
import type {
  TicketEventKind,
  TicketEventRow,
  TicketPriority,
  TicketRow,
  TicketStatus,
} from "../types.js";
import { withTransaction } from "./connection.js";

// Ticket store — the agent's long-term memory ("internal Jira").
// Every mutation writes a ticket_events row and maintains updated_at.
// Keys are 'PL-' + id, assigned inside the insert transaction.

interface TicketDbRow {
  id: number;
  key: string;
  title: string;
  body: string;
  status: TicketStatus;
  priority: TicketPriority;
  labels: string;
  created_by_pulse_id: number | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

interface TicketEventDbRow {
  id: number;
  ticket_id: number;
  pulse_id: number | null;
  kind: TicketEventKind;
  detail: string;
  created_at: string;
}

function mapTicket(r: TicketDbRow): TicketRow {
  return {
    id: r.id,
    key: r.key,
    title: r.title,
    body: r.body,
    status: r.status,
    priority: r.priority,
    labels: JSON.parse(r.labels) as string[],
    createdByPulseId: r.created_by_pulse_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
  };
}

function mapEvent(r: TicketEventDbRow): TicketEventRow {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    pulseId: r.pulse_id,
    kind: r.kind,
    detail: r.detail,
    createdAt: r.created_at,
  };
}

function insertEvent(
  db: DatabaseSync,
  ticketId: number,
  pulseId: number | null,
  kind: TicketEventKind,
  detail: string,
  createdAt: string,
): void {
  db.prepare(
    "INSERT INTO ticket_events (ticket_id, pulse_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(ticketId, pulseId, kind, detail, createdAt);
}

function getTicketById(db: DatabaseSync, id: number): TicketRow | undefined {
  const row = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as TicketDbRow | undefined;
  return row ? mapTicket(row) : undefined;
}

const CLOSED_STATUSES: readonly TicketStatus[] = ["done", "wont_do"];

export interface CreateTicketInput {
  title: string;
  body?: string;
  priority?: TicketPriority;
  labels?: string[];
}

/**
 * Insert a ticket (status 'open') with key 'PL-<id>' assigned in the same
 * transaction, plus a 'created' event.
 */
export function createTicket(
  db: DatabaseSync,
  input: CreateTicketInput,
  pulseId?: number,
  now: () => string = nowIso,
): TicketRow {
  return withTransaction(db, () => {
    const ts = now();
    // The key column is NOT NULL UNIQUE; insert a placeholder that can never
    // collide, then set the real key from lastInsertRowid before committing.
    const placeholder = `PL-pending-${randomUUID()}`;
    const res = db
      .prepare(
        "INSERT INTO tickets (key, title, body, status, priority, labels, created_by_pulse_id, created_at, updated_at) " +
          "VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)",
      )
      .run(
        placeholder,
        input.title,
        input.body ?? "",
        input.priority ?? "medium",
        JSON.stringify(input.labels ?? []),
        pulseId ?? null,
        ts,
        ts,
      );
    const id = Number(res.lastInsertRowid);
    db.prepare("UPDATE tickets SET key = ? WHERE id = ?").run(`PL-${id}`, id);
    insertEvent(db, id, pulseId ?? null, "created", input.title, ts);
    const row = getTicketById(db, id);
    if (!row) throw new Error("createTicket: inserted ticket row not found");
    return row;
  });
}

export interface UpdateTicketPatch {
  title?: string;
  body?: string;
  priority?: TicketPriority;
  status?: TicketStatus;
}

/**
 * Apply a partial update. Emits a 'status_changed' event when status actually
 * changes and an 'updated' event when any of title/body/priority is provided.
 * Maintains closed_at when status moves into or out of done/wont_do.
 * A patch that changes nothing (empty, or status equal to the current one with
 * no other fields) is a no-op and emits no event.
 * Returns the updated row, or undefined if the key is unknown.
 */
export function updateTicket(
  db: DatabaseSync,
  key: string,
  patch: UpdateTicketPatch,
  pulseId?: number,
  now: () => string = nowIso,
): TicketRow | undefined {
  return withTransaction(db, () => {
    const existing = getTicketByKey(db, key);
    if (!existing) return undefined;

    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    const updatedFields: string[] = [];
    for (const field of ["title", "body", "priority"] as const) {
      const value = patch[field];
      if (value !== undefined) {
        sets.push(`${field} = ?`);
        values.push(value);
        updatedFields.push(field);
      }
    }
    const statusChanged = patch.status !== undefined && patch.status !== existing.status;
    if (patch.status !== undefined && statusChanged) {
      sets.push("status = ?");
      values.push(patch.status);
      sets.push("closed_at = ?");
      values.push(CLOSED_STATUSES.includes(patch.status) ? now() : null);
    }
    if (sets.length === 0) return existing; // nothing to do — no event, no updated_at bump

    const ts = now();
    sets.push("updated_at = ?");
    values.push(ts);
    db.prepare(`UPDATE tickets SET ${sets.join(", ")} WHERE id = ?`).run(...values, existing.id);

    if (statusChanged && patch.status !== undefined) {
      insertEvent(
        db,
        existing.id,
        pulseId ?? null,
        "status_changed",
        `${existing.status} -> ${patch.status}`,
        ts,
      );
    }
    if (updatedFields.length > 0) {
      insertEvent(db, existing.id, pulseId ?? null, "updated", updatedFields.join(", "), ts);
    }
    return getTicketById(db, existing.id);
  });
}

/** Append a 'commented' event (detail = body) and bump updated_at. */
export function commentTicket(
  db: DatabaseSync,
  key: string,
  body: string,
  pulseId?: number,
  now: () => string = nowIso,
): boolean {
  return withTransaction(db, () => {
    const existing = getTicketByKey(db, key);
    if (!existing) return false;
    const ts = now();
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(ts, existing.id);
    insertEvent(db, existing.id, pulseId ?? null, "commented", body, ts);
    return true;
  });
}

/**
 * Close a ticket as 'done' or 'wont_do', setting closed_at. Emits a
 * 'commented' event first when a comment is given, then a 'closed' event
 * whose detail is the resolution.
 */
export function closeTicket(
  db: DatabaseSync,
  key: string,
  resolution: "done" | "wont_do",
  comment?: string,
  pulseId?: number,
  now: () => string = nowIso,
): TicketRow | undefined {
  return withTransaction(db, () => {
    const existing = getTicketByKey(db, key);
    if (!existing) return undefined;
    const ts = now();
    db.prepare("UPDATE tickets SET status = ?, closed_at = ?, updated_at = ? WHERE id = ?").run(
      resolution,
      ts,
      ts,
      existing.id,
    );
    if (comment !== undefined && comment.length > 0) {
      insertEvent(db, existing.id, pulseId ?? null, "commented", comment, ts);
    }
    insertEvent(db, existing.id, pulseId ?? null, "closed", resolution, ts);
    return getTicketById(db, existing.id);
  });
}

export function getTicketByKey(db: DatabaseSync, key: string): TicketRow | undefined {
  const row = db.prepare("SELECT * FROM tickets WHERE key = ?").get(key) as
    | TicketDbRow
    | undefined;
  return row ? mapTicket(row) : undefined;
}

/**
 * List tickets, most recently updated first. `statuses` filters when provided
 * and non-empty (an empty array means "no filter", same as undefined).
 */
export function listTickets(
  db: DatabaseSync,
  opts: { statuses?: TicketStatus[]; limit?: number; offset?: number } = {},
): TicketRow[] {
  const statuses = opts.statuses ?? [];
  const where =
    statuses.length > 0 ? `WHERE status IN (${statuses.map(() => "?").join(", ")})` : "";
  const rows = db
    .prepare(`SELECT * FROM tickets ${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...statuses, opts.limit ?? 100, opts.offset ?? 0) as unknown as TicketDbRow[];
  return rows.map(mapTicket);
}

export function countTickets(db: DatabaseSync, statuses?: TicketStatus[]): number {
  const filter = statuses ?? [];
  const where = filter.length > 0 ? `WHERE status IN (${filter.map(() => "?").join(", ")})` : "";
  const row = db.prepare(`SELECT COUNT(*) AS n FROM tickets ${where}`).get(...filter) as {
    n: number;
  };
  return row.n;
}

/** Events for one ticket, oldest first. */
export function listTicketEvents(db: DatabaseSync, ticketId: number): TicketEventRow[] {
  const rows = db
    .prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id ASC")
    .all(ticketId) as unknown as TicketEventDbRow[];
  return rows.map(mapEvent);
}

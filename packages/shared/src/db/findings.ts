import type { DatabaseSync } from "node:sqlite";
import type { FindingRow, FindingSeverity } from "../types.js";

// Findings store: observations recorded by a pulse.

interface FindingDbRow {
  id: number;
  pulse_id: number;
  title: string;
  detail: string;
  severity: FindingSeverity;
  playbook: string | null;
  ticket_key: string | null;
}

function mapFinding(r: FindingDbRow): FindingRow {
  return {
    id: r.id,
    pulseId: r.pulse_id,
    title: r.title,
    detail: r.detail,
    severity: r.severity,
    playbook: r.playbook,
    ticketKey: r.ticket_key,
  };
}

export interface InsertFindingInput {
  title: string;
  detail?: string;
  severity: FindingSeverity;
  playbook?: string;
  ticketKey?: string;
}

export function insertFinding(
  db: DatabaseSync,
  pulseId: number,
  f: InsertFindingInput,
): FindingRow {
  const res = db
    .prepare(
      "INSERT INTO findings (pulse_id, title, detail, severity, playbook, ticket_key) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(pulseId, f.title, f.detail ?? "", f.severity, f.playbook ?? null, f.ticketKey ?? null);
  const row = db
    .prepare("SELECT * FROM findings WHERE id = ?")
    .get(Number(res.lastInsertRowid)) as FindingDbRow | undefined;
  if (!row) throw new Error("insertFinding: inserted finding row not found");
  return mapFinding(row);
}

/** Newest first; optionally filtered to one pulse. */
export function listFindings(
  db: DatabaseSync,
  opts: { pulseId?: number; limit?: number } = {},
): FindingRow[] {
  const where = opts.pulseId !== undefined ? "WHERE pulse_id = ?" : "";
  const params: number[] = opts.pulseId !== undefined ? [opts.pulseId] : [];
  const rows = db
    .prepare(`SELECT * FROM findings ${where} ORDER BY id DESC LIMIT ?`)
    .all(...params, opts.limit ?? 100) as unknown as FindingDbRow[];
  return rows.map(mapFinding);
}

// Canonical enums and DB row shapes shared by core (daemon) and dashboard.
// Stores map snake_case columns to these camelCase fields.

export type TicketStatus = "open" | "in_progress" | "blocked" | "done" | "wont_do";
export type TicketPriority = "low" | "medium" | "high" | "critical";
export type PulseStatus = "running" | "success" | "error" | "timeout" | "parse_error";
export type PulseTrigger = "schedule" | "manual" | "startup";
export type ActionRisk = "safe" | "risky";
export type ActionStatus =
  | "pending_approval"
  | "approved"
  | "rejected"
  | "executing"
  | "executed"
  | "failed"
  | "skipped";
export type FindingSeverity = "info" | "warning" | "critical";
export type TicketEventKind = "created" | "updated" | "status_changed" | "commented" | "closed";

export const TICKET_STATUSES: readonly TicketStatus[] = [
  "open",
  "in_progress",
  "blocked",
  "done",
  "wont_do",
];
export const TICKET_PRIORITIES: readonly TicketPriority[] = ["low", "medium", "high", "critical"];
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = ["open", "in_progress", "blocked"];

export interface PulseRow {
  id: number;
  trigger: PulseTrigger;
  status: PulseStatus;
  startedAt: string; // ISO 8601 UTC
  finishedAt: string | null;
  summary: string | null;
  prompt: string | null;
  rawResponse: string | null;
  error: string | null;
  numTurns: number | null;
  durationMs: number | null;
  costUsd: number | null;
}

export interface TicketRow {
  id: number;
  key: string; // "PL-<id>"
  title: string;
  body: string;
  status: TicketStatus;
  priority: TicketPriority;
  labels: string[]; // stored as JSON text
  createdByPulseId: number | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface TicketEventRow {
  id: number;
  ticketId: number;
  pulseId: number | null;
  kind: TicketEventKind;
  detail: string;
  createdAt: string;
}

export interface FindingRow {
  id: number;
  pulseId: number;
  title: string;
  detail: string;
  severity: FindingSeverity;
  playbook: string | null;
  ticketKey: string | null;
}

export interface ActionRow {
  id: number;
  pulseId: number;
  type: string;
  params: Record<string, unknown>; // stored as JSON text
  risk: ActionRisk;
  reason: string;
  status: ActionStatus;
  result: string | null;
  error: string | null;
  createdAt: string;
  decidedAt: string | null;
  executedAt: string | null;
}

/** Meta keys used in the `meta` key/value table. */
export const META_KEYS = {
  schemaVersion: "schema_version",
  daemonHeartbeatAt: "daemon_heartbeat_at",
  daemonStartedAt: "daemon_started_at",
  daemonPid: "daemon_pid",
  lastScheduledAt: "last_scheduled_at",
} as const;

/** Daemon is considered offline if its heartbeat is older than this. */
export const DAEMON_STALE_MS = 90_000;

export function nowIso(): string {
  return new Date().toISOString();
}

// Pure derivations shared by the layout badge and the overview page.

import { DAEMON_STALE_MS, OPEN_TICKET_STATUSES, type TicketStatus } from "@pulse/shared";

export type DaemonState = "online" | "offline" | "never";

export interface DaemonStatus {
  state: DaemonState;
  heartbeatAt: string | null;
  /** Milliseconds since the last heartbeat (null when there never was one). */
  ageMs: number | null;
}

/**
 * The daemon writes meta.daemon_heartbeat_at on every poll tick (~10s). Older
 * than DAEMON_STALE_MS => we consider it offline; absent => never started.
 */
export function computeDaemonStatus(
  heartbeatAt: string | null | undefined,
  nowMs: number = Date.now(),
): DaemonStatus {
  if (!heartbeatAt) return { state: "never", heartbeatAt: null, ageMs: null };
  const t = Date.parse(heartbeatAt);
  if (Number.isNaN(t)) return { state: "offline", heartbeatAt, ageMs: null };
  const ageMs = nowMs - t;
  return { state: ageMs <= DAEMON_STALE_MS ? "online" : "offline", heartbeatAt, ageMs };
}

export interface TicketFilter {
  key: string;
  label: string;
  /** undefined = no status filter (all tickets). */
  statuses?: TicketStatus[];
}

export const TICKET_FILTERS: readonly TicketFilter[] = [
  { key: "active", label: "Active", statuses: [...OPEN_TICKET_STATUSES] },
  { key: "open", label: "Open", statuses: ["open"] },
  { key: "in_progress", label: "In progress", statuses: ["in_progress"] },
  { key: "blocked", label: "Blocked", statuses: ["blocked"] },
  { key: "closed", label: "Closed", statuses: ["done", "wont_do"] },
  { key: "all", label: "All" },
];

export const DEFAULT_TICKET_FILTER = TICKET_FILTERS[0];

/** Resolve a ?status= search param to a known filter (defaults to Active). */
export function resolveTicketFilter(raw: string | string[] | undefined): TicketFilter {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return DEFAULT_TICKET_FILTER;
  return TICKET_FILTERS.find((f) => f.key === value) ?? DEFAULT_TICKET_FILTER;
}

/** Positive integer page number from a search param (1-based). */
export function resolvePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 1;
  return Math.min(n, 10_000);
}

export function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

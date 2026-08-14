// Pure formatting helpers. Everything here is deterministic given its inputs
// (callers pass `nowMs` where "now" matters) so it is unit-testable and so that
// every timestamp is rendered on the SERVER — no client-side Date() means no
// hydration mismatches.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "5 min ago" / "in 2 hours" / "just now". Never throws. */
export function formatRelative(iso: string | null | undefined, nowMs: number = Date.now()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";

  const diff = nowMs - t;
  const abs = Math.abs(diff);
  const future = diff < 0;
  if (abs < MINUTE) return future ? "in a moment" : "just now";

  let value: number;
  let unit: string;
  if (abs < HOUR) {
    value = Math.floor(abs / MINUTE);
    unit = "min";
  } else if (abs < DAY) {
    value = Math.floor(abs / HOUR);
    unit = value === 1 ? "hour" : "hours";
  } else if (abs < 30 * DAY) {
    value = Math.floor(abs / DAY);
    unit = value === 1 ? "day" : "days";
  } else if (abs < 365 * DAY) {
    value = Math.floor(abs / (30 * DAY));
    unit = value === 1 ? "month" : "months";
  } else {
    value = Math.floor(abs / (365 * DAY));
    unit = value === 1 ? "year" : "years";
  }
  return future ? `in ${value} ${unit}` : `${value} ${unit} ago`;
}

/** Absolute UTC stamp used as the `title` of every relative time. */
export function formatAbsolute(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return `${new Date(t).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** Human duration from milliseconds. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < SECOND) return `${Math.round(ms)} ms`;
  if (ms < MINUTE) return `${(ms / SECOND).toFixed(1)} s`;
  if (ms < HOUR) {
    const m = Math.floor(ms / MINUTE);
    const s = Math.floor((ms % MINUTE) / SECOND);
    return `${m}m ${String(s).padStart(2, "0")}s`;
  }
  const h = Math.floor(ms / HOUR);
  const m = Math.floor((ms % HOUR) / MINUTE);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

/** USD cost of a pulse, or "—". */
export function formatCost(cost: number | null | undefined): string {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return "—";
  if (cost === 0) return "$0";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

/** Collapse whitespace and clip to `max` characters with an ellipsis. */
export function excerpt(text: string | null | undefined, max = 140): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** "in_progress" -> "In progress" (fallback label for unknown enum values). */
export function humanize(value: string): string {
  const spaced = value.replace(/[_-]+/g, " ").trim();
  if (spaced.length === 0) return value;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Stable, readable JSON for action params / raw payloads. */
export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Parse a comma/newline separated label input into a clean array. */
export function parseLabelsInput(raw: string | null | undefined, max = 10): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(/[,\n]/)) {
    const label = piece.trim().slice(0, 50);
    if (label.length === 0 || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
    if (out.length >= max) break;
  }
  return out;
}

/** Number formatting for count pills (keeps the sidebar narrow). */
export function compactCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
  return `${Math.round(n / 1000)}k`;
}

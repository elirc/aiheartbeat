import { describe, expect, it } from "vitest";
import {
  compactCount,
  excerpt,
  formatAbsolute,
  formatCost,
  formatDuration,
  formatRelative,
  humanize,
  parseLabelsInput,
  prettyJson,
} from "./format";

const NOW = Date.parse("2026-08-14T12:00:00.000Z");

function ago(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

describe("formatRelative", () => {
  it("handles missing and unparseable values", () => {
    expect(formatRelative(undefined, NOW)).toBe("never");
    expect(formatRelative(null, NOW)).toBe("never");
    expect(formatRelative("not a date", NOW)).toBe("unknown");
  });

  it("collapses anything under a minute to 'just now'", () => {
    expect(formatRelative(ago(0), NOW)).toBe("just now");
    expect(formatRelative(ago(59_999), NOW)).toBe("just now");
  });

  it("never renders a zero-valued unit at a boundary", () => {
    expect(formatRelative(ago(60_000), NOW)).toBe("1 min ago");
    expect(formatRelative(ago(3_600_000), NOW)).toBe("1 hour ago");
    expect(formatRelative(ago(86_400_000), NOW)).toBe("1 day ago");
  });

  it("scales through minutes, hours, days, months and years", () => {
    expect(formatRelative(ago(5 * 60_000), NOW)).toBe("5 min ago");
    expect(formatRelative(ago(3 * 3_600_000), NOW)).toBe("3 hours ago");
    expect(formatRelative(ago(2 * 86_400_000), NOW)).toBe("2 days ago");
    expect(formatRelative(ago(45 * 86_400_000), NOW)).toBe("1 month ago");
    expect(formatRelative(ago(400 * 86_400_000), NOW)).toBe("1 year ago");
  });

  it("describes future timestamps (clock skew between daemon and dashboard)", () => {
    expect(formatRelative(new Date(NOW + 30_000).toISOString(), NOW)).toBe("in a moment");
    expect(formatRelative(new Date(NOW + 10 * 60_000).toISOString(), NOW)).toBe("in 10 min");
  });
});

describe("formatAbsolute", () => {
  it("renders a stable UTC stamp regardless of host timezone", () => {
    expect(formatAbsolute("2026-08-14T12:00:00.000Z")).toBe("2026-08-14 12:00:00 UTC");
    expect(formatAbsolute("2026-08-14T12:00:00+02:00")).toBe("2026-08-14 10:00:00 UTC");
  });

  it("passes through junk instead of throwing", () => {
    expect(formatAbsolute("nope")).toBe("nope");
    expect(formatAbsolute(null)).toBe("—");
  });
});

describe("formatDuration", () => {
  it("picks a sensible unit", () => {
    expect(formatDuration(0)).toBe("0 ms");
    expect(formatDuration(820)).toBe("820 ms");
    expect(formatDuration(12_400)).toBe("12.4 s");
    expect(formatDuration(185_000)).toBe("3m 05s");
    expect(formatDuration(3_720_000)).toBe("1h 02m");
  });

  it("rejects null, negative and non-finite input", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(-5)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
  });
});

describe("formatCost", () => {
  it("keeps sub-cent precision", () => {
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(0.0042)).toBe("$0.0042");
    expect(formatCost(1.239)).toBe("$1.24");
    expect(formatCost(null)).toBe("—");
  });
});

describe("excerpt", () => {
  it("collapses whitespace and clips with an ellipsis", () => {
    expect(excerpt("  a\n\n  b  ")).toBe("a b");
    expect(excerpt("abcdefghij", 5)).toBe("abcd…");
    expect(excerpt("abcde", 5)).toBe("abcde");
    expect(excerpt(null)).toBe("");
  });
});

describe("humanize", () => {
  it("turns enum values into sentence case", () => {
    expect(humanize("in_progress")).toBe("In progress");
    expect(humanize("parse_error")).toBe("Parse error");
    expect(humanize("")).toBe("");
  });
});

describe("parseLabelsInput", () => {
  it("splits, trims, dedupes and caps", () => {
    expect(parseLabelsInput("ci, flaky ,, ci\nbug")).toEqual(["ci", "flaky", "bug"]);
    expect(parseLabelsInput(null)).toEqual([]);
    expect(parseLabelsInput("a,b,c,d", 2)).toEqual(["a", "b"]);
  });

  it("clips overlong labels to the schema maximum", () => {
    const [label] = parseLabelsInput("x".repeat(80));
    expect(label).toHaveLength(50);
  });
});

describe("prettyJson", () => {
  it("survives circular structures", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(typeof prettyJson(circular)).toBe("string");
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});

describe("compactCount", () => {
  it("shortens large counts", () => {
    expect(compactCount(7)).toBe("7");
    expect(compactCount(1500)).toBe("1.5k");
    expect(compactCount(23_000)).toBe("23k");
    expect(compactCount(-1)).toBe("0");
  });
});

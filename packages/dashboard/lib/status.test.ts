import { describe, expect, it } from "vitest";
import { DAEMON_STALE_MS } from "@pulse/shared";
import {
  DEFAULT_TICKET_FILTER,
  TICKET_FILTERS,
  computeDaemonStatus,
  firstParam,
  resolvePage,
  resolveTicketFilter,
} from "./status";

const NOW = Date.parse("2026-08-14T12:00:00.000Z");

describe("computeDaemonStatus", () => {
  it("reports 'never' when no heartbeat was ever written", () => {
    expect(computeDaemonStatus(undefined, NOW)).toEqual({
      state: "never",
      heartbeatAt: null,
      ageMs: null,
    });
    expect(computeDaemonStatus("", NOW).state).toBe("never");
  });

  it("is online exactly up to the staleness threshold", () => {
    const fresh = new Date(NOW - (DAEMON_STALE_MS - 1)).toISOString();
    const edge = new Date(NOW - DAEMON_STALE_MS).toISOString();
    const stale = new Date(NOW - (DAEMON_STALE_MS + 1)).toISOString();
    expect(computeDaemonStatus(fresh, NOW).state).toBe("online");
    expect(computeDaemonStatus(edge, NOW).state).toBe("online");
    expect(computeDaemonStatus(stale, NOW).state).toBe("offline");
  });

  it("treats a heartbeat from the future as online (clock skew)", () => {
    const future = new Date(NOW + 5_000).toISOString();
    expect(computeDaemonStatus(future, NOW).state).toBe("online");
  });

  it("treats an unparseable heartbeat as offline, not a crash", () => {
    expect(computeDaemonStatus("garbage", NOW)).toEqual({
      state: "offline",
      heartbeatAt: "garbage",
      ageMs: null,
    });
  });
});

describe("resolveTicketFilter", () => {
  it("defaults to the active group", () => {
    expect(resolveTicketFilter(undefined)).toBe(DEFAULT_TICKET_FILTER);
    expect(resolveTicketFilter("nonsense")).toBe(DEFAULT_TICKET_FILTER);
    expect(DEFAULT_TICKET_FILTER.statuses).toEqual(["open", "in_progress", "blocked"]);
  });

  it("resolves every declared filter key, taking the first repeated param", () => {
    for (const filter of TICKET_FILTERS) {
      expect(resolveTicketFilter(filter.key).key).toBe(filter.key);
    }
    expect(resolveTicketFilter(["closed", "open"]).key).toBe("closed");
  });

  it("uses no status filter for 'all'", () => {
    expect(resolveTicketFilter("all").statuses).toBeUndefined();
  });
});

describe("resolvePage", () => {
  it("clamps junk to page 1 and caps absurd values", () => {
    expect(resolvePage(undefined)).toBe(1);
    expect(resolvePage("0")).toBe(1);
    expect(resolvePage("-3")).toBe(1);
    expect(resolvePage("2.5")).toBe(1);
    expect(resolvePage("abc")).toBe(1);
    expect(resolvePage("4")).toBe(4);
    expect(resolvePage("99999999")).toBe(10_000);
  });
});

describe("firstParam", () => {
  it("normalises repeated query params", () => {
    expect(firstParam("a")).toBe("a");
    expect(firstParam(["a", "b"])).toBe("a");
    expect(firstParam(undefined)).toBeUndefined();
  });
});

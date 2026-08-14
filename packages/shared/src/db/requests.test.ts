import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { consumePulseRequest, hasPendingPulseRequest, requestPulse } from "./requests.js";
import { isoClock, makeTempDb, T0, T1, T2, T3, type TempDbHandle } from "./test-helpers.js";

interface RawRequest {
  id: number;
  requested_at: string;
  consumed_at: string | null;
}

describe("pulse request store", () => {
  let h: TempDbHandle;

  beforeEach(() => {
    h = makeTempDb();
  });

  afterEach(() => {
    h.cleanup();
  });

  function rows(): RawRequest[] {
    return h.db
      .prepare("SELECT * FROM pulse_requests ORDER BY id ASC")
      .all() as unknown as RawRequest[];
  }

  it("records requested_at from the injected clock", () => {
    requestPulse(h.db, isoClock(T0));
    expect(rows()).toEqual([{ id: 1, requested_at: T0, consumed_at: null }]);
  });

  it("uses real time by default (ISO 8601 UTC)", () => {
    requestPulse(h.db);
    expect(rows()[0]?.requested_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("hasPendingPulseRequest reflects unconsumed rows only", () => {
    expect(hasPendingPulseRequest(h.db)).toBe(false);
    requestPulse(h.db, isoClock(T0));
    expect(hasPendingPulseRequest(h.db)).toBe(true);
    expect(consumePulseRequest(h.db, isoClock(T1))).toBe(true);
    expect(hasPendingPulseRequest(h.db)).toBe(false);
  });

  it("consumes the oldest unconsumed request first (FIFO) and stamps consumed_at", () => {
    requestPulse(h.db, isoClock(T0));
    requestPulse(h.db, isoClock(T1));
    requestPulse(h.db, isoClock(T2));

    expect(consumePulseRequest(h.db, isoClock(T3))).toBe(true);
    expect(rows().map((r) => r.consumed_at)).toEqual([T3, null, null]);
    expect(hasPendingPulseRequest(h.db)).toBe(true);

    expect(consumePulseRequest(h.db, isoClock(T3))).toBe(true);
    expect(rows().map((r) => r.consumed_at)).toEqual([T3, T3, null]);

    expect(consumePulseRequest(h.db, isoClock(T3))).toBe(true);
    expect(rows().every((r) => r.consumed_at !== null)).toBe(true);
    expect(hasPendingPulseRequest(h.db)).toBe(false);
  });

  it("returns false when there is nothing to consume and touches no rows", () => {
    expect(consumePulseRequest(h.db, isoClock(T0))).toBe(false);
    requestPulse(h.db, isoClock(T0));
    expect(consumePulseRequest(h.db, isoClock(T1))).toBe(true);
    // Second consume finds nothing pending and must not re-stamp the consumed row.
    expect(consumePulseRequest(h.db, isoClock(T2))).toBe(false);
    expect(rows()).toEqual([{ id: 1, requested_at: T0, consumed_at: T1 }]);
  });

  it("still queues new requests after older ones were consumed", () => {
    requestPulse(h.db, isoClock(T0));
    expect(consumePulseRequest(h.db, isoClock(T1))).toBe(true);
    requestPulse(h.db, isoClock(T2));
    expect(hasPendingPulseRequest(h.db)).toBe(true);
    expect(consumePulseRequest(h.db, isoClock(T3))).toBe(true);
    expect(rows().map((r) => r.consumed_at)).toEqual([T1, T3]);
  });

  it("survives close and reopen, and the second connection sees the pending request", () => {
    requestPulse(h.db, isoClock(T0));
    const db2 = h.reopen();
    expect(hasPendingPulseRequest(db2)).toBe(true);
    expect(consumePulseRequest(db2, isoClock(T1))).toBe(true);
    expect(consumePulseRequest(db2, isoClock(T2))).toBe(false);
  });
});

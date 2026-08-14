import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPulse,
  failStaleRunningPulses,
  finishPulse,
  getLastFinishedPulse,
  getPulse,
  getRunningPulse,
  listPulses,
  setPulsePrompt,
} from "./pulses.js";
import { isoClock, makeTempDb, T0, T1, T2, type TempDbHandle } from "./test-helpers.js";

describe("pulse store", () => {
  let h: TempDbHandle;

  beforeEach(() => {
    h = makeTempDb();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("createPulse inserts a running pulse with the injected clock", () => {
    const pulse = createPulse(h.db, "schedule", isoClock(T0));
    expect(pulse).toEqual({
      id: 1,
      trigger: "schedule",
      status: "running",
      startedAt: T0,
      finishedAt: null,
      summary: null,
      prompt: null,
      rawResponse: null,
      error: null,
      numTurns: null,
      durationMs: null,
      costUsd: null,
    });
  });

  it("createPulse uses real time by default (ISO 8601 UTC)", () => {
    const pulse = createPulse(h.db, "manual");
    expect(pulse.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("getPulse returns undefined for a missing id", () => {
    expect(getPulse(h.db, 42)).toBeUndefined();
  });

  it("setPulsePrompt stores the prompt", () => {
    const pulse = createPulse(h.db, "manual", isoClock(T0));
    setPulsePrompt(h.db, pulse.id, "the prompt");
    expect(getPulse(h.db, pulse.id)?.prompt).toBe("the prompt");
  });

  it("finishPulse writes all provided fields plus finished_at", () => {
    const pulse = createPulse(h.db, "manual", isoClock(T0));
    finishPulse(
      h.db,
      pulse.id,
      {
        status: "success",
        summary: "all good",
        prompt: "p",
        rawResponse: "raw",
        error: null,
        numTurns: 7,
        durationMs: 1234,
        costUsd: 0.05,
      },
      isoClock(T1),
    );
    const row = getPulse(h.db, pulse.id);
    expect(row).toMatchObject({
      status: "success",
      finishedAt: T1,
      summary: "all good",
      prompt: "p",
      rawResponse: "raw",
      error: null,
      numTurns: 7,
      durationMs: 1234,
      costUsd: 0.05,
    });
  });

  it("finishPulse with a partial patch leaves other fields untouched", () => {
    const pulse = createPulse(h.db, "manual", isoClock(T0));
    setPulsePrompt(h.db, pulse.id, "kept prompt");
    finishPulse(h.db, pulse.id, { status: "error", error: "boom" }, isoClock(T1));
    const row = getPulse(h.db, pulse.id);
    expect(row?.status).toBe("error");
    expect(row?.error).toBe("boom");
    expect(row?.prompt).toBe("kept prompt");
    expect(row?.summary).toBeNull();
    expect(row?.numTurns).toBeNull();
  });

  it("listPulses returns newest first with limit and offset", () => {
    createPulse(h.db, "schedule", isoClock(T0));
    createPulse(h.db, "manual", isoClock(T1));
    createPulse(h.db, "startup", isoClock(T2));
    const all = listPulses(h.db);
    expect(all.map((p) => p.id)).toEqual([3, 2, 1]);
    expect(listPulses(h.db, { limit: 2 }).map((p) => p.id)).toEqual([3, 2]);
    expect(listPulses(h.db, { limit: 2, offset: 2 }).map((p) => p.id)).toEqual([1]);
  });

  it("getRunningPulse returns the running pulse, undefined after it finishes", () => {
    const pulse = createPulse(h.db, "schedule", isoClock(T0));
    expect(getRunningPulse(h.db)?.id).toBe(pulse.id);
    finishPulse(h.db, pulse.id, { status: "success" }, isoClock(T1));
    expect(getRunningPulse(h.db)).toBeUndefined();
  });

  it("getLastFinishedPulse skips running pulses and covers every finished status", () => {
    expect(getLastFinishedPulse(h.db)).toBeUndefined();
    const p1 = createPulse(h.db, "schedule", isoClock(T0));
    expect(getLastFinishedPulse(h.db)).toBeUndefined(); // only a running pulse
    finishPulse(h.db, p1.id, { status: "timeout" }, isoClock(T1));
    expect(getLastFinishedPulse(h.db)?.id).toBe(p1.id);

    const p2 = createPulse(h.db, "manual", isoClock(T1));
    expect(getLastFinishedPulse(h.db)?.id).toBe(p1.id); // p2 still running
    finishPulse(h.db, p2.id, { status: "parse_error" }, isoClock(T2));
    expect(getLastFinishedPulse(h.db)?.id).toBe(p2.id);
  });

  it("failStaleRunningPulses fails only running pulses started before the cutoff", () => {
    const stale = createPulse(h.db, "schedule", isoClock(T0));
    const fresh = createPulse(h.db, "manual", isoClock(T2));
    const finished = createPulse(h.db, "startup", isoClock(T0));
    finishPulse(h.db, finished.id, { status: "success" }, isoClock(T1));

    const count = failStaleRunningPulses(h.db, T1, isoClock(T2));
    expect(count).toBe(1);

    const staleRow = getPulse(h.db, stale.id);
    expect(staleRow?.status).toBe("error");
    expect(staleRow?.finishedAt).toBe(T2);
    expect(staleRow?.error).toMatch(/stale/i);

    expect(getPulse(h.db, fresh.id)?.status).toBe("running");
    expect(getPulse(h.db, finished.id)?.status).toBe("success");

    // Nothing left to fail.
    expect(failStaleRunningPulses(h.db, T1, isoClock(T2))).toBe(0);
  });

  it("pulses persist across close and reopen (WAL)", () => {
    const pulse = createPulse(h.db, "startup", isoClock(T0));
    finishPulse(h.db, pulse.id, { status: "success", summary: "s" }, isoClock(T1));
    const db2 = h.reopen();
    const row = getPulse(db2, pulse.id);
    expect(row?.status).toBe("success");
    expect(row?.summary).toBe("s");
    expect(row?.startedAt).toBe(T0);
  });
});

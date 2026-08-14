import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, openDb } from "./connection.js";
import {
  claimPulseStart,
  createPulse,
  failStaleRunningPulses,
  finishPulse,
  getLastFinishedPulse,
  getPulse,
  getRunningPulse,
  listPulses,
  setPulsePrompt,
} from "./pulses.js";
import {
  DB_MODULE_URL,
  isoClock,
  makeTempDb,
  runConcurrentChildren,
  T0,
  T1,
  T2,
  T3,
  type TempDbHandle,
} from "./test-helpers.js";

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

  describe("claimPulseStart", () => {
    it("creates a pulse when nothing is running", () => {
      const claim = claimPulseStart(h.db, "schedule", { staleBefore: T0 }, isoClock(T1));
      expect(claim.created).toBe(true);
      if (!claim.created) throw new Error("unreachable");
      expect(claim.pulse).toMatchObject({
        id: 1,
        trigger: "schedule",
        status: "running",
        startedAt: T1,
      });
      expect(getRunningPulse(h.db)?.id).toBe(claim.pulse.id);
    });

    it("refuses to create a second pulse while a fresh one is running", () => {
      const first = claimPulseStart(h.db, "schedule", { staleBefore: T0 }, isoClock(T1));
      expect(first.created).toBe(true);

      const second = claimPulseStart(h.db, "manual", { staleBefore: T0 }, isoClock(T2));
      expect(second.created).toBe(false);
      if (second.created) throw new Error("unreachable");
      expect(second.running.id).toBe(1);
      expect(listPulses(h.db)).toHaveLength(1);
    });

    it("expires a stale running row inside the claim, then starts a new pulse", () => {
      // The self-healing case: a pulse orphaned by a hard kill. Before this
      // ran inside the claim, the row blocked every later pulse until the
      // daemon happened to restart.
      const zombie = createPulse(h.db, "manual", isoClock(T0));

      const claim = claimPulseStart(h.db, "schedule", { staleBefore: T1 }, isoClock(T2));
      expect(claim.created).toBe(true);
      if (!claim.created) throw new Error("unreachable");

      const recovered = getPulse(h.db, zombie.id);
      expect(recovered?.status).toBe("error");
      expect(recovered?.error).toMatch(/stale/i);
      expect(claim.pulse.id).not.toBe(zombie.id);
      expect(getRunningPulse(h.db)?.id).toBe(claim.pulse.id);
    });

    it("interleaved check-then-act on two connections yields exactly one winner", () => {
      // Reproduces the F2 interleaving: connection A reads "nothing running",
      // B claims and wins, then A claims. The old code inserted anyway because
      // its check happened outside the insert; the claim re-checks under the
      // write lock, so A must lose.
      const other = openDb(h.dbPath);
      try {
        expect(getRunningPulse(other)).toBeUndefined(); // A's stale read

        const b = claimPulseStart(h.db, "schedule", { staleBefore: T0 }, isoClock(T1));
        expect(b.created).toBe(true);

        const a = claimPulseStart(other, "manual", { staleBefore: T0 }, isoClock(T2));
        expect(a.created).toBe(false);
        if (a.created) throw new Error("unreachable");
        expect(a.running.trigger).toBe("schedule");
        expect(listPulses(h.db)).toHaveLength(1);
      } finally {
        closeDb(other);
      }
    });

    it("three real processes claiming at once produce exactly one pulse", async () => {
      // The guard is cross-process (a daemon cron tick and a `pulse once`, or
      // two daemons), so this races real processes: the OS picks the
      // interleaving, and the SQLite write lock has to do the rest.
      const results = await runConcurrentChildren(
        [
          `import { openDb, closeDb, claimPulseStart } from ${JSON.stringify(DB_MODULE_URL)};`,
          `const db = openDb(dbPath);`,
          `const claim = claimPulseStart(db, "manual", { staleBefore: "1970-01-01T00:00:00.000Z" });`,
          `process.stdout.write(JSON.stringify({ index, created: claim.created }));`,
          `closeDb(db);`,
        ].join("\n"),
        3,
        h.dbPath,
      );

      const created: boolean[] = [];
      for (const result of results) {
        expect(
          { code: result.code, stderr: result.stderr },
          `child failed: ${result.stderr}`,
        ).toMatchObject({ code: 0 });
        created.push((JSON.parse(result.stdout) as { created: boolean }).created);
      }
      expect(created.filter(Boolean)).toHaveLength(1);

      const db2 = h.reopen();
      expect(listPulses(db2)).toHaveLength(1);
      expect(getRunningPulse(db2)).toBeDefined();
    }, 60_000);

    it("rolls nothing back into 'running' when the stale sweep finds nothing", () => {
      const finished = createPulse(h.db, "startup", isoClock(T0));
      finishPulse(h.db, finished.id, { status: "success" }, isoClock(T1));

      const claim = claimPulseStart(h.db, "manual", { staleBefore: T3 }, isoClock(T3));
      expect(claim.created).toBe(true);
      expect(getPulse(h.db, finished.id)?.status).toBe("success");
      expect(listPulses(h.db)).toHaveLength(2);
    });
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

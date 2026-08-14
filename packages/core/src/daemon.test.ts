import { afterEach, describe, expect, it } from "vitest";
import { META_KEYS, type ActionRow } from "@pulse/shared";
import {
  createPulse,
  decideAction,
  finishPulse,
  getAction,
  getMeta,
  getPulse,
  insertAction,
  listActions,
  listPulses,
  requestPulse,
} from "@pulse/shared/db";
import type { InvokeResult } from "./claude/invoke.js";
import { STALE_PULSE_GRACE_MS, startDaemon, type DaemonHandle } from "./daemon.js";
import type { CronHandle, startCron } from "./scheduler.js";
import {
  cleanupWorkspaces,
  fakeInvoke,
  makeWorkspace,
  recordingGh,
  reportResult,
  waitFor,
  type Workspace,
} from "./pulse/test-helpers.js";

// Daemon tests: a fast poll interval, an injected cron (so nothing waits on a
// real minute boundary), and a fake invoker — no subprocesses at all.

const running: DaemonHandle[] = [];

afterEach(async () => {
  while (running.length > 0) {
    await running.pop()?.stop();
  }
  cleanupWorkspaces();
});

function track(handle: DaemonHandle): DaemonHandle {
  running.push(handle);
  return handle;
}

interface FakeCron {
  startCronFn: typeof startCron;
  tick: () => void;
  expressions: string[];
  stopped: () => boolean;
}

function fakeCron(): FakeCron {
  let onTick: (() => void) | undefined;
  let stopped = false;
  const expressions: string[] = [];
  const startCronFn = (expr: string, tick: () => void): CronHandle => {
    expressions.push(expr);
    onTick = tick;
    return {
      stop: () => {
        stopped = true;
      },
    };
  };
  return {
    startCronFn,
    tick: () => onTick?.(),
    expressions,
    stopped: () => stopped,
  };
}

function okReport(summary = "daemon test pulse") {
  return reportResult({ summary });
}

function pendingRiskyAction(ws: Workspace, pulseId: number): ActionRow {
  return insertAction(ws.db, {
    pulseId,
    type: "gh.issue.close",
    params: { number: 3, reason: "completed" },
    risk: "risky",
    reason: "needs a human",
    status: "pending_approval",
  });
}

// ---------------------------------------------------------------------------

describe("startDaemon — startup", () => {
  it("recovers stale running pulses and executing actions, and records its identity", () => {
    const ws = makeWorkspace();
    const staleStart = new Date(
      Date.now() - (ws.config.claude.timeoutMs + STALE_PULSE_GRACE_MS + 60_000),
    ).toISOString();
    const stale = createPulse(ws.db, "schedule", () => staleStart);
    const staleAction = insertAction(ws.db, {
      pulseId: stale.id,
      type: "gh.issue.comment",
      params: { number: 1, body: "x" },
      risk: "safe",
      reason: "",
      status: "executing",
    });

    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );

    expect(getPulse(ws.db, stale.id)?.status).toBe("error");
    expect(getPulse(ws.db, stale.id)?.error).toContain("Stale running pulse");
    expect(getAction(ws.db, staleAction.id)?.status).toBe("failed");
    expect(getMeta(ws.db, META_KEYS.daemonPid)).toBe(String(process.pid));
    expect(getMeta(ws.db, META_KEYS.daemonStartedAt)).toBeDefined();
    expect(getMeta(ws.db, META_KEYS.daemonHeartbeatAt)).toBeDefined();
  });

  it("leaves a freshly started running pulse alone", () => {
    const ws = makeWorkspace();
    const fresh = createPulse(ws.db, "manual");
    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );
    expect(getPulse(ws.db, fresh.id)?.status).toBe("running");
  });

  it("does not run a startup pulse when runOnStart and catchUp are both off", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke(okReport());
    track(
      startDaemon(ws.db, ws.config, {
        invoke: invoke.invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(invoke.prompts).toEqual([]);
    expect(listPulses(ws.db)).toEqual([]);
  });

  it("runs a startup pulse when runOnStart is true", async () => {
    const ws = makeWorkspace({ config: { schedule: { runOnStart: true } } });
    const invoke = fakeInvoke(okReport("startup summary"));
    track(
      startDaemon(ws.db, ws.config, {
        invoke: invoke.invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );

    await waitFor(() => listPulses(ws.db).length === 1, "the startup pulse");
    await waitFor(() => listPulses(ws.db)[0]?.status === "success", "the startup pulse to finish");
    const pulse = listPulses(ws.db)[0];
    expect(pulse?.trigger).toBe("startup");
    expect(pulse?.summary).toBe("startup summary");
  });

  it("runs a catch-up pulse when the last pulse is older than catchUpAfterMs", async () => {
    const ws = makeWorkspace({
      config: { schedule: { runOnStart: false, catchUp: true, catchUpAfterMs: 60_000 } },
    });
    const old = createPulse(ws.db, "schedule", () => "2020-01-01T00:00:00.000Z");
    finishPulse(ws.db, old.id, { status: "success", summary: "ages ago" }, () => "2020-01-01T00:05:00.000Z");

    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );

    await waitFor(() => listPulses(ws.db).length === 2, "the catch-up pulse");
    expect(listPulses(ws.db)[0]?.trigger).toBe("startup");
  });

  it("skips catch-up when the last pulse is recent", async () => {
    const ws = makeWorkspace({
      config: { schedule: { runOnStart: false, catchUp: true, catchUpAfterMs: 60 * 60 * 1000 } },
    });
    const recent = createPulse(ws.db, "schedule");
    finishPulse(ws.db, recent.id, { status: "success", summary: "just now" });

    const invoke = fakeInvoke(okReport());
    track(
      startDaemon(ws.db, ws.config, {
        invoke: invoke.invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(invoke.prompts).toEqual([]);
  });

  it("passes the configured cron expression through and fails fast on a bad one", () => {
    const ws = makeWorkspace({ config: { schedule: { cron: "*/5 * * * *" } } });
    const cron = fakeCron();
    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: cron.startCronFn,
      }),
    );
    expect(cron.expressions).toEqual(["*/5 * * * *"]);

    const broken = makeWorkspace({ config: { schedule: { cron: "nope" } } });
    expect(() =>
      startDaemon(broken.db, broken.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
      }),
    ).toThrow(/Invalid cron expression/);
  });
});

// ---------------------------------------------------------------------------

describe("startDaemon — loops", () => {
  it("writes a heartbeat on every poll", async () => {
    const ws = makeWorkspace();
    let tick = 0;
    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
        now: () => new Date(Date.parse("2026-08-13T00:00:00.000Z") + tick++ * 1000).toISOString(),
      }),
    );
    const first = getMeta(ws.db, META_KEYS.daemonHeartbeatAt);
    expect(first).toBeDefined();
    await waitFor(
      () => getMeta(ws.db, META_KEYS.daemonHeartbeatAt) !== first,
      "the heartbeat to advance",
    );
  });

  it("consumes a pulse request and runs a manual pulse", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke(okReport("from a request"));
    track(
      startDaemon(ws.db, ws.config, {
        invoke: invoke.invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );

    requestPulse(ws.db);
    await waitFor(() => listPulses(ws.db).length === 1, "the requested pulse");
    await waitFor(() => listPulses(ws.db)[0]?.status === "success", "it to finish");

    const pulse = listPulses(ws.db)[0];
    expect(pulse?.trigger).toBe("manual");
    expect(pulse?.summary).toBe("from a request");
    expect(
      ws.db.prepare("SELECT COUNT(*) AS n FROM pulse_requests WHERE consumed_at IS NULL").get(),
    ).toEqual({ n: 0 });

    // No further pulses without another request.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listPulses(ws.db)).toHaveLength(1);
  });

  it("executes approved actions in the poll loop and leaves pending ones alone", async () => {
    const ws = makeWorkspace();
    const gh = recordingGh({ stdout: "https://github.com/octo/demo/issues/3\n" });
    const seed = createPulse(ws.db, "manual");
    finishPulse(ws.db, seed.id, { status: "success", summary: "seed" });
    const approved = pendingRiskyAction(ws, seed.id);
    const untouched = pendingRiskyAction(ws, seed.id);

    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport()).invoke,
        gh: gh.gh,
        pollMs: 20,
        log: () => {},
        startCronFn: fakeCron().startCronFn,
      }),
    );

    expect(decideAction(ws.db, approved.id, "approved")).toBe(true);
    await waitFor(() => getAction(ws.db, approved.id)?.status === "executed", "the approved action");

    expect(gh.calls).toEqual([
      ["issue", "close", "3", "-R", "octo/demo", "--reason", "completed"],
    ]);
    expect(getAction(ws.db, approved.id)?.result).toContain("issues/3");
    expect(getAction(ws.db, untouched.id)?.status).toBe("pending_approval");

    // It is not executed twice on subsequent polls.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gh.calls).toHaveLength(1);
  });

  it("runs a scheduled pulse on a cron tick", async () => {
    const ws = makeWorkspace();
    const cron = fakeCron();
    track(
      startDaemon(ws.db, ws.config, {
        invoke: fakeInvoke(okReport("scheduled")).invoke,
        gh: recordingGh().gh,
        pollMs: 20,
        log: () => {},
        startCronFn: cron.startCronFn,
      }),
    );

    cron.tick();
    await waitFor(() => listPulses(ws.db)[0]?.status === "success", "the scheduled pulse");
    expect(listPulses(ws.db)[0]?.trigger).toBe("schedule");
    expect(getMeta(ws.db, META_KEYS.lastScheduledAt)).toBeDefined();
  });

  it("never runs two pulses (or a pulse and an action) concurrently", async () => {
    const ws = makeWorkspace();
    let inFlight = 0;
    let maxInFlight = 0;
    const invoke = async (): Promise<InvokeResult> => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 80));
      inFlight -= 1;
      return okReport("slow pulse");
    };
    const cron = fakeCron();
    track(
      startDaemon(ws.db, ws.config, {
        invoke,
        gh: recordingGh().gh,
        pollMs: 10,
        log: () => {},
        startCronFn: cron.startCronFn,
      }),
    );

    cron.tick();
    cron.tick(); // second tick lands while the first pulse is still running
    requestPulse(ws.db);

    await waitFor(() => listPulses(ws.db).length >= 2, "both pulses to have started", 5_000);
    await waitFor(
      () => listPulses(ws.db).every((p) => p.status !== "running"),
      "all pulses to finish",
      5_000,
    );

    expect(maxInFlight).toBe(1);
    // The dropped cron tick must not have created an orphan row.
    const pulses = listPulses(ws.db);
    expect(pulses.map((p) => p.trigger).sort()).toEqual(["manual", "schedule"]);
  });
});

// ---------------------------------------------------------------------------

describe("startDaemon — stop", () => {
  it("stops the cron, the poll loop, and waits for the in-flight pulse", async () => {
    const ws = makeWorkspace();
    const cron = fakeCron();
    const daemon = startDaemon(ws.db, ws.config, {
      invoke: fakeInvoke(okReport("slow"), { delayMs: 120 }).invoke,
      gh: recordingGh().gh,
      pollMs: 10,
      log: () => {},
      startCronFn: cron.startCronFn,
    });

    cron.tick();
    await waitFor(() => listPulses(ws.db).length === 1, "the pulse to start");
    await daemon.stop();

    expect(cron.stopped()).toBe(true);
    // stop() waited: the pulse row is closed, not left 'running'.
    expect(listPulses(ws.db)[0]?.status).toBe("success");

    // Nothing happens after stop: a new request is never consumed.
    requestPulse(ws.db);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listPulses(ws.db)).toHaveLength(1);

    await daemon.stop(); // idempotent
  });

  it("ignores cron ticks that arrive after stop", async () => {
    const ws = makeWorkspace();
    const cron = fakeCron();
    const daemon = startDaemon(ws.db, ws.config, {
      invoke: fakeInvoke(okReport()).invoke,
      gh: recordingGh().gh,
      pollMs: 10,
      log: () => {},
      startCronFn: cron.startCronFn,
    });

    await daemon.stop();
    cron.tick();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(listPulses(ws.db)).toEqual([]);
  });

  it("does not leave approved actions half-executed when stopping mid-drain", async () => {
    const ws = makeWorkspace();
    const seed = createPulse(ws.db, "manual");
    finishPulse(ws.db, seed.id, { status: "success", summary: "seed" });
    const first = pendingRiskyAction(ws, seed.id);
    const second = pendingRiskyAction(ws, seed.id);
    decideAction(ws.db, first.id, "approved");
    decideAction(ws.db, second.id, "approved");

    const daemon = startDaemon(ws.db, ws.config, {
      invoke: fakeInvoke(okReport()).invoke,
      gh: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return { stdout: "ok", stderr: "", code: 0 };
      },
      pollMs: 10,
      log: () => {},
      startCronFn: fakeCron().startCronFn,
    });

    await waitFor(() => getAction(ws.db, first.id)?.status !== "approved", "the first action");
    await daemon.stop();

    // Whatever was claimed finished; nothing is stuck in 'executing'.
    for (const action of listActions(ws.db)) {
      expect(action.status).not.toBe("executing");
    }
  });
});

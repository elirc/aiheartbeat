import type { DatabaseSync } from "node:sqlite";
import {
  META_KEYS,
  nowIso,
  type ActionRow,
  type LoadedConfig,
  type PulseTrigger,
} from "@pulse/shared";
import {
  claimAction,
  consumePulseRequest,
  failStaleExecutingActions,
  failStaleRunningPulses,
  finalizeAction,
  getLastFinishedPulse,
  getRunningPulse,
  hasPendingPulseRequest,
  listActions,
  setMeta,
} from "@pulse/shared/db";
import { executeAction, type ActionContext } from "./actions/execute.js";
import { runPulse, type RunnerDeps } from "./pulse/runner.js";
import { computeCatchUpNeeded, startCron, type CronHandle } from "./scheduler.js";

// The daemon: cron ticks, manual pulse requests, and approved-action execution,
// all serialized through one in-process lock so a pulse and a gh call never
// run at the same time. Signals are wired in the CLI, not here — startDaemon
// stays usable from tests and from other embedders.

export const DEFAULT_POLL_MS = 10_000;

/** Extra grace beyond claude.timeoutMs before a 'running' pulse is called stale. */
export const STALE_PULSE_GRACE_MS = 5 * 60 * 1000;

export interface DaemonDeps extends RunnerDeps {
  /** Poll interval for heartbeat + pulse requests + approved actions. */
  pollMs?: number;
  /** Millisecond clock (for catch-up math / staleness). Default: Date.now. */
  nowMs?: () => number;
  /** Log sink. Default: console.log with a [pulse] prefix. */
  log?: (message: string) => void;
  /** Cron starter override so tests never wait on real cron. */
  startCronFn?: typeof startCron;
}

export interface DaemonHandle {
  stop(): Promise<void>;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? (err.stack ?? err.message) : String(err);
}

/**
 * Execute one approved action: claim it atomically (so the same row can never
 * be executed twice, even by two daemons), run it, and record the outcome.
 * Returns what happened; "skipped" means another claimant won the race.
 */
export async function runApprovedAction(
  db: DatabaseSync,
  action: ActionRow,
  ctx: ActionContext,
  now: () => string = nowIso,
): Promise<"executed" | "failed" | "skipped"> {
  if (!claimAction(db, action.id, ["approved"])) return "skipped";
  try {
    const outcome = await executeAction(action.type, action.params, ctx);
    if (outcome.ok) {
      finalizeAction(db, action.id, { status: "executed", result: outcome.result }, now);
      return "executed";
    }
    finalizeAction(db, action.id, { status: "failed", error: outcome.error }, now);
    return "failed";
  } catch (err) {
    finalizeAction(
      db,
      action.id,
      { status: "failed", error: `action executor threw: ${errMessage(err)}` },
      now,
    );
    return "failed";
  }
}

export function startDaemon(
  db: DatabaseSync,
  config: LoadedConfig,
  deps: DaemonDeps,
): DaemonHandle {
  const now = deps.now ?? nowIso;
  const nowMs = deps.nowMs ?? Date.now;
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const log = deps.log ?? ((message: string) => console.log(`[pulse] ${message}`));
  const startCronFn = deps.startCronFn ?? startCron;
  const ctx: ActionContext = {
    gh: deps.gh,
    repo: { owner: config.repo.owner, name: config.repo.name },
  };

  let stopped = false;
  let busy = false;
  let current: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;

  /**
   * Run `fn` exclusively. Anything the daemon does that touches gh or claude
   * goes through here: at most one pulse or action batch at a time, and no new
   * work once stop() has been called.
   */
  function startWork(label: string, fn: () => Promise<void>): void {
    if (stopped || busy) return;
    busy = true;
    const work = (async () => {
      try {
        await fn();
      } catch (err) {
        // runPulse already records its own failures; this is the last net.
        log(`${label} failed: ${errMessage(err)}`);
      } finally {
        busy = false;
      }
    })();
    current = work;
    void work;
  }

  async function pulse(trigger: PulseTrigger): Promise<void> {
    const result = await runPulse(db, config, trigger, deps);
    log(`${trigger} pulse #${result.pulseId} -> ${result.status}`);
  }

  async function drainApprovedActions(): Promise<void> {
    for (const action of listActions(db, { statuses: ["approved"] })) {
      if (stopped) return;
      const outcome = await runApprovedAction(db, action, ctx, now);
      if (outcome !== "skipped") {
        log(`approved action #${action.id} (${action.type}) -> ${outcome}`);
      }
    }
  }

  // --- cron first: an invalid expression must fail before anything is set up.
  const cronHandle: CronHandle = startCronFn(config.schedule.cron, () => {
    if (stopped) return;
    try {
      setMeta(db, META_KEYS.lastScheduledAt, now());
    } catch (err) {
      log(`could not record last_scheduled_at: ${errMessage(err)}`);
    }
    startWork("scheduled pulse", () => pulse("schedule"));
  });

  try {
    // --- startup recovery: nothing may stay 'running'/'executing' across a restart.
    const staleBefore = new Date(
      nowMs() - (config.claude.timeoutMs + STALE_PULSE_GRACE_MS),
    ).toISOString();
    const stalePulses = failStaleRunningPulses(db, staleBefore, now);
    const staleActions = failStaleExecutingActions(db, now);
    if (stalePulses > 0 || staleActions > 0) {
      log(`recovered ${stalePulses} stale pulse(s) and ${staleActions} stale action(s)`);
    }

    setMeta(db, META_KEYS.daemonStartedAt, now());
    setMeta(db, META_KEYS.daemonPid, String(process.pid));
    setMeta(db, META_KEYS.daemonHeartbeatAt, now());

    // --- startup pulse (runOnStart, or catch-up after downtime).
    const lastFinished = getLastFinishedPulse(db);
    const catchUp = computeCatchUpNeeded(lastFinished?.finishedAt, nowMs(), config.schedule);
    if (config.schedule.runOnStart || catchUp) {
      log(
        config.schedule.runOnStart ? "running startup pulse (runOnStart)" : "running catch-up pulse",
      );
      startWork("startup pulse", () => pulse("startup"));
    }
  } catch (err) {
    // Startup failed after the schedule was created — do not leak a live cron.
    stopped = true;
    cronHandle.stop();
    throw err;
  }

  // --- poll loop: heartbeat, manual requests, approved actions.
  function scheduleNextPoll(): void {
    if (stopped) return;
    // Deliberately NOT unref'd: this timer is what keeps the daemon process
    // alive between pulses.
    timer = setTimeout(poll, pollMs);
  }

  function poll(): void {
    if (stopped) return;
    try {
      setMeta(db, META_KEYS.daemonHeartbeatAt, now());
    } catch (err) {
      log(`heartbeat write failed: ${errMessage(err)}`);
    }
    startWork("poll", async () => {
      // Only consume a request we can actually serve: if some other process
      // holds a running pulse, leave the request for the next tick.
      if (hasPendingPulseRequest(db) && !getRunningPulse(db) && consumePulseRequest(db, now)) {
        await pulse("manual");
      }
      await drainApprovedActions();
    });
    scheduleNextPoll();
  }

  scheduleNextPoll();

  return {
    async stop(): Promise<void> {
      if (stopped) {
        if (current) await current.catch(() => undefined);
        return;
      }
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      cronHandle.stop();
      // Wait for whatever is in flight; runPulse must be allowed to finish so
      // it can close its pulse row instead of leaving it 'running'.
      if (current) await current.catch(() => undefined);
      // No farewell heartbeat: the dashboard should show "offline" as soon as
      // the last real heartbeat goes stale.
      log("daemon stopped");
    },
  };
}

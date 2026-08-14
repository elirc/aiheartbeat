import cron from "node-cron";
import type { PulseConfig } from "@pulse/shared";

// Thin, injectable wrapper around node-cron plus the catch-up rule. Kept free
// of DB and process concerns so it is trivially testable without timers.

export type ScheduleConfig = Pick<PulseConfig["schedule"], "catchUp" | "catchUpAfterMs">;

/**
 * Should the daemon fire a catch-up pulse at startup?
 *
 * True when catch-up is enabled AND either no pulse has ever finished, or the
 * last one finished at least `catchUpAfterMs` ago. An unparseable timestamp is
 * treated as "too old" (running one extra pulse is safer than silently never
 * running again). A timestamp in the future (clock skew) is not stale.
 */
export function computeCatchUpNeeded(
  lastFinishedAt: string | undefined | null,
  nowMs: number,
  cfg: ScheduleConfig,
): boolean {
  if (!cfg.catchUp) return false;
  if (lastFinishedAt === undefined || lastFinishedAt === null || lastFinishedAt === "") return true;
  const lastMs = Date.parse(lastFinishedAt);
  if (Number.isNaN(lastMs)) return true;
  return nowMs - lastMs >= cfg.catchUpAfterMs;
}

export interface CronHandle {
  stop(): void;
}

export interface StartCronDeps {
  validate?: (expression: string) => boolean;
  schedule?: (expression: string, onTick: () => void) => { stop: () => void };
  /** Where tick errors are reported. Default: console.error. */
  onError?: (err: unknown) => void;
}

/**
 * Start a cron schedule. The expression is validated up front so a typo fails
 * loudly at daemon start instead of silently never firing. A throw inside
 * `onTick` is caught — an exception escaping a cron callback would take the
 * whole daemon down.
 */
export function startCron(
  cronExpr: string,
  onTick: () => void,
  deps: StartCronDeps = {},
): CronHandle {
  const validate = deps.validate ?? cron.validate;
  const schedule = deps.schedule ?? ((expr, fn) => cron.schedule(expr, fn));
  const onError =
    deps.onError ??
    ((err: unknown) => {
      console.error(`[pulse] cron tick failed: ${err instanceof Error ? err.message : String(err)}`);
    });

  if (!validate(cronExpr)) {
    throw new Error(
      `Invalid cron expression "${cronExpr}" (schedule.cron in pulse.config.json). ` +
        'Expected 5 or 6 fields, e.g. "0 * * * *" for hourly.',
    );
  }

  const task = schedule(cronExpr, () => {
    try {
      onTick();
    } catch (err) {
      onError(err);
    }
  });

  let stopped = false;
  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        task.stop();
      } catch (err) {
        onError(err);
      }
    },
  };
}

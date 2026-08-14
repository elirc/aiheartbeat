import { describe, expect, it } from "vitest";
import { computeCatchUpNeeded, startCron, type ScheduleConfig } from "./scheduler.js";

const CFG: ScheduleConfig = { catchUp: true, catchUpAfterMs: 65 * 60 * 1000 };
const NOW = Date.parse("2026-08-13T12:00:00.000Z");

describe("computeCatchUpNeeded", () => {
  it("is false whenever catch-up is disabled, however old the last pulse is", () => {
    expect(computeCatchUpNeeded(undefined, NOW, { ...CFG, catchUp: false })).toBe(false);
    expect(computeCatchUpNeeded("2020-01-01T00:00:00.000Z", NOW, { ...CFG, catchUp: false })).toBe(
      false,
    );
  });

  it("is true when no pulse has ever finished", () => {
    expect(computeCatchUpNeeded(undefined, NOW, CFG)).toBe(true);
    expect(computeCatchUpNeeded(null, NOW, CFG)).toBe(true);
    expect(computeCatchUpNeeded("", NOW, CFG)).toBe(true);
  });

  it("is true once the last pulse is older than catchUpAfterMs", () => {
    const twoHoursAgo = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
    expect(computeCatchUpNeeded(twoHoursAgo, NOW, CFG)).toBe(true);
  });

  it("is false while the last pulse is still recent", () => {
    const tenMinutesAgo = new Date(NOW - 10 * 60 * 1000).toISOString();
    expect(computeCatchUpNeeded(tenMinutesAgo, NOW, CFG)).toBe(false);
  });

  it("treats exactly catchUpAfterMs as due (>=)", () => {
    const exactly = new Date(NOW - CFG.catchUpAfterMs).toISOString();
    expect(computeCatchUpNeeded(exactly, NOW, CFG)).toBe(true);
    const oneMsShort = new Date(NOW - CFG.catchUpAfterMs + 1).toISOString();
    expect(computeCatchUpNeeded(oneMsShort, NOW, CFG)).toBe(false);
  });

  it("does not fire for timestamps in the future (clock skew)", () => {
    const future = new Date(NOW + 60 * 60 * 1000).toISOString();
    expect(computeCatchUpNeeded(future, NOW, CFG)).toBe(false);
  });

  it("treats an unparseable timestamp as due rather than never running again", () => {
    expect(computeCatchUpNeeded("not a date", NOW, CFG)).toBe(true);
  });
});

describe("startCron", () => {
  it("rejects an invalid cron expression up front", () => {
    expect(() => startCron("not a cron", () => {})).toThrow(/Invalid cron expression/);
    expect(() => startCron("* * * *", () => {})).toThrow(/Invalid cron expression/);
  });

  it("passes the expression to node-cron and returns a stoppable handle", () => {
    const scheduled: string[] = [];
    let stops = 0;
    const handle = startCron("0 * * * *", () => {}, {
      schedule: (expr) => {
        scheduled.push(expr);
        return {
          stop: () => {
            stops += 1;
          },
        };
      },
    });
    expect(scheduled).toEqual(["0 * * * *"]);
    handle.stop();
    handle.stop(); // idempotent: the underlying task is stopped once
    expect(stops).toBe(1);
  });

  it("swallows (and reports) a throw from the tick callback", () => {
    let captured: (() => void) | undefined;
    const errors: unknown[] = [];
    startCron(
      "0 * * * *",
      () => {
        throw new Error("tick exploded");
      },
      {
        schedule: (_expr, onTick) => {
          captured = onTick;
          return { stop: () => {} };
        },
        onError: (err) => errors.push(err),
      },
    );
    expect(() => captured?.()).not.toThrow();
    expect((errors[0] as Error).message).toBe("tick exploded");
  });

  it("reports (not throws) when stopping the underlying task fails", () => {
    const errors: unknown[] = [];
    const handle = startCron("0 * * * *", () => {}, {
      schedule: () => ({
        stop: () => {
          throw new Error("stop failed");
        },
      }),
      onError: (err) => errors.push(err),
    });
    expect(() => handle.stop()).not.toThrow();
    expect(errors).toHaveLength(1);
  });

  it("really fires through node-cron (every-second expression)", async () => {
    let ticks = 0;
    const handle = startCron("* * * * * *", () => {
      ticks += 1;
    });
    try {
      const deadline = Date.now() + 4_000;
      while (ticks === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(ticks).toBeGreaterThan(0);
    } finally {
      handle.stop();
    }
    const after = ticks;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(ticks).toBe(after); // stopped means stopped
  }, 10_000);
});

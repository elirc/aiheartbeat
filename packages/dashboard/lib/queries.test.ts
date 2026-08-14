import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  closeDb,
  commentTicket,
  createPulse,
  createTicket,
  decideAction,
  finalizeAction,
  insertAction,
  insertFinding,
  openDb,
} from "@pulse/shared/db";
import { listTicketEventsByPulse, recentActionIds, tallyByPulse } from "./queries";
import type { PulseContext } from "./data";

type Db = PulseContext["db"];

let dir: string;
let db: Db;

beforeEach(() => {
  dir = path.join(os.tmpdir(), `pulse-dash-${randomUUID()}`);
  db = openDb(path.join(dir, "pulse.db"));
});

afterEach(() => {
  closeDb(db);
  fs.rmSync(dir, { recursive: true, force: true });
});

type Status = Parameters<typeof insertAction>[1]["status"];

function action(pulseId: number, status: Status, createdAt?: string) {
  return insertAction(
    db,
    {
      pulseId,
      type: "gh.issue.comment",
      params: { number: 1, body: "hi" },
      risk: "safe",
      reason: "because",
      status,
    },
    createdAt === undefined ? undefined : () => createdAt,
  );
}

describe("listTicketEventsByPulse", () => {
  it("returns only the events written by that pulse, oldest first", () => {
    const first = createPulse(db, "schedule");
    const second = createPulse(db, "manual");

    const ticket = createTicket(db, { title: "Flaky CI" }, first.id);
    commentTicket(db, ticket.key, "second pulse looked again", second.id);
    commentTicket(db, ticket.key, "a human weighed in"); // no pulse attribution

    const firstEvents = listTicketEventsByPulse(db, first.id);
    expect(firstEvents).toHaveLength(1);
    expect(firstEvents[0]).toMatchObject({
      ticketKey: ticket.key,
      ticketTitle: "Flaky CI",
      kind: "created",
    });

    const secondEvents = listTicketEventsByPulse(db, second.id);
    expect(secondEvents.map((e) => e.kind)).toEqual(["commented"]);
    expect(secondEvents[0].detail).toBe("second pulse looked again");
  });

  it("orders multiple events oldest first and honours the limit", () => {
    const pulse = createPulse(db, "schedule");
    const ticket = createTicket(db, { title: "T" }, pulse.id);
    commentTicket(db, ticket.key, "one", pulse.id);
    commentTicket(db, ticket.key, "two", pulse.id);

    const all = listTicketEventsByPulse(db, pulse.id);
    expect(all.map((e) => e.detail)).toEqual(["T", "one", "two"]);
    expect(all[0].id).toBeLessThan(all[1].id);

    expect(listTicketEventsByPulse(db, pulse.id, 2)).toHaveLength(2);
  });

  it("returns nothing for a pulse that touched no tickets", () => {
    const pulse = createPulse(db, "startup");
    expect(listTicketEventsByPulse(db, pulse.id)).toEqual([]);
  });
});

describe("tallyByPulse", () => {
  it("counts findings and actions per pulse", () => {
    const a = createPulse(db, "schedule");
    const b = createPulse(db, "manual");

    insertFinding(db, a.id, { title: "one", severity: "info" });
    insertFinding(db, a.id, { title: "two", severity: "critical" });
    insertFinding(db, b.id, { title: "three", severity: "warning" });
    action(a.id, "executed");
    action(b.id, "pending_approval");
    action(b.id, "rejected");

    const tallies = tallyByPulse(db, [a.id, b.id]);
    expect(tallies.findings.get(a.id)).toBe(2);
    expect(tallies.findings.get(b.id)).toBe(1);
    expect(tallies.actions.get(a.id)).toBe(1);
    expect(tallies.actions.get(b.id)).toBe(2);
  });

  it("omits pulses with no rows instead of inventing zeroes", () => {
    const pulse = createPulse(db, "schedule");
    const tallies = tallyByPulse(db, [pulse.id]);
    expect(tallies.findings.has(pulse.id)).toBe(false);
    expect(tallies.actions.has(pulse.id)).toBe(false);
  });

  it("short-circuits on an empty id list (no SQL with zero placeholders)", () => {
    const tallies = tallyByPulse(db, []);
    expect(tallies.findings.size).toBe(0);
    expect(tallies.actions.size).toBe(0);
  });
});

describe("recentActionIds", () => {
  it("returns newest first, filtered by status and capped by the limit", () => {
    const pulse = createPulse(db, "schedule");
    const executed = action(pulse.id, "executed");
    const pending = action(pulse.id, "pending_approval");
    const rejected = action(pulse.id, "rejected");
    const failed = action(pulse.id, "failed");

    const ids = recentActionIds(db, ["executed", "rejected", "failed"], 10);
    expect(ids).toEqual([failed.id, rejected.id, executed.id]);
    expect(ids).not.toContain(pending.id);

    expect(recentActionIds(db, ["executed", "rejected", "failed"], 2)).toEqual([
      failed.id,
      rejected.id,
    ]);
  });

  const DECIDED_STATUSES: Status[] = [
    "approved",
    "executing",
    "executed",
    "failed",
    "rejected",
    "skipped",
  ];

  it("surfaces an old action decided just now, ahead of every newer auto-executed one", () => {
    const pulse = createPulse(db, "schedule");
    // A risky action proposed long ago, still waiting for a human.
    const stale = action(pulse.id, "pending_approval", "2026-01-01T00:00:00.000Z");

    // Meanwhile the daemon auto-executes safe actions every pulse — more of
    // them than the history panel shows.
    for (let i = 0; i < 30; i++) {
      const day = String(i + 2).padStart(2, "0");
      const safe = action(pulse.id, "executing", `2026-02-${day}T00:00:00.000Z`);
      finalizeAction(db, safe.id, { status: "executed", result: "ok" }, () => `2026-02-${day}T00:00:01.000Z`);
    }

    // The human finally approves the old one.
    expect(decideAction(db, stale.id, "approved", () => "2026-03-01T12:00:00.000Z")).toBe(true);

    const ids = recentActionIds(db, DECIDED_STATUSES, 25);
    expect(ids).toHaveLength(25);
    // Ordering by creation id would have dropped it off the panel entirely.
    expect(ids).toContain(stale.id);
    expect(ids[0]).toBe(stale.id);
  });

  it("orders auto-executed actions by execution time, not creation order", () => {
    const pulse = createPulse(db, "schedule");
    const first = action(pulse.id, "executing", "2026-01-01T00:00:00.000Z");
    const second = action(pulse.id, "executing", "2026-01-02T00:00:00.000Z");
    // The second-proposed action finished first (a slow gh call on the first).
    finalizeAction(db, second.id, { status: "executed" }, () => "2026-01-03T00:00:00.000Z");
    finalizeAction(db, first.id, { status: "executed" }, () => "2026-01-04T00:00:00.000Z");

    expect(recentActionIds(db, ["executed"], 10)).toEqual([first.id, second.id]);
  });

  it("falls back to created_at for skipped actions, which are never decided or executed", () => {
    const pulse = createPulse(db, "schedule");
    const older = action(pulse.id, "skipped", "2026-01-01T00:00:00.000Z");
    const newer = action(pulse.id, "skipped", "2026-01-05T00:00:00.000Z");
    expect(recentActionIds(db, ["skipped"], 10)).toEqual([newer.id, older.id]);
  });

  it("breaks ties on id so the order is total and stable", () => {
    const pulse = createPulse(db, "schedule");
    const a = action(pulse.id, "skipped", "2026-01-01T00:00:00.000Z");
    const b = action(pulse.id, "skipped", "2026-01-01T00:00:00.000Z");
    expect(recentActionIds(db, ["skipped"], 10)).toEqual([b.id, a.id]);
  });

  it("returns nothing for an empty status list", () => {
    const pulse = createPulse(db, "schedule");
    action(pulse.id, "executed");
    expect(recentActionIds(db, [], 10)).toEqual([]);
  });

  it("returns nothing when no action matches", () => {
    const pulse = createPulse(db, "schedule");
    action(pulse.id, "executed");
    expect(recentActionIds(db, ["skipped"], 10)).toEqual([]);
  });
});

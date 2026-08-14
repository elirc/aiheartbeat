import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as dbApi from "./index.js";

// The barrel is the contract other packages compile against: keep the export
// list exactly as specified in DESIGN.md ("Database (schema v1)").
const EXPECTED_EXPORTS = [
  "openDb",
  "closeDb",
  "createPulse",
  "finishPulse",
  "setPulsePrompt",
  "getPulse",
  "listPulses",
  "getRunningPulse",
  "getLastFinishedPulse",
  "failStaleRunningPulses",
  "claimPulseStart",
  "createTicket",
  "updateTicket",
  "commentTicket",
  "closeTicket",
  "getTicketByKey",
  "listTickets",
  "countTickets",
  "listTicketEvents",
  "insertFinding",
  "listFindings",
  "insertAction",
  "getAction",
  "listActions",
  "countActions",
  "claimAction",
  "finalizeAction",
  "decideAction",
  "failStaleExecutingActions",
  "requestPulse",
  "consumePulseRequest",
  "hasPendingPulseRequest",
  "setMeta",
  "getMeta",
] as const;

describe("@pulse/shared/db barrel", () => {
  it("exports exactly the documented store API, all callable", () => {
    expect(Object.keys(dbApi).sort()).toEqual([...EXPECTED_EXPORTS].sort());
    for (const name of EXPECTED_EXPORTS) {
      expect(typeof dbApi[name]).toBe("function");
    }
  });

  it("supports a full pulse lifecycle through the barrel alone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-db-barrel-"));
    const db = dbApi.openDb(path.join(dir, "nested", "pulse.db"));
    try {
      const pulse = dbApi.createPulse(db, "manual");
      dbApi.setPulsePrompt(db, pulse.id, "prompt text");

      const ticket = dbApi.createTicket(
        db,
        { title: "Fix flaky test", labels: ["ci"], priority: "high" },
        pulse.id,
      );
      expect(ticket.key).toBe("PL-1");
      expect(dbApi.commentTicket(db, ticket.key, "seen again", pulse.id)).toBe(true);
      expect(dbApi.updateTicket(db, ticket.key, { status: "in_progress" }, pulse.id)?.status).toBe(
        "in_progress",
      );
      expect(dbApi.countTickets(db, ["in_progress"])).toBe(1);

      dbApi.insertFinding(db, pulse.id, {
        title: "3 failures in a row",
        severity: "warning",
        ticketKey: ticket.key,
      });

      const risky = dbApi.insertAction(db, {
        pulseId: pulse.id,
        type: "gh.issue.create",
        params: { title: "t", body: "b", labels: [] },
        risk: "risky",
        reason: "needs a human",
        status: "pending_approval",
      });
      expect(dbApi.countActions(db, ["pending_approval"])).toBe(1);
      expect(dbApi.decideAction(db, risky.id, "approved")).toBe(true);
      expect(dbApi.listActions(db, { statuses: ["approved"] }).map((a) => a.id)).toEqual([risky.id]);
      expect(dbApi.claimAction(db, risky.id, ["approved"])).toBe(true);
      dbApi.finalizeAction(db, risky.id, { status: "executed", result: "https://gh/issues/9" });
      expect(dbApi.getAction(db, risky.id)?.status).toBe("executed");

      dbApi.requestPulse(db);
      expect(dbApi.hasPendingPulseRequest(db)).toBe(true);
      expect(dbApi.consumePulseRequest(db)).toBe(true);

      dbApi.setMeta(db, "daemon_pid", String(process.pid));
      expect(dbApi.getMeta(db, "daemon_pid")).toBe(String(process.pid));

      dbApi.finishPulse(db, pulse.id, { status: "success", summary: "done", numTurns: 3 });
      expect(dbApi.getRunningPulse(db)).toBeUndefined();
      expect(dbApi.getLastFinishedPulse(db)?.summary).toBe("done");
      expect(dbApi.listPulses(db).map((p) => p.id)).toEqual([pulse.id]);
      expect(dbApi.listFindings(db, { pulseId: pulse.id })).toHaveLength(1);
      expect(dbApi.listTicketEvents(db, ticket.id).map((e) => e.kind)).toEqual([
        "created",
        "commented",
        "status_changed",
      ]);
      expect(dbApi.listTickets(db, { statuses: ["in_progress"] }).map((t) => t.key)).toEqual([
        ticket.key,
      ]);
      expect(dbApi.closeTicket(db, ticket.key, "done", "fixed", pulse.id)?.status).toBe("done");
      expect(dbApi.getTicketByKey(db, ticket.key)?.closedAt).not.toBeNull();
      expect(dbApi.failStaleRunningPulses(db, new Date().toISOString())).toBe(0);
      expect(dbApi.failStaleExecutingActions(db, new Date().toISOString())).toBe(0);
      expect(
        dbApi.claimPulseStart(db, "schedule", { staleBefore: new Date(0).toISOString() }),
      ).toMatchObject({ created: true });
    } finally {
      dbApi.closeDb(db);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

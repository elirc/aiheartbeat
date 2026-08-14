import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ActionRow } from "../types.js";
import {
  claimAction,
  countActions,
  decideAction,
  failStaleExecutingActions,
  finalizeAction,
  getAction,
  insertAction,
  listActions,
} from "./actions.js";
import { closeDb, openDb } from "./connection.js";
import { createPulse } from "./pulses.js";
import { isoClock, makeTempDb, T0, T1, T2, T3, type TempDbHandle } from "./test-helpers.js";

describe("action store", () => {
  let h: TempDbHandle;
  let pulseId: number;

  beforeEach(() => {
    h = makeTempDb();
    pulseId = createPulse(h.db, "schedule", isoClock(T0)).id;
  });

  afterEach(() => {
    h.cleanup();
  });

  function insert(
    over: Partial<Omit<ActionRow, "id" | "params">> & { params?: Record<string, unknown> } = {},
    now = isoClock(T0),
  ): ActionRow {
    return insertAction(
      h.db,
      {
        pulseId: over.pulseId ?? pulseId,
        type: over.type ?? "gh.issue.comment",
        params: over.params ?? { number: 12, body: "hi" },
        risk: over.risk ?? "safe",
        reason: over.reason ?? "because",
        status: over.status ?? "pending_approval",
      },
      now,
    );
  }

  describe("insertAction / getAction", () => {
    it("stores every field and returns the mapped row", () => {
      const a = insert({ risk: "risky", status: "pending_approval" }, isoClock(T1));
      expect(a).toEqual({
        id: 1,
        pulseId,
        type: "gh.issue.comment",
        params: { number: 12, body: "hi" },
        risk: "risky",
        reason: "because",
        status: "pending_approval",
        result: null,
        error: null,
        createdAt: T1,
        decidedAt: null,
        executedAt: null,
      });
      expect(getAction(h.db, a.id)).toEqual(a);
    });

    it("uses real time by default (ISO 8601 UTC)", () => {
      const a = insertAction(h.db, {
        pulseId,
        type: "gh.pr.comment",
        params: {},
        risk: "safe",
        reason: "",
        status: "executing",
      });
      expect(a.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it("round-trips complex params as JSON, including across reopen", () => {
      const params = {
        title: 'quotes " and \\ backslashes',
        labels: ["a", "b"],
        nested: { deep: [1, 2, { ok: true }], nil: null },
        unicode: "héllo — 🫀",
        empty: {},
      };
      const a = insert({ params });
      expect(getAction(h.db, a.id)?.params).toEqual(params);
      const db2 = h.reopen();
      expect(getAction(db2, a.id)?.params).toEqual(params);
    });

    it("accepts an empty params object", () => {
      const a = insert({ params: {} });
      expect(a.params).toEqual({});
    });

    it("getAction returns undefined for a missing id", () => {
      expect(getAction(h.db, 999)).toBeUndefined();
    });

    it("rejects an action referencing a missing pulse (foreign key)", () => {
      expect(() => insert({ pulseId: 4242 })).toThrow(/FOREIGN KEY|constraint/i);
    });

    it("rejects an invalid status (CHECK constraint)", () => {
      expect(() => insert({ status: "nonsense" as ActionRow["status"] })).toThrow(
        /CHECK|constraint/i,
      );
    });
  });

  describe("listActions / countActions", () => {
    it("returns oldest first (FIFO execution order)", () => {
      const a = insert();
      const b = insert();
      const c = insert();
      expect(listActions(h.db).map((x) => x.id)).toEqual([a.id, b.id, c.id]);
    });

    it("filters by statuses, pulse, and limit", () => {
      const other = createPulse(h.db, "manual", isoClock(T1)).id;
      const pending = insert({ status: "pending_approval" });
      const approved = insert({ status: "approved" });
      const executed = insert({ status: "executed" });
      const otherPulse = insert({ pulseId: other, status: "approved" });

      expect(listActions(h.db, { statuses: ["approved"] }).map((x) => x.id)).toEqual([
        approved.id,
        otherPulse.id,
      ]);
      expect(
        listActions(h.db, { statuses: ["pending_approval", "executed"] }).map((x) => x.id),
      ).toEqual([pending.id, executed.id]);
      expect(listActions(h.db, { pulseId: other }).map((x) => x.id)).toEqual([otherPulse.id]);
      expect(
        listActions(h.db, { statuses: ["approved"], pulseId: pulseId }).map((x) => x.id),
      ).toEqual([approved.id]);
      expect(listActions(h.db, { limit: 2 }).map((x) => x.id)).toEqual([pending.id, approved.id]);
    });

    it("treats an empty statuses array as no filter", () => {
      insert({ status: "pending_approval" });
      insert({ status: "failed" });
      expect(listActions(h.db, { statuses: [] })).toHaveLength(2);
      expect(countActions(h.db, [])).toBe(2);
    });

    it("counts with and without a status filter", () => {
      insert({ status: "pending_approval" });
      insert({ status: "pending_approval" });
      insert({ status: "executed" });
      expect(countActions(h.db)).toBe(3);
      expect(countActions(h.db, ["pending_approval"])).toBe(2);
      expect(countActions(h.db, ["executed", "failed"])).toBe(1);
      expect(countActions(h.db, ["rejected"])).toBe(0);
    });
  });

  describe("claimAction (double-execution defense)", () => {
    it("claims from an allowed status exactly once", () => {
      const a = insert({ status: "approved" });
      expect(claimAction(h.db, a.id, ["approved"])).toBe(true);
      expect(getAction(h.db, a.id)?.status).toBe("executing");
      // A second claimant loses the race — the row is no longer 'approved'.
      expect(claimAction(h.db, a.id, ["approved"])).toBe(false);
      expect(getAction(h.db, a.id)?.status).toBe("executing");
    });

    it("refuses to claim from a status outside fromStatuses and leaves the row alone", () => {
      const a = insert({ status: "pending_approval" });
      expect(claimAction(h.db, a.id, ["approved"])).toBe(false);
      expect(getAction(h.db, a.id)?.status).toBe("pending_approval");

      const rejected = insert({ status: "rejected" });
      expect(claimAction(h.db, rejected.id, ["approved", "pending_approval"])).toBe(false);
      expect(getAction(h.db, rejected.id)?.status).toBe("rejected");
    });

    it("accepts several allowed source statuses", () => {
      const a = insert({ status: "pending_approval" });
      expect(claimAction(h.db, a.id, ["approved", "pending_approval"])).toBe(true);
      expect(getAction(h.db, a.id)?.status).toBe("executing");
    });

    it("returns false for an empty fromStatuses list and never claims anything", () => {
      const a = insert({ status: "approved" });
      expect(claimAction(h.db, a.id, [])).toBe(false);
      expect(getAction(h.db, a.id)?.status).toBe("approved");
    });

    it("returns false for an unknown id", () => {
      expect(claimAction(h.db, 999, ["approved"])).toBe(false);
    });

    it("claims only the targeted row", () => {
      const a = insert({ status: "approved" });
      const b = insert({ status: "approved" });
      expect(claimAction(h.db, a.id, ["approved"])).toBe(true);
      expect(getAction(h.db, b.id)?.status).toBe("approved");
    });
  });

  describe("finalizeAction", () => {
    it("records success with result and executed_at", () => {
      const a = insert({ status: "approved" });
      claimAction(h.db, a.id, ["approved"]);
      finalizeAction(h.db, a.id, { status: "executed", result: "https://gh/1" }, isoClock(T2));
      expect(getAction(h.db, a.id)).toMatchObject({
        status: "executed",
        result: "https://gh/1",
        error: null,
        executedAt: T2,
      });
    });

    it("records failure with the error text", () => {
      const a = insert({ status: "executing" });
      finalizeAction(h.db, a.id, { status: "failed", error: "gh: exit 1" }, isoClock(T2));
      expect(getAction(h.db, a.id)).toMatchObject({
        status: "failed",
        result: null,
        error: "gh: exit 1",
        executedAt: T2,
      });
    });

    it("clears the other outcome field when re-finalized", () => {
      const a = insert({ status: "executing" });
      finalizeAction(h.db, a.id, { status: "failed", error: "boom" }, isoClock(T2));
      finalizeAction(h.db, a.id, { status: "executed", result: "ok" }, isoClock(T3));
      expect(getAction(h.db, a.id)).toMatchObject({
        status: "executed",
        result: "ok",
        error: null,
        executedAt: T3,
      });
    });

    it("is a silent no-op for an unknown id", () => {
      expect(() => finalizeAction(h.db, 999, { status: "executed" }, isoClock(T2))).not.toThrow();
      expect(countActions(h.db)).toBe(0);
    });
  });

  describe("decideAction", () => {
    it("approves a pending action once", () => {
      const a = insert({ status: "pending_approval" });
      expect(decideAction(h.db, a.id, "approved", isoClock(T1))).toBe(true);
      expect(getAction(h.db, a.id)).toMatchObject({ status: "approved", decidedAt: T1 });
      // Double-click on the dashboard must not re-decide.
      expect(decideAction(h.db, a.id, "rejected", isoClock(T2))).toBe(false);
      expect(getAction(h.db, a.id)).toMatchObject({ status: "approved", decidedAt: T1 });
    });

    it("rejects a pending action", () => {
      const a = insert({ status: "pending_approval" });
      expect(decideAction(h.db, a.id, "rejected", isoClock(T1))).toBe(true);
      expect(getAction(h.db, a.id)?.status).toBe("rejected");
    });

    it("refuses to decide anything not pending_approval", () => {
      for (const status of ["approved", "executing", "executed", "failed", "skipped"] as const) {
        const a = insert({ status });
        expect(decideAction(h.db, a.id, "approved", isoClock(T1))).toBe(false);
        expect(getAction(h.db, a.id)).toMatchObject({ status, decidedAt: null });
      }
    });

    it("returns false for an unknown id", () => {
      expect(decideAction(h.db, 999, "approved")).toBe(false);
    });

    it("cannot decide an action that was already claimed for execution", () => {
      const a = insert({ status: "approved" });
      expect(claimAction(h.db, a.id, ["approved"])).toBe(true);
      expect(decideAction(h.db, a.id, "rejected")).toBe(false);
      expect(getAction(h.db, a.id)?.status).toBe("executing");
    });
  });

  describe("failStaleExecutingActions", () => {
    it("fails only 'executing' rows older than the cutoff and reports the count", () => {
      const executing1 = insert({ status: "executing" }, isoClock(T0));
      const executing2 = insert({ status: "executing" }, isoClock(T0));
      const approved = insert({ status: "approved" }, isoClock(T0));
      const executed = insert({ status: "executed" }, isoClock(T0));

      expect(failStaleExecutingActions(h.db, T1, isoClock(T2))).toBe(2);
      for (const id of [executing1.id, executing2.id]) {
        const row = getAction(h.db, id);
        expect(row?.status).toBe("failed");
        expect(row?.executedAt).toBe(T2);
        expect(row?.error).toMatch(/abandoned/i);
      }
      expect(getAction(h.db, approved.id)?.status).toBe("approved");
      expect(getAction(h.db, executed.id)?.status).toBe("executed");
    });

    it("spares a live 'executing' row created after the cutoff", () => {
      // The exact F3 shape: a concurrent `pulse once` is inside its gh call,
      // holding an 'executing' row that is only seconds old. A recovery sweep
      // must not flip it to 'failed' (that both lies about the outcome and
      // frees the action to be executed a second time).
      const live = insert({ status: "executing" }, isoClock(T2));
      const abandoned = insert({ status: "executing" }, isoClock(T0));

      expect(failStaleExecutingActions(h.db, T1, isoClock(T3))).toBe(1);
      expect(getAction(h.db, live.id)?.status).toBe("executing");
      expect(getAction(h.db, live.id)?.error).toBeNull();
      expect(getAction(h.db, abandoned.id)?.status).toBe("failed");
    });

    it("returns 0 when nothing is executing", () => {
      insert({ status: "pending_approval" });
      expect(failStaleExecutingActions(h.db, T3, isoClock(T2))).toBe(0);
    });
  });

  describe("cross-connection guards (daemon + dashboard share the file)", () => {
    it("a claim on one connection blocks the claim on the other", () => {
      const a = insert({ status: "approved" });
      const other = openDb(h.dbPath);
      try {
        expect(claimAction(h.db, a.id, ["approved"])).toBe(true);
        expect(claimAction(other, a.id, ["approved"])).toBe(false);
        expect(getAction(other, a.id)?.status).toBe("executing");
      } finally {
        closeDb(other);
      }
    });

    it("a decision on one connection blocks the decision on the other", () => {
      const a = insert({ status: "pending_approval" });
      const other = openDb(h.dbPath);
      try {
        expect(decideAction(other, a.id, "approved", isoClock(T1))).toBe(true);
        expect(decideAction(h.db, a.id, "rejected", isoClock(T2))).toBe(false);
        expect(getAction(h.db, a.id)).toMatchObject({ status: "approved", decidedAt: T1 });
      } finally {
        closeDb(other);
      }
    });
  });

  it("survives close and reopen (WAL)", () => {
    const a = insert({ status: "pending_approval", params: { number: 3, body: "x" } });
    expect(decideAction(h.db, a.id, "approved", isoClock(T1))).toBe(true);
    const db2 = h.reopen();
    const row = getAction(db2, a.id);
    expect(row).toMatchObject({ status: "approved", decidedAt: T1 });
    expect(row?.params).toEqual({ number: 3, body: "x" });
    // The guard still holds against the reopened connection.
    expect(decideAction(db2, a.id, "rejected")).toBe(false);
    expect(claimAction(db2, a.id, ["approved"])).toBe(true);
    expect(claimAction(db2, a.id, ["approved"])).toBe(false);
  });
});

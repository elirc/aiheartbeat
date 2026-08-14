import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { insertFinding, listFindings } from "./findings.js";
import { createPulse } from "./pulses.js";
import { isoClock, makeTempDb, T0, T1, type TempDbHandle } from "./test-helpers.js";

describe("finding store", () => {
  let h: TempDbHandle;
  let pulseId: number;

  beforeEach(() => {
    h = makeTempDb();
    pulseId = createPulse(h.db, "schedule", isoClock(T0)).id;
  });

  afterEach(() => {
    h.cleanup();
  });

  it("inserts with defaults for the optional fields", () => {
    const f = insertFinding(h.db, pulseId, { title: "CI is red", severity: "warning" });
    expect(f).toEqual({
      id: 1,
      pulseId,
      title: "CI is red",
      detail: "",
      severity: "warning",
      playbook: null,
      ticketKey: null,
    });
  });

  it("stores detail, playbook and ticket key when provided", () => {
    const f = insertFinding(h.db, pulseId, {
      title: "Flaky test",
      detail: "spec/foo.ts failed 3/10 runs",
      severity: "critical",
      playbook: "ci-health.md",
      ticketKey: "PL-7",
    });
    expect(f).toMatchObject({
      detail: "spec/foo.ts failed 3/10 runs",
      severity: "critical",
      playbook: "ci-health.md",
      ticketKey: "PL-7",
    });
  });

  it("accepts every severity", () => {
    for (const severity of ["info", "warning", "critical"] as const) {
      expect(insertFinding(h.db, pulseId, { title: severity, severity }).severity).toBe(severity);
    }
    expect(listFindings(h.db)).toHaveLength(3);
  });

  it("rejects an unknown severity (CHECK constraint)", () => {
    expect(() =>
      insertFinding(h.db, pulseId, {
        title: "x",
        severity: "meh" as "info",
      }),
    ).toThrow(/CHECK|constraint/i);
  });

  it("rejects a finding for a missing pulse (foreign key)", () => {
    expect(() => insertFinding(h.db, 4242, { title: "x", severity: "info" })).toThrow(
      /FOREIGN KEY|constraint/i,
    );
  });

  it("lists newest first and filters by pulse and limit", () => {
    const other = createPulse(h.db, "manual", isoClock(T1)).id;
    const a = insertFinding(h.db, pulseId, { title: "a", severity: "info" });
    const b = insertFinding(h.db, other, { title: "b", severity: "info" });
    const c = insertFinding(h.db, pulseId, { title: "c", severity: "info" });

    expect(listFindings(h.db).map((f) => f.id)).toEqual([c.id, b.id, a.id]);
    expect(listFindings(h.db, { pulseId }).map((f) => f.title)).toEqual(["c", "a"]);
    expect(listFindings(h.db, { pulseId: other }).map((f) => f.title)).toEqual(["b"]);
    expect(listFindings(h.db, { limit: 2 }).map((f) => f.id)).toEqual([c.id, b.id]);
    expect(listFindings(h.db, { pulseId, limit: 1 }).map((f) => f.title)).toEqual(["c"]);
  });

  it("returns an empty list when there is nothing to show", () => {
    expect(listFindings(h.db)).toEqual([]);
    expect(listFindings(h.db, { pulseId })).toEqual([]);
  });

  it("survives close and reopen (WAL)", () => {
    const f = insertFinding(h.db, pulseId, {
      title: "persisted",
      detail: "d",
      severity: "critical",
      ticketKey: "PL-1",
    });
    const db2 = h.reopen();
    expect(listFindings(db2, { pulseId })).toEqual([f]);
  });
});

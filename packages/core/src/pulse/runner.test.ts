import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDb,
  createPulse,
  createTicket,
  decideAction,
  getAction,
  getPulse,
  getRunningPulse,
  getTicketByKey,
  listActions,
  listFindings,
  listPulses,
  listTicketEvents,
  listTickets,
  openDb,
} from "@pulse/shared/db";
import { invokeClaude } from "../claude/invoke.js";
import { runApprovedAction } from "../daemon.js";
import { SAFE_CAP_NOTE, STALE_PULSE_GRACE_MS, runPulse, type RunnerDeps } from "./runner.js";
import {
  MOCK_CLAUDE,
  cleanupWorkspaces,
  fakeInvoke,
  makeWorkspace,
  recordingGh,
  reportResult,
  type Workspace,
} from "./test-helpers.js";

// Runner integration tests: REAL stores on temp SQLite files, the real
// mock-claude fixture (spawned as `node mock-claude.mjs`) for the end-to-end
// paths, and a recording fake GhRunner so nothing ever reaches GitHub.

const ENV_KEYS = ["MOCK_CLAUDE_MODE", "MOCK_CLAUDE_REPORT"] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  cleanupWorkspaces();
});

/** Point the mock-claude fixture at a report file inside the workspace. */
function useReport(ws: Workspace, report: unknown): void {
  const file = path.join(ws.dir, "report.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  process.env.MOCK_CLAUDE_MODE = "ok";
  process.env.MOCK_CLAUDE_REPORT = file;
}

const FULL_REPORT = {
  summary: "Checked issues and CI; one stale issue and one PR worth closing.",
  findings: [
    { title: "Issue #1 is stale", detail: "No activity in 30 days.", severity: "warning", playbook: "01-triage" },
    { title: "CI is green", severity: "info" },
  ],
  ticketOps: [
    { op: "create", title: "Chase issue #1", body: "Stale since July.", priority: "high", labels: ["triage"] },
  ],
  proposedActions: [
    {
      type: "gh.issue.comment",
      params: { number: 1, body: "Friendly ping from Pulse." },
      reason: "Nudge the stale issue.",
    },
    {
      type: "gh.pr.close",
      params: { number: 7, comment: "Superseded." },
      reason: "PR has been superseded.",
    },
  ],
};

// ---------------------------------------------------------------------------
// Happy path (real mock-claude subprocess)
// ---------------------------------------------------------------------------

describe("runPulse — happy path", () => {
  it(
    "runs end to end: findings persisted, ticket created, safe action executed, risky queued",
    async () => {
      const ws = makeWorkspace({ playbooks: { "01-triage.md": "# Triage\n\nDo the thing.\n" } });
      useReport(ws, FULL_REPORT);
      const gh = recordingGh({ stdout: "https://github.com/octo/demo/issues/1#issuecomment-1\n" });

      const result = await runPulse(ws.db, ws.config, "manual", { invoke: invokeClaude, gh: gh.gh });

      expect(result.status).toBe("success");
      const pulse = getPulse(ws.db, result.pulseId);
      expect(pulse?.status).toBe("success");
      expect(pulse?.trigger).toBe("manual");
      expect(pulse?.summary).toBe(FULL_REPORT.summary);
      expect(pulse?.finishedAt).not.toBeNull();
      expect(pulse?.error).toBeNull();
      // Invocation stats come from the mock's JSON envelope.
      expect(pulse?.numTurns).toBe(3);
      expect(pulse?.costUsd).toBeCloseTo(0.0123, 6);
      expect(pulse?.durationMs).toBeGreaterThanOrEqual(0);

      // Prompt and raw response are both archived.
      expect(pulse?.prompt).toContain("### 01-triage");
      expect(pulse?.prompt).toContain("octo/demo");
      expect(pulse?.rawResponse).toContain(FULL_REPORT.summary);

      // (7) findings
      const findings = listFindings(ws.db, { pulseId: result.pulseId });
      expect(findings).toHaveLength(2);
      const stale = findings.find((f) => f.title === "Issue #1 is stale");
      expect(stale?.severity).toBe("warning");
      expect(stale?.playbook).toBe("01-triage");

      // (8) ticket ops
      const tickets = listTickets(ws.db);
      expect(tickets).toHaveLength(1);
      expect(tickets[0]?.key).toBe("PL-1");
      expect(tickets[0]?.title).toBe("Chase issue #1");
      expect(tickets[0]?.priority).toBe("high");
      expect(tickets[0]?.labels).toEqual(["triage"]);
      expect(tickets[0]?.createdByPulseId).toBe(result.pulseId);
      expect(listTicketEvents(ws.db, tickets[0]!.id).map((e) => e.kind)).toEqual(["created"]);

      // (9) actions: safe executed via gh, risky queued for a human
      const actions = listActions(ws.db, { pulseId: result.pulseId });
      expect(actions).toHaveLength(2);
      const safe = actions.find((a) => a.type === "gh.issue.comment");
      expect(safe?.risk).toBe("safe");
      expect(safe?.status).toBe("executed");
      expect(safe?.result).toContain("issuecomment");
      expect(safe?.executedAt).not.toBeNull();
      const risky = actions.find((a) => a.type === "gh.pr.close");
      expect(risky?.risk).toBe("risky");
      expect(risky?.status).toBe("pending_approval");
      expect(risky?.executedAt).toBeNull();

      // gh was called exactly once, for the safe action only.
      expect(gh.calls).toEqual([
        ["issue", "comment", "1", "-R", "octo/demo", "--body", "Friendly ping from Pulse."],
      ]);
    },
    30_000,
  );

  it(
    "includes existing open tickets and the last pulse summary in the prompt it sends",
    async () => {
      const ws = makeWorkspace();
      createTicket(ws.db, { title: "Existing memory", body: "remember me", priority: "critical" });
      const invoke = fakeInvoke(reportResult({ summary: "ok" }));

      await runPulse(ws.db, ws.config, "schedule", { invoke: invoke.invoke, gh: recordingGh().gh });
      await runPulse(ws.db, ws.config, "schedule", { invoke: invoke.invoke, gh: recordingGh().gh });

      expect(invoke.prompts[0]).toContain("PL-1 — Existing memory");
      expect(invoke.prompts[0]).toContain("remember me");
      expect(invoke.prompts[1]).toContain("The previous pulse finished at");
      // The invoker gets the configured command/cwd/limits.
      expect(invoke.options[0]?.cwd).toBe(ws.config.repoPath);
      expect(invoke.options[0]?.command).toEqual(ws.config.claudeCommand);
      expect(invoke.options[0]?.maxTurns).toBe(ws.config.claude.maxTurns);
      expect(invoke.options[0]?.timeoutMs).toBe(ws.config.claude.timeoutMs);
    },
  );
});

// ---------------------------------------------------------------------------
// Failure paths
// ---------------------------------------------------------------------------

describe("runPulse — model/CLI failures", () => {
  it(
    "records a parse_error with the raw response and applies nothing",
    async () => {
      const ws = makeWorkspace();
      process.env.MOCK_CLAUDE_MODE = "bad-json";
      delete process.env.MOCK_CLAUDE_REPORT;
      const gh = recordingGh();

      const result = await runPulse(ws.db, ws.config, "manual", { invoke: invokeClaude, gh: gh.gh });

      expect(result.status).toBe("parse_error");
      const pulse = getPulse(ws.db, result.pulseId);
      expect(pulse?.status).toBe("parse_error");
      expect(pulse?.summary).toBeNull();
      expect(pulse?.rawResponse).toContain("plain text only");
      expect(pulse?.error).toMatch(/extraction failed|schema|JSON/i);
      expect(pulse?.finishedAt).not.toBeNull();
      expect(listActions(ws.db)).toEqual([]);
      expect(listFindings(ws.db)).toEqual([]);
      expect(listTickets(ws.db)).toEqual([]);
      expect(gh.calls).toEqual([]);
    },
    30_000,
  );

  it(
    "records a timeout when the CLI hangs past claude.timeoutMs",
    async () => {
      const ws = makeWorkspace({ config: { claude: { timeoutMs: 700 } } });
      process.env.MOCK_CLAUDE_MODE = "hang";
      delete process.env.MOCK_CLAUDE_REPORT;

      const result = await runPulse(ws.db, ws.config, "schedule", {
        invoke: invokeClaude,
        gh: recordingGh().gh,
      });

      expect(result.status).toBe("timeout");
      const pulse = getPulse(ws.db, result.pulseId);
      expect(pulse?.status).toBe("timeout");
      expect(pulse?.error).toContain("timeout:");
      expect(pulse?.error).toContain("700ms");
      expect(pulse?.durationMs).toBeGreaterThan(0);
      expect(pulse?.finishedAt).not.toBeNull();
    },
    30_000,
  );

  it("maps a non-timeout invoke failure to status error and keeps the detail", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke({
      ok: false,
      kind: "nonzero_exit",
      detail: "exit code 2; stderr tail: boom",
      durationMs: 42,
      raw: "some stdout",
    });

    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result.status).toBe("error");
    const pulse = getPulse(ws.db, result.pulseId);
    expect(pulse?.status).toBe("error");
    expect(pulse?.error).toBe("nonzero_exit: exit code 2; stderr tail: boom");
    expect(pulse?.durationMs).toBe(42);
    // Whatever came back is archived even on failure.
    expect(pulse?.rawResponse).toBe("some stdout");
  });

  it("maps an error_result envelope to status error", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke({
      ok: false,
      kind: "error_result",
      detail: "claude reported an error",
      durationMs: 7,
      raw: { is_error: true },
    });
    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });
    expect(result.status).toBe("error");
    expect(getPulse(ws.db, result.pulseId)?.rawResponse).toBe('{"is_error":true}');
  });

  it("never leaves a pulse running when something throws unexpectedly", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke(() => {
      throw new Error("kaboom from the invoker");
    });

    const result = await runPulse(ws.db, ws.config, "startup", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result.status).toBe("error");
    const pulse = getPulse(ws.db, result.pulseId);
    expect(pulse?.status).toBe("error");
    expect(pulse?.error).toContain("unexpected error:");
    expect(pulse?.error).toContain("kaboom from the invoker");
    expect(pulse?.finishedAt).not.toBeNull();
  });

  it("finishes as error when gathering the prompt throws, before any invoke", async () => {
    const ws = makeWorkspace();
    // A structurally broken config makes gatherPromptInput throw a TypeError
    // long before claude is ever spawned.
    const broken = { ...ws.config, limits: undefined as unknown as typeof ws.config.limits };
    const invoke = fakeInvoke(reportResult({ summary: "never reached" }));

    const result = await runPulse(ws.db, broken, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result.status).toBe("error");
    const pulse = getPulse(ws.db, result.pulseId);
    expect(pulse?.status).toBe("error");
    expect(pulse?.error).toContain("unexpected error:");
    expect(pulse?.finishedAt).not.toBeNull();
    expect(invoke.prompts).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Overlap guard
// ---------------------------------------------------------------------------

describe("runPulse — overlap guard", () => {
  it("skips when another pulse is already running and starts no new row", async () => {
    const ws = makeWorkspace();
    const running = createPulse(ws.db, "schedule");
    const invoke = fakeInvoke(reportResult({ summary: "should not run" }));

    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result).toEqual({ pulseId: running.id, status: "running" });
    expect(invoke.prompts).toEqual([]);
    expect(listPulses(ws.db)).toHaveLength(1);
  });

  it("a stale 'nothing is running' read on another connection cannot start a second pulse", async () => {
    // The claim decides under the write lock, not from whatever the caller
    // read earlier: another process reads "nothing running", a pulse starts,
    // and the late claim must still lose.
    const ws = makeWorkspace();
    const other = openDb(ws.config.dbPath);
    try {
      expect(getRunningPulse(other)).toBeUndefined(); // stale read
      const held = createPulse(ws.db, "manual");

      const invoke = fakeInvoke(reportResult({ summary: "should not run" }));
      const result = await runPulse(other, ws.config, "schedule", {
        invoke: invoke.invoke,
        gh: recordingGh().gh,
      });

      expect(result).toEqual({ pulseId: held.id, status: "running" });
      expect(invoke.prompts).toEqual([]);
      expect(listPulses(ws.db)).toHaveLength(1);
    } finally {
      closeDb(other);
    }
  });

  it("self-heals: an orphaned running row is expired by the claim and the pulse runs", async () => {
    // F1: a pulse orphaned by a hard kill (or Ctrl+C on `pulse once`) used to
    // block every later pulse until the daemon happened to restart. The claim
    // expires it in the same transaction that starts the new pulse.
    const ws = makeWorkspace();
    const orphanStart = new Date(
      Date.now() - (ws.config.claude.timeoutMs + STALE_PULSE_GRACE_MS + 60_000),
    ).toISOString();
    const orphan = createPulse(ws.db, "manual", () => orphanStart);

    const result = await runPulse(ws.db, ws.config, "schedule", {
      invoke: fakeInvoke(reportResult({ summary: "ran anyway" })).invoke,
      gh: recordingGh().gh,
    });

    expect(result.status).toBe("success");
    expect(result.pulseId).not.toBe(orphan.id);
    const recovered = getPulse(ws.db, orphan.id);
    expect(recovered?.status).toBe("error");
    expect(recovered?.error).toMatch(/stale/i);
    expect(getPulse(ws.db, result.pulseId)?.summary).toBe("ran anyway");
  });

  it("still respects a running row that is younger than the stale cutoff", async () => {
    const ws = makeWorkspace();
    const fresh = createPulse(ws.db, "manual");
    const invoke = fakeInvoke(reportResult({ summary: "should not run" }));

    const result = await runPulse(ws.db, ws.config, "schedule", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result).toEqual({ pulseId: fresh.id, status: "running" });
    expect(getPulse(ws.db, fresh.id)?.status).toBe("running");
    expect(invoke.prompts).toEqual([]);
  });
});

describe("runPulse — onPulseCreated hook", () => {
  it("fires once with the new pulse id, before the model is invoked", async () => {
    const ws = makeWorkspace();
    const seen: number[] = [];
    let promptsAtHookTime = -1;
    const invoke = fakeInvoke(reportResult({ summary: "hooked" }));

    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
      onPulseCreated: (pulseId) => {
        seen.push(pulseId);
        promptsAtHookTime = invoke.prompts.length;
      },
    });

    expect(seen).toEqual([result.pulseId]);
    expect(promptsAtHookTime).toBe(0);
    expect(getPulse(ws.db, result.pulseId)?.status).toBe("success");
  });

  it("does not fire when the claim is lost to an already-running pulse", async () => {
    const ws = makeWorkspace();
    createPulse(ws.db, "schedule");
    const seen: number[] = [];

    await runPulse(ws.db, ws.config, "manual", {
      invoke: fakeInvoke(reportResult({ summary: "should not run" })).invoke,
      gh: recordingGh().gh,
      onPulseCreated: (pulseId) => seen.push(pulseId),
    });

    expect(seen).toEqual([]);
  });

  it("a throwing hook still closes the pulse row", async () => {
    const ws = makeWorkspace();
    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: fakeInvoke(reportResult({ summary: "never" })).invoke,
      gh: recordingGh().gh,
      onPulseCreated: () => {
        throw new Error("hook exploded");
      },
    });

    expect(result.status).toBe("error");
    const row = getPulse(ws.db, result.pulseId);
    expect(row?.status).toBe("error");
    expect(row?.error).toContain("hook exploded");
    expect(row?.finishedAt).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Ticket operations
// ---------------------------------------------------------------------------

describe("runPulse — ticket operations", () => {
  it("applies create/update/close in order with events attributed to the pulse", async () => {
    const ws = makeWorkspace();
    const existing = createTicket(ws.db, { title: "Old ticket" });
    const invoke = fakeInvoke(
      reportResult({
        summary: "ticket housekeeping",
        ticketOps: [
          { op: "create", title: "Brand new", priority: "low" },
          { op: "update", key: existing.key, status: "in_progress", comment: "picked it up" },
          { op: "close", key: "PL-2", resolution: "done", comment: "the new one is done already" },
        ],
      }),
    );

    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result.status).toBe("success");
    const updated = getTicketByKey(ws.db, existing.key);
    expect(updated?.status).toBe("in_progress");
    expect(listTicketEvents(ws.db, existing.id).map((e) => e.kind)).toEqual([
      "created",
      "status_changed",
      "commented",
    ]);
    const created = getTicketByKey(ws.db, "PL-2");
    expect(created?.status).toBe("done");
    expect(created?.closedAt).not.toBeNull();
    const events = listTicketEvents(ws.db, created!.id);
    expect(events.map((e) => e.kind)).toEqual(["created", "commented", "closed"]);
    expect(events.every((e) => e.pulseId === result.pulseId)).toBe(true);
  });

  it("records a warning finding for an unknown ticket key and still succeeds", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke(
      reportResult({
        summary: "referenced a ghost",
        ticketOps: [
          { op: "update", key: "PL-999", status: "blocked", comment: "hmm" },
          { op: "close", key: "PL-998", resolution: "wont_do" },
          { op: "create", title: "still applied" },
        ],
      }),
    );

    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });

    expect(result.status).toBe("success");
    const findings = listFindings(ws.db, { pulseId: result.pulseId });
    expect(findings).toHaveLength(2);
    for (const finding of findings) {
      expect(finding.severity).toBe("warning");
      expect(finding.title).toContain("unknown ticket");
    }
    expect(findings.map((f) => f.ticketKey).sort()).toEqual(["PL-998", "PL-999"]);
    // Later ops still ran.
    expect(listTickets(ws.db).map((t) => t.title)).toEqual(["still applied"]);
  });
});

// ---------------------------------------------------------------------------
// Proposed actions
// ---------------------------------------------------------------------------

describe("runPulse — proposed actions", () => {
  it("skips unknown types and invalid params, storing why", async () => {
    const ws = makeWorkspace();
    const gh = recordingGh();
    const invoke = fakeInvoke(
      reportResult({
        summary: "bad proposals",
        proposedActions: [
          { type: "gh.repo.delete", params: { name: "everything" }, reason: "no" },
          { type: "gh.issue.comment", params: { number: -1 }, reason: "malformed" },
        ],
      }),
    );

    const result = await runPulse(ws.db, ws.config, "manual", { invoke: invoke.invoke, gh: gh.gh });

    expect(result.status).toBe("success");
    const actions = listActions(ws.db, { pulseId: result.pulseId });
    expect(actions.map((a) => a.status)).toEqual(["skipped", "skipped"]);
    expect(actions[0]?.error).toContain('Unknown action type "gh.repo.delete"');
    expect(actions[0]?.risk).toBe("risky"); // never auto-executable
    expect(actions[1]?.error).toContain("Invalid params for gh.issue.comment");
    expect(actions[0]?.params).toEqual({ name: "everything" });
    expect(gh.calls).toEqual([]);
  });

  it("marks a safe action failed (and continues) when gh exits non-zero", async () => {
    const ws = makeWorkspace();
    const gh = recordingGh((args) =>
      args[0] === "issue" ? { code: 1, stderr: "gh: issue not found" } : { stdout: "ok" },
    );
    const invoke = fakeInvoke(
      reportResult({
        summary: "one gh call fails",
        proposedActions: [
          { type: "gh.issue.comment", params: { number: 5, body: "hi" }, reason: "" },
          { type: "gh.pr.comment", params: { number: 6, body: "yo" }, reason: "" },
        ],
      }),
    );

    const result = await runPulse(ws.db, ws.config, "manual", { invoke: invoke.invoke, gh: gh.gh });

    expect(result.status).toBe("success");
    const actions = listActions(ws.db, { pulseId: result.pulseId });
    expect(actions[0]?.status).toBe("failed");
    expect(actions[0]?.error).toContain("gh exited with code 1");
    expect(actions[0]?.error).toContain("issue not found");
    expect(actions[1]?.status).toBe("executed");
    expect(gh.calls).toHaveLength(2);
  });

  it("marks the action failed instead of crashing when the gh runner throws", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke(
      reportResult({
        summary: "gh missing",
        proposedActions: [{ type: "gh.issue.comment", params: { number: 5, body: "hi" }, reason: "" }],
      }),
    );
    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: async () => {
        throw new Error("spawn gh ENOENT");
      },
    });

    expect(result.status).toBe("success");
    const action = listActions(ws.db, { pulseId: result.pulseId })[0];
    expect(action?.status).toBe("failed");
    expect(action?.error).toContain("ENOENT");
  });

  it(
    "demotes safe actions to pending_approval once the per-pulse cap is reached",
    async () => {
      const ws = makeWorkspace({ config: { limits: { maxSafeActionsPerPulse: 1 } } });
      useReport(ws, {
        summary: "three safe comments",
        proposedActions: [
          { type: "gh.issue.comment", params: { number: 1, body: "one" }, reason: "first" },
          { type: "gh.issue.comment", params: { number: 2, body: "two" }, reason: "second" },
          { type: "gh.issue.addLabels", params: { number: 3, labels: ["bug"] }, reason: "" },
        ],
      });
      const gh = recordingGh({ stdout: "done" });

      const result = await runPulse(ws.db, ws.config, "manual", {
        invoke: invokeClaude,
        gh: gh.gh,
      });

      expect(result.status).toBe("success");
      const actions = listActions(ws.db, { pulseId: result.pulseId });
      expect(actions.map((a) => a.status)).toEqual([
        "executed",
        "pending_approval",
        "pending_approval",
      ]);
      // Demoted rows keep their safe risk but carry the explanation.
      expect(actions[1]?.risk).toBe("safe");
      expect(actions[1]?.reason).toBe(`second ${SAFE_CAP_NOTE}`);
      expect(actions[2]?.reason).toBe(SAFE_CAP_NOTE); // empty reason -> note only
      expect(gh.calls).toHaveLength(1);
    },
    30_000,
  );

  it("demotes every safe action when the cap is zero", async () => {
    const ws = makeWorkspace({ config: { limits: { maxSafeActionsPerPulse: 0 } } });
    const gh = recordingGh();
    const invoke = fakeInvoke(
      reportResult({
        summary: "no budget",
        proposedActions: [{ type: "gh.issue.comment", params: { number: 1, body: "x" }, reason: "r" }],
      }),
    );
    const result = await runPulse(ws.db, ws.config, "manual", { invoke: invoke.invoke, gh: gh.gh });
    const actions = listActions(ws.db, { pulseId: result.pulseId });
    expect(actions[0]?.status).toBe("pending_approval");
    expect(actions[0]?.reason).toContain(SAFE_CAP_NOTE);
    expect(gh.calls).toEqual([]);
  });

  it("counts failed safe executions against the cap", async () => {
    const ws = makeWorkspace({ config: { limits: { maxSafeActionsPerPulse: 1 } } });
    const gh = recordingGh({ code: 1, stderr: "nope" });
    const invoke = fakeInvoke(
      reportResult({
        summary: "failures still cost budget",
        proposedActions: [
          { type: "gh.issue.comment", params: { number: 1, body: "one" }, reason: "" },
          { type: "gh.issue.comment", params: { number: 2, body: "two" }, reason: "" },
        ],
      }),
    );
    const result = await runPulse(ws.db, ws.config, "manual", { invoke: invoke.invoke, gh: gh.gh });
    const actions = listActions(ws.db, { pulseId: result.pulseId });
    expect(actions.map((a) => a.status)).toEqual(["failed", "pending_approval"]);
    expect(gh.calls).toHaveLength(1);
  });

  it("stores the schema-parsed params (defaults applied) rather than the raw proposal", async () => {
    const ws = makeWorkspace();
    const invoke = fakeInvoke(
      reportResult({
        summary: "defaults",
        proposedActions: [
          { type: "gh.issue.create", params: { title: "New issue" }, reason: "risky one" },
        ],
      }),
    );
    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });
    const action = listActions(ws.db, { pulseId: result.pulseId })[0];
    expect(action?.status).toBe("pending_approval");
    expect(action?.params).toEqual({ title: "New issue", body: "", labels: [] });
  });
});

// ---------------------------------------------------------------------------
// Approval flow (the daemon's helper, driven by hand)
// ---------------------------------------------------------------------------

describe("approval flow", () => {
  async function queueRiskyAction(ws: Workspace): Promise<number> {
    const invoke = fakeInvoke(
      reportResult({
        summary: "queue a risky action",
        proposedActions: [
          {
            type: "gh.issue.close",
            params: { number: 9, reason: "not_planned", comment: "stale" },
            reason: "cleanup",
          },
        ],
      }),
    );
    const result = await runPulse(ws.db, ws.config, "manual", {
      invoke: invoke.invoke,
      gh: recordingGh().gh,
    });
    const action = listActions(ws.db, { pulseId: result.pulseId })[0];
    expect(action?.status).toBe("pending_approval");
    return action!.id;
  }

  it("executes an approved action exactly once and records the gh argv", async () => {
    const ws = makeWorkspace();
    const id = await queueRiskyAction(ws);
    const gh = recordingGh({ stdout: "https://github.com/octo/demo/issues/9\n" });
    const ctx = { gh: gh.gh, repo: { owner: "octo", name: "demo" } };

    expect(decideAction(ws.db, id, "approved")).toBe(true);
    const outcome = await runApprovedAction(ws.db, getAction(ws.db, id)!, ctx);

    expect(outcome).toBe("executed");
    const action = getAction(ws.db, id);
    expect(action?.status).toBe("executed");
    expect(action?.decidedAt).not.toBeNull();
    expect(action?.executedAt).not.toBeNull();
    expect(action?.result).toContain("issues/9");
    expect(gh.calls).toEqual([
      ["issue", "close", "9", "-R", "octo/demo", "--comment", "stale", "--reason", "not planned"],
    ]);

    // A second attempt cannot re-run it: the claim guard refuses.
    const again = await runApprovedAction(ws.db, action!, ctx);
    expect(again).toBe("skipped");
    expect(gh.calls).toHaveLength(1);
  });

  it("marks an approved action failed when gh fails, without throwing", async () => {
    const ws = makeWorkspace();
    const id = await queueRiskyAction(ws);
    const gh = recordingGh({ code: 1, stderr: "HTTP 404" });
    decideAction(ws.db, id, "approved");

    const outcome = await runApprovedAction(ws.db, getAction(ws.db, id)!, {
      gh: gh.gh,
      repo: { owner: "octo", name: "demo" },
    });

    expect(outcome).toBe("failed");
    expect(getAction(ws.db, id)?.status).toBe("failed");
    expect(getAction(ws.db, id)?.error).toContain("HTTP 404");
  });

  it("leaves a rejected action rejected and never calls gh", async () => {
    const ws = makeWorkspace();
    const id = await queueRiskyAction(ws);
    const gh = recordingGh();

    expect(decideAction(ws.db, id, "rejected")).toBe(true);
    const outcome = await runApprovedAction(ws.db, getAction(ws.db, id)!, {
      gh: gh.gh,
      repo: { owner: "octo", name: "demo" },
    });

    expect(outcome).toBe("skipped");
    expect(getAction(ws.db, id)?.status).toBe("rejected");
    expect(gh.calls).toEqual([]);
    // And it can no longer be approved after the fact.
    expect(decideAction(ws.db, id, "approved")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Deps plumbing
// ---------------------------------------------------------------------------

describe("runPulse — injected clock", () => {
  it("uses deps.now for every timestamp it writes", async () => {
    const ws = makeWorkspace();
    const stamps = ["2026-01-01T00:00:00.000Z", "2026-01-01T00:10:00.000Z"];
    let i = 0;
    const deps: RunnerDeps = {
      invoke: fakeInvoke(
        reportResult({ summary: "clock test", ticketOps: [{ op: "create", title: "t" }] }),
      ).invoke,
      gh: recordingGh().gh,
      now: () => stamps[Math.min(i++, stamps.length - 1)] as string,
    };

    const result = await runPulse(ws.db, ws.config, "manual", deps);
    const pulse = getPulse(ws.db, result.pulseId);
    expect(pulse?.startedAt).toBe(stamps[0]);
    expect(pulse?.finishedAt).toBe(stamps[1]);
    expect(getTicketByKey(ws.db, "PL-1")?.createdAt).toBe(stamps[1]);
  });
});

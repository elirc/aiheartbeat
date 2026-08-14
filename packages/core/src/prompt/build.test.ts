import { describe, expect, it } from "vitest";
import { ACTION_DEFS, PulseReportSchema, type LoadedConfig, type TicketRow } from "@pulse/shared";
import { buildPulsePrompt, type PromptInput } from "./build.js";
import { extractJsonObject, parsePulseReport } from "./parse.js";

const DEFAULT_LIMITS: LoadedConfig["limits"] = {
  maxOpenTicketsInPrompt: 30,
  maxClosedTicketsInPrompt: 10,
  maxTicketBodyChars: 500,
  maxPlaybookChars: 24_000,
  maxSafeActionsPerPulse: 10,
};

function makeTicket(overrides: Partial<TicketRow> = {}): TicketRow {
  const id = overrides.id ?? 1;
  return {
    id,
    key: `PL-${id}`,
    title: `Ticket ${id}`,
    body: "",
    status: "open",
    priority: "medium",
    labels: [],
    createdByPulseId: null,
    createdAt: "2026-08-13T00:00:00.000Z",
    updatedAt: "2026-08-13T00:00:00.000Z",
    closedAt: null,
    ...overrides,
  };
}

function makeInput(overrides: Partial<PromptInput> = {}): PromptInput {
  return {
    repo: { owner: "acme", name: "rocket" },
    nowIso: "2026-08-13T12:00:00.000Z",
    openTickets: [],
    recentlyClosed: [],
    playbooks: [],
    limits: { ...DEFAULT_LIMITS },
    ...overrides,
  };
}

describe("buildPulsePrompt: preamble", () => {
  it("names Pulse, the repo, and the caretaker role", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("You are Pulse, the autonomous caretaker of the GitHub repository acme/rocket.");
  });

  it("includes the injected timestamp verbatim", () => {
    const prompt = buildPulsePrompt(makeInput({ nowIso: "2031-01-02T03:04:05.678Z" }));
    expect(prompt).toContain("2031-01-02T03:04:05.678Z");
  });

  it("states read-only investigation, never-modify, and propose/orchestrator-executes", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("READ-ONLY");
    expect(prompt).toContain("NEVER modify anything");
    expect(prompt).toContain("You PROPOSE actions");
    expect(prompt).toContain("the orchestrator executes them");
  });
});

describe("buildPulsePrompt: section order", () => {
  it("renders all sections in the mandated order", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [makeTicket()],
        recentlyClosed: [makeTicket({ id: 2, status: "done" })],
        lastPulse: { summary: "all quiet", finishedAt: "2026-08-13T11:00:00.000Z", status: "success" },
        playbooks: [{ name: "ci-failures", content: "check the runs" }],
      }),
    );
    const indices = [
      prompt.indexOf("You are Pulse"),
      prompt.indexOf("## Ticket memory"),
      prompt.indexOf("## Last pulse"),
      prompt.indexOf("## Playbooks"),
      prompt.indexOf("## Action catalog"),
      prompt.indexOf("## Output format"),
    ];
    for (const idx of indices) expect(idx).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < indices.length; i++) {
      expect(indices[i]!).toBeGreaterThan(indices[i - 1]!);
    }
  });
});

describe("buildPulsePrompt: ticket memory", () => {
  it("renders key, status, priority, labels, title, and body for open tickets", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [
          makeTicket({
            id: 7,
            title: "Fix flaky auth test",
            body: "Fails one run in five on CI.",
            status: "in_progress",
            priority: "high",
            labels: ["ci", "flaky"],
          }),
        ],
      }),
    );
    expect(prompt).toContain("#### PL-7 — Fix flaky auth test");
    expect(prompt).toContain("status: in_progress | priority: high | labels: ci, flaky");
    expect(prompt).toContain("Fails one run in five on CI.");
  });

  it("marks empty bodies and empty label lists", () => {
    const prompt = buildPulsePrompt(makeInput({ openTickets: [makeTicket({ id: 3 })] }));
    expect(prompt).toContain("labels: (none)");
    expect(prompt).toContain("(no body)");
  });

  it("truncates ticket bodies at maxTicketBodyChars with an explicit marker", () => {
    const body = "a".repeat(600);
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [makeTicket({ id: 1, body })],
        limits: { ...DEFAULT_LIMITS, maxTicketBodyChars: 500 },
      }),
    );
    expect(prompt).toContain("a".repeat(500));
    expect(prompt).not.toContain("a".repeat(501));
    expect(prompt).toContain("[... body truncated: showing 500 of 600 chars]");
  });

  it("does not truncate bodies at exactly the cap", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [makeTicket({ id: 1, body: "b".repeat(500) })],
        limits: { ...DEFAULT_LIMITS, maxTicketBodyChars: 500 },
      }),
    );
    expect(prompt).toContain("b".repeat(500));
    expect(prompt).not.toContain("body truncated");
  });

  it("caps open tickets at maxOpenTicketsInPrompt with an explicit not-shown line", () => {
    const tickets = [1, 2, 3, 4, 5].map((id) => makeTicket({ id }));
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: tickets,
        limits: { ...DEFAULT_LIMITS, maxOpenTicketsInPrompt: 3 },
      }),
    );
    expect(prompt).toContain("#### PL-1");
    expect(prompt).toContain("#### PL-2");
    expect(prompt).toContain("#### PL-3");
    expect(prompt).not.toContain("#### PL-4");
    expect(prompt).not.toContain("#### PL-5");
    expect(prompt).toContain("(2 more open tickets not shown)");
  });

  it("pluralizes the not-shown counts correctly for a single hidden ticket", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [makeTicket({ id: 1 }), makeTicket({ id: 2 })],
        recentlyClosed: [makeTicket({ id: 3, status: "done" }), makeTicket({ id: 4, status: "done" })],
        limits: { ...DEFAULT_LIMITS, maxOpenTicketsInPrompt: 1, maxClosedTicketsInPrompt: 1 },
      }),
    );
    expect(prompt).toContain("(1 more open ticket not shown)");
    expect(prompt).toContain("(1 more closed ticket not shown)");
    expect(prompt).not.toContain("1 more open tickets");
    expect(prompt).not.toContain("1 more closed tickets");
  });

  it("emits no not-shown line when open tickets fit the cap", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [makeTicket({ id: 1 }), makeTicket({ id: 2 })],
        limits: { ...DEFAULT_LIMITS, maxOpenTicketsInPrompt: 2 },
      }),
    );
    expect(prompt).not.toContain("more open tickets not shown");
  });

  it("renders recently closed tickets as key + title", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        recentlyClosed: [makeTicket({ id: 9, title: "Old bug", status: "done" })],
      }),
    );
    expect(prompt).toContain("- PL-9: Old bug");
  });

  it("caps closed tickets at maxClosedTicketsInPrompt with a not-shown line", () => {
    const closed = [10, 11, 12, 13].map((id) => makeTicket({ id, status: "done" }));
    const prompt = buildPulsePrompt(
      makeInput({
        recentlyClosed: closed,
        limits: { ...DEFAULT_LIMITS, maxClosedTicketsInPrompt: 2 },
      }),
    );
    expect(prompt).toContain("- PL-10:");
    expect(prompt).toContain("- PL-11:");
    expect(prompt).not.toContain("- PL-12:");
    expect(prompt).not.toContain("- PL-13:");
    expect(prompt).toContain("(2 more closed tickets not shown)");
  });

  it("uses totalOpenTickets for the hidden count when the array was already capped by the query", () => {
    // The gatherer queries with LIMIT = cap, so array length can never reveal
    // the backlog — without the true total the model believes it sees
    // everything and re-files duplicates of tickets it was never shown.
    const shown = Array.from({ length: 30 }, (_, i) => makeTicket({ id: i + 1 }));
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: shown,
        totalOpenTickets: 45,
        limits: { ...DEFAULT_LIMITS, maxOpenTicketsInPrompt: 30 },
      }),
    );
    expect(prompt).toContain("#### PL-30");
    expect(prompt).toContain("(15 more open tickets not shown)");
  });

  it("uses totalClosedTickets for the closed hidden count, including a single one", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        recentlyClosed: [makeTicket({ id: 1, status: "done" })],
        totalClosedTickets: 2,
        limits: { ...DEFAULT_LIMITS, maxClosedTicketsInPrompt: 1 },
      }),
    );
    expect(prompt).toContain("- PL-1:");
    expect(prompt).toContain("(1 more closed ticket not shown)");
  });

  it("reports hidden closed tickets from the total even when the closed cap is 0 (nothing queried)", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        recentlyClosed: [],
        totalClosedTickets: 7,
        limits: { ...DEFAULT_LIMITS, maxClosedTicketsInPrompt: 0 },
      }),
    );
    expect(prompt).not.toContain("No recently closed tickets.");
    expect(prompt).toContain("(7 more closed tickets not shown)");
  });

  it("emits no hidden-count line when the totals equal what is shown", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [makeTicket({ id: 1 }), makeTicket({ id: 2 })],
        recentlyClosed: [makeTicket({ id: 3, status: "done" })],
        totalOpenTickets: 2,
        totalClosedTickets: 1,
      }),
    );
    expect(prompt).not.toContain("not shown");
  });

  it("says 'No open tickets.' when the total is zero, and never a negative hidden count", () => {
    const prompt = buildPulsePrompt(
      makeInput({ totalOpenTickets: 0, totalClosedTickets: 0 }),
    );
    expect(prompt).toContain("No open tickets.");
    expect(prompt).toContain("No recently closed tickets.");
    // A total lower than what is shown (concurrent close between queries)
    // must not produce "(-1 more ...)".
    const racy = buildPulsePrompt(
      makeInput({ openTickets: [makeTicket({ id: 1 }), makeTicket({ id: 2 })], totalOpenTickets: 1 }),
    );
    expect(racy).not.toContain("not shown");
    expect(racy).not.toContain("-1 more");
  });

  it("handles maxClosedTicketsInPrompt of 0 (all hidden, count still reported)", () => {
    const closed = [1, 2, 3].map((id) => makeTicket({ id, status: "wont_do" }));
    const prompt = buildPulsePrompt(
      makeInput({
        recentlyClosed: closed,
        limits: { ...DEFAULT_LIMITS, maxClosedTicketsInPrompt: 0 },
      }),
    );
    expect(prompt).not.toContain("- PL-1:");
    expect(prompt).toContain("(3 more closed tickets not shown)");
  });

  it("renders explicit empty states", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("No open tickets.");
    expect(prompt).toContain("No recently closed tickets.");
  });
});

describe("buildPulsePrompt: last pulse", () => {
  it("shows the previous pulse summary with its timestamp and status", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        lastPulse: {
          summary: "Investigated 2 PRs, no issues.",
          finishedAt: "2026-08-13T11:00:00.000Z",
          status: "success",
        },
      }),
    );
    expect(prompt).toContain(
      'The previous pulse finished at 2026-08-13T11:00:00.000Z with status "success".',
    );
    expect(prompt).toContain("Investigated 2 PRs, no issues.");
  });

  it("states explicitly when this is the first pulse", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("This is the first pulse — there is no previous pulse to summarize.");
    expect(prompt).not.toContain("The previous pulse finished at");
  });
});

describe("buildPulsePrompt: playbooks", () => {
  it("renders each playbook name and full content when under budget", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        playbooks: [
          { name: "ci-failures", content: "Check the last 5 workflow runs." },
          { name: "stale-prs", content: "Flag PRs idle for 14 days." },
        ],
      }),
    );
    expect(prompt).toContain("### ci-failures");
    expect(prompt).toContain("Check the last 5 workflow runs.");
    expect(prompt).toContain("### stale-prs");
    expect(prompt).toContain("Flag PRs idle for 14 days.");
    expect(prompt).not.toContain("playbook truncated");
    expect(prompt).not.toContain("playbook omitted");
  });

  it("enforces the total maxPlaybookChars budget across playbooks with notes", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        playbooks: [
          { name: "first", content: "A".repeat(100) },
          { name: "second", content: "B".repeat(100) },
          { name: "third", content: "C".repeat(10) },
        ],
        limits: { ...DEFAULT_LIMITS, maxPlaybookChars: 150 },
      }),
    );
    // first fits fully
    expect(prompt).toContain("A".repeat(100));
    // second is cut at the remaining 50 chars
    expect(prompt).toContain("B".repeat(50));
    expect(prompt).not.toContain("B".repeat(51));
    expect(prompt).toContain(
      "[... playbook truncated: showing 50 of 100 chars — total playbook character budget (150) reached]",
    );
    // third is named but omitted
    expect(prompt).toContain("### third");
    expect(prompt).not.toContain("C".repeat(10));
    expect(prompt).toContain(
      "[playbook omitted: total playbook character budget (150) exhausted]",
    );
  });

  it("renders an explicit empty state when no playbooks exist", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("No playbooks configured.");
  });
});

describe("buildPulsePrompt: action catalog", () => {
  it("lists every ACTION_DEF with type, risk marking, title, and description", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(ACTION_DEFS.length).toBeGreaterThan(0);
    for (const def of ACTION_DEFS) {
      const riskNote =
        def.risk === "safe" ? "safe (executed automatically)" : "risky (requires human approval)";
      expect(prompt).toContain(`### ${def.type} — ${riskNote}`);
      expect(prompt).toContain(def.description);
    }
  });

  it("marks safe and risky defs distinctly", () => {
    const prompt = buildPulsePrompt(makeInput());
    const safeCount = (prompt.match(/— safe \(executed automatically\)/g) ?? []).length;
    const riskyCount = (prompt.match(/— risky \(requires human approval\)/g) ?? []).length;
    expect(safeCount).toBe(ACTION_DEFS.filter((d) => d.risk === "safe").length);
    expect(riskyCount).toBe(ACTION_DEFS.filter((d) => d.risk === "risky").length);
  });

  it("renders readable param shapes derived from the zod schemas", () => {
    const prompt = buildPulsePrompt(makeInput());
    // gh.issue.comment: both params required
    expect(prompt).toContain("params: { number: positive integer, body: string }");
    // gh.issue.create: defaults surfaced, optional markers on defaulted fields
    expect(prompt).toContain(
      'params: { title: string, body?: string (default ""), labels?: string[] (default []) }',
    );
    // gh.issue.close: enum values spelled out
    expect(prompt).toContain('"completed" | "not_planned"');
    // gh.issue.addLabels: array of strings
    expect(prompt).toContain("params: { number: positive integer, labels: string[] }");
  });
});

describe("buildPulsePrompt: output instructions", () => {
  it("demands exactly one JSON object as the final message", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("FINAL message must be EXACTLY one JSON object");
    expect(prompt).toContain("PulseReport");
  });

  it("spells out every report field and its enums", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain('"summary"');
    expect(prompt).toContain('"findings"');
    expect(prompt).toContain('"ticketOps"');
    expect(prompt).toContain('"proposedActions"');
    expect(prompt).toContain('"info" | "warning" | "critical"');
    expect(prompt).toContain('"low" | "medium" | "high" | "critical"');
    expect(prompt).toContain('"open" | "in_progress" | "blocked"');
    expect(prompt).toContain('"done" | "wont_do"');
    expect(prompt).toContain('"op": "create"');
    expect(prompt).toContain('"op": "update"');
    expect(prompt).toContain('"op": "close"');
    expect(prompt).toContain('Ticket keys look like "PL-12"');
  });

  it("embeds exactly one ```json fenced example", () => {
    const prompt = buildPulsePrompt(makeInput());
    const fences = prompt.match(/```json/g) ?? [];
    expect(fences).toHaveLength(1);
  });

  it("embeds an example that extracts and validates against PulseReportSchema", () => {
    const prompt = buildPulsePrompt(makeInput());
    const extracted = extractJsonObject(prompt);
    expect(extracted).toBeDefined();
    const parsed: unknown = JSON.parse(extracted!);
    const result = PulseReportSchema.safeParse(parsed);
    expect(result.success).toBe(true);
    if (result.success) {
      // the example proposes only whitelisted action types
      const knownTypes = new Set(ACTION_DEFS.map((d) => d.type));
      for (const action of result.data.proposedActions) {
        expect(knownTypes.has(action.type)).toBe(true);
      }
      expect(result.data.ticketOps.length).toBeGreaterThan(0);
      expect(result.data.findings.length).toBeGreaterThan(0);
    }
  });
});

describe("buildPulsePrompt: round trip through the parser", () => {
  it("the embedded example survives parsePulseReport (build and parse agree)", () => {
    const prompt = buildPulsePrompt(makeInput());
    const result = parsePulseReport(prompt);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.summary.length).toBeGreaterThan(0);
      expect(result.report.ticketOps.map((op) => op.op)).toEqual(["create", "update", "close"]);
      expect(result.report.findings[0]?.severity).toBe("warning");
    }
  });

  it("the example's ticket keys match the documented PL-<n> shape", () => {
    const result = parsePulseReport(buildPulsePrompt(makeInput()));
    expect(result.ok).toBe(true);
    if (result.ok) {
      for (const op of result.report.ticketOps) {
        if (op.op !== "create") expect(op.key).toMatch(/^PL-\d+$/);
      }
      for (const finding of result.report.findings) {
        if (finding.ticket !== undefined) expect(finding.ticket).toMatch(/^PL-\d+$/);
      }
    }
  });

  it("the example's proposed action params validate against their ActionDef schema", () => {
    const result = parsePulseReport(buildPulsePrompt(makeInput()));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.proposedActions.length).toBeGreaterThan(0);
      for (const action of result.report.proposedActions) {
        const def = ACTION_DEFS.find((d) => d.type === action.type);
        expect(def, `example proposes unknown action type ${action.type}`).toBeDefined();
        expect(def!.params.safeParse(action.params).success).toBe(true);
      }
    }
  });
});

describe("buildPulsePrompt: edge cases", () => {
  it("preserves multi-line ticket bodies", () => {
    const prompt = buildPulsePrompt(
      makeInput({ openTickets: [makeTicket({ id: 4, body: "line one\nline two\nline three" })] }),
    );
    expect(prompt).toContain("line one\nline two\nline three");
  });

  it("combines a ticket cap and body truncation in one render", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        openTickets: [
          makeTicket({ id: 1, body: "z".repeat(50) }),
          makeTicket({ id: 2 }),
          makeTicket({ id: 3 }),
        ],
        limits: { ...DEFAULT_LIMITS, maxOpenTicketsInPrompt: 1, maxTicketBodyChars: 10 },
      }),
    );
    expect(prompt).toContain("[... body truncated: showing 10 of 50 chars]");
    expect(prompt).toContain("(2 more open tickets not shown)");
    expect(prompt).not.toContain("#### PL-2");
  });

  it("mentions the read-only investigation tools (gh, git, reading files)", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain("`gh`");
    expect(prompt).toContain("`git`");
    expect(prompt).toContain("reading files");
  });

  it("does not truncate a playbook that exactly fills the budget", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        playbooks: [{ name: "exact", content: "E".repeat(80) }],
        limits: { ...DEFAULT_LIMITS, maxPlaybookChars: 80 },
      }),
    );
    expect(prompt).toContain("E".repeat(80));
    expect(prompt).not.toContain("playbook truncated");
    expect(prompt).not.toContain("playbook omitted");
  });

  it("names every playbook even when the budget is exhausted immediately", () => {
    const prompt = buildPulsePrompt(
      makeInput({
        playbooks: [
          { name: "one", content: "1".repeat(10) },
          { name: "two", content: "2".repeat(10) },
        ],
        limits: { ...DEFAULT_LIMITS, maxPlaybookChars: 1 },
      }),
    );
    expect(prompt).toContain("### one");
    expect(prompt).toContain("### two");
    expect(prompt).toContain("playbook omitted");
  });

  it("renders a params line for every action def", () => {
    const prompt = buildPulsePrompt(makeInput());
    const paramLines = (prompt.match(/^params: \{/gm) ?? []).length;
    expect(paramLines).toBe(ACTION_DEFS.length);
  });

  it("surfaces optional params and enum defaults for gh.issue.close", () => {
    const prompt = buildPulsePrompt(makeInput());
    expect(prompt).toContain(
      'params: { number: positive integer, reason?: "completed" | "not_planned" (default "completed"), comment?: string }',
    );
  });

  it("survives a repo whose name contains regex-ish characters", () => {
    const prompt = buildPulsePrompt(makeInput({ repo: { owner: "o.rg", name: "re+po" } }));
    expect(prompt).toContain("o.rg/re+po");
  });
});

describe("buildPulsePrompt: determinism", () => {
  it("produces byte-identical output for the same input", () => {
    const input = makeInput({
      openTickets: [makeTicket({ id: 1, body: "x".repeat(600), labels: ["a", "b"] })],
      recentlyClosed: [makeTicket({ id: 2, status: "done" })],
      lastPulse: { summary: "s", finishedAt: "2026-08-13T11:00:00.000Z", status: "success" },
      playbooks: [{ name: "p", content: "c".repeat(30_000) }],
    });
    const first = buildPulsePrompt(input);
    const second = buildPulsePrompt(structuredClone(input));
    expect(second).toBe(first);
  });

  it("only varies with the injected nowIso, not wall-clock time", () => {
    const a = buildPulsePrompt(makeInput({ nowIso: "2026-01-01T00:00:00.000Z" }));
    const b = buildPulsePrompt(makeInput({ nowIso: "2026-01-01T00:00:00.000Z" }));
    const c = buildPulsePrompt(makeInput({ nowIso: "2027-01-01T00:00:00.000Z" }));
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(c).toContain("2027-01-01T00:00:00.000Z");
  });
});

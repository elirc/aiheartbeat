import { z } from "zod";
import { ACTION_DEFS, type ActionDef, type LoadedConfig, type TicketRow } from "@pulse/shared";

// Builds the prompt sent to Claude Code for one pulse. Pure and deterministic:
// the same PromptInput always yields the same string (the timestamp comes from
// input.nowIso — no Date.now() in here).

export interface PromptInput {
  repo: { owner: string; name: string };
  nowIso: string;
  openTickets: TicketRow[];
  recentlyClosed: TicketRow[];
  lastPulse?: { summary: string; finishedAt: string; status: string };
  playbooks: { name: string; content: string }[];
  limits: LoadedConfig["limits"];
  /**
   * True number of open tickets in the store, which may exceed
   * `openTickets.length` because the gatherer already queries with the prompt
   * cap as its LIMIT. Supplying it lets the prompt tell the model how much of
   * its memory is hidden (otherwise it silently re-files duplicates of tickets
   * it cannot see). Absent → fall back to the length of the arrays.
   */
  totalOpenTickets?: number;
  /** Same for closed tickets; also covers maxClosedTicketsInPrompt = 0. */
  totalClosedTickets?: number;
}

export function buildPulsePrompt(input: PromptInput): string {
  return [
    renderPreamble(input),
    renderTicketMemory(input),
    renderLastPulse(input),
    renderPlaybooks(input),
    renderActionCatalog(),
    renderOutputInstructions(),
  ].join("\n\n");
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function renderPreamble(input: PromptInput): string {
  const repoFull = `${input.repo.owner}/${input.repo.name}`;
  return [
    `You are Pulse, the autonomous caretaker of the GitHub repository ${repoFull}.`,
    `The current time is ${input.nowIso}.`,
    "",
    "Rules of engagement:",
    "- Investigate READ-ONLY. You may inspect the repository with `gh` (issues, pull requests, CI runs), `git` (log, diff, show) and by reading files.",
    "- NEVER modify anything. Do not push, commit, edit, close, comment, label, or change any state yourself — you have no write access and must not attempt any side effect.",
    "- You PROPOSE actions in your final report; the orchestrator executes them. Safe actions run automatically; risky actions are queued for human approval.",
    "- Maintain your ticket memory (below) through ticketOps in your final report: it is your only long-term memory between pulses.",
  ].join("\n");
}

/**
 * How many tickets exist beyond the ones rendered. Prefers the caller-supplied
 * true total (the gatherer queries with LIMIT = cap, so the array alone can
 * never reveal a backlog); falls back to array arithmetic when absent.
 */
function hiddenCount(total: number | undefined, arrayLength: number, shownLength: number): number {
  return Math.max(0, (total ?? arrayLength) - shownLength);
}

function renderTicketMemory(input: PromptInput): string {
  const lines: string[] = ["## Ticket memory", "", "### Open tickets", ""];

  const openShown = input.openTickets.slice(0, input.limits.maxOpenTicketsInPrompt);
  const openHidden = hiddenCount(
    input.totalOpenTickets,
    input.openTickets.length,
    openShown.length,
  );
  if (openShown.length === 0 && openHidden === 0) {
    lines.push("No open tickets.");
  } else {
    for (const ticket of openShown) {
      lines.push(renderOpenTicket(ticket, input.limits.maxTicketBodyChars), "");
    }
    if (openHidden > 0) {
      lines.push(`(${openHidden} more open ${plural(openHidden, "ticket")} not shown)`);
    } else {
      lines.pop(); // drop trailing blank line
    }
  }

  lines.push("", "### Recently closed tickets", "");
  const closedShown = input.recentlyClosed.slice(0, input.limits.maxClosedTicketsInPrompt);
  const closedHidden = hiddenCount(
    input.totalClosedTickets,
    input.recentlyClosed.length,
    closedShown.length,
  );
  if (closedShown.length === 0 && closedHidden === 0) {
    lines.push("No recently closed tickets.");
  } else {
    for (const ticket of closedShown) {
      lines.push(`- ${ticket.key}: ${ticket.title}`);
    }
    if (closedHidden > 0) {
      lines.push(`(${closedHidden} more closed ${plural(closedHidden, "ticket")} not shown)`);
    }
  }

  return lines.join("\n");
}

function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}

function renderOpenTicket(ticket: TicketRow, maxBodyChars: number): string {
  const labels = ticket.labels.length > 0 ? ticket.labels.join(", ") : "(none)";
  const lines = [
    `#### ${ticket.key} — ${ticket.title}`,
    `status: ${ticket.status} | priority: ${ticket.priority} | labels: ${labels}`,
  ];
  if (ticket.body.length === 0) {
    lines.push("(no body)");
  } else if (ticket.body.length <= maxBodyChars) {
    lines.push(ticket.body);
  } else {
    lines.push(
      ticket.body.slice(0, maxBodyChars),
      `[... body truncated: showing ${maxBodyChars} of ${ticket.body.length} chars]`,
    );
  }
  return lines.join("\n");
}

function renderLastPulse(input: PromptInput): string {
  const lines = ["## Last pulse", ""];
  if (input.lastPulse) {
    lines.push(
      `The previous pulse finished at ${input.lastPulse.finishedAt} with status "${input.lastPulse.status}". Its summary:`,
      "",
      input.lastPulse.summary,
    );
  } else {
    lines.push("This is the first pulse — there is no previous pulse to summarize.");
  }
  return lines.join("\n");
}

function renderPlaybooks(input: PromptInput): string {
  const lines = ["## Playbooks", ""];
  if (input.playbooks.length === 0) {
    lines.push("No playbooks configured.");
    return lines.join("\n");
  }
  lines.push(
    "Standing instructions for recurring situations. When a playbook guided a finding, reference its name in the finding's \"playbook\" field.",
    "",
  );
  let remaining = input.limits.maxPlaybookChars;
  for (const playbook of input.playbooks) {
    lines.push(`### ${playbook.name}`, "");
    if (remaining <= 0) {
      lines.push(
        `[playbook omitted: total playbook character budget (${input.limits.maxPlaybookChars}) exhausted]`,
        "",
      );
      continue;
    }
    if (playbook.content.length <= remaining) {
      lines.push(playbook.content, "");
      remaining -= playbook.content.length;
    } else {
      lines.push(
        playbook.content.slice(0, remaining),
        `[... playbook truncated: showing ${remaining} of ${playbook.content.length} chars — total playbook character budget (${input.limits.maxPlaybookChars}) reached]`,
        "",
      );
      remaining = 0;
    }
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}

function renderActionCatalog(): string {
  const lines = [
    "## Action catalog",
    "",
    'Propose actions ONLY from this catalog, via "proposedActions" in your final report. Actions marked safe are executed automatically by the orchestrator; actions marked risky are queued for human approval before execution. "params" must match the given shape exactly.',
    "",
  ];
  for (const def of ACTION_DEFS) {
    lines.push(renderActionDef(def), "");
  }
  lines.pop();
  return lines.join("\n");
}

function renderActionDef(def: ActionDef): string {
  const riskNote =
    def.risk === "safe" ? "safe (executed automatically)" : "risky (requires human approval)";
  return [
    `### ${def.type} — ${riskNote}`,
    `${def.title}: ${def.description}`,
    `params: ${renderParamShape(def.params)}`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Param-shape rendering (derived from the zod schemas via z.toJSONSchema)
// ---------------------------------------------------------------------------

interface JsonSchemaLike {
  type?: string;
  properties?: Record<string, JsonSchemaLike>;
  required?: string[];
  enum?: unknown[];
  items?: JsonSchemaLike;
  default?: unknown;
  exclusiveMinimum?: number;
  minimum?: number;
  $schema?: string;
}

function renderParamShape(schema: z.ZodTypeAny): string {
  let raw: unknown;
  try {
    raw = z.toJSONSchema(schema, { io: "input" });
  } catch {
    return "(object — see documentation)";
  }
  const js = raw as JsonSchemaLike;
  if (js.type !== "object" || !js.properties) {
    const { $schema: _dropped, ...rest } = js;
    return JSON.stringify(rest);
  }
  const required = new Set(js.required ?? []);
  const parts = Object.entries(js.properties).map(([name, prop]) => {
    const optional = required.has(name) ? "" : "?";
    let rendered = renderType(prop);
    if (prop.default !== undefined) rendered += ` (default ${JSON.stringify(prop.default)})`;
    return `${name}${optional}: ${rendered}`;
  });
  return `{ ${parts.join(", ")} }`;
}

function renderType(prop: JsonSchemaLike): string {
  if (prop.enum) return prop.enum.map((v) => JSON.stringify(v)).join(" | ");
  switch (prop.type) {
    case "array":
      return `${prop.items ? renderType(prop.items) : "unknown"}[]`;
    case "integer":
      return prop.exclusiveMinimum === 0 || prop.minimum === 1 ? "positive integer" : "integer";
    case "string":
    case "number":
    case "boolean":
    case "object":
      return prop.type;
    default:
      return prop.type ?? "unknown";
  }
}

// ---------------------------------------------------------------------------
// Output-format instructions
// ---------------------------------------------------------------------------

const EXAMPLE_REPORT = {
  summary:
    "Checked CI, open issues and recent PRs. The build workflow is failing on main with the same TypeScript error in the last 3 runs: opened a ticket for it and proposed a comment on issue #42. Moved PL-12 to in_progress now that the cause is reproduced, and closed PL-7 as the flaky test has been stable for 20 runs.",
  findings: [
    {
      title: "CI workflow 'build' is failing on main",
      detail:
        "Runs 118-120 all failed with TS2304 in src/index.ts. First bad commit appears to be abc1234.",
      severity: "warning",
      playbook: "ci-failures",
      ticket: "PL-12",
    },
  ],
  ticketOps: [
    {
      op: "create",
      title: "Investigate recurring build failure on main",
      body: "Runs 118-120 of the build workflow failed with the same TS2304 error in src/index.ts.",
      priority: "high",
      labels: ["ci"],
    },
    {
      op: "update",
      key: "PL-12",
      status: "in_progress",
      comment: "Reproduced the failure; likely introduced by abc1234.",
    },
    {
      op: "close",
      key: "PL-7",
      resolution: "done",
      comment: "Flaky test fixed by PR #41; no failures in the last 20 runs.",
    },
  ],
  proposedActions: [
    {
      type: "gh.issue.comment",
      params: {
        number: 42,
        body: "Pulse: this failure also shows up in build workflow runs 118-120 on main. Tracking internally as PL-12.",
      },
      reason: "Keep the issue thread updated with the latest failing runs.",
    },
  ],
};

function renderOutputInstructions(): string {
  return [
    "## Output format",
    "",
    "When your investigation is complete, your FINAL message must be EXACTLY one JSON object matching the PulseReport schema — no prose before or after it. Wrap it in a markdown code fence tagged json, and do not emit any other fenced JSON blocks in that final message.",
    "",
    "The PulseReport object has these fields:",
    "",
    '- "summary" (string, REQUIRED, 1-8000 chars): what you checked, what you found, and what you did about it.',
    '- "findings" (array, optional, defaults to []): notable observations. Each finding is an object with:',
    '  - "title" (string, REQUIRED, 1-300 chars)',
    '  - "detail" (string, optional, defaults to "", max 10000 chars)',
    '  - "severity" (string, optional, one of "info" | "warning" | "critical", defaults to "info")',
    '  - "playbook" (string, optional): name of the playbook that guided this finding',
    '  - "ticket" (string, optional): key of a related ticket, e.g. "PL-12"',
    '- "ticketOps" (array, optional, defaults to []): operations on your internal tickets, applied in order. Each element is one of:',
    '  - create: { "op": "create", "title": string (REQUIRED, 1-300 chars), "body": string (optional, defaults to ""), "priority": "low" | "medium" | "high" | "critical" (optional, defaults to "medium"), "labels": array of strings (optional, defaults to []) }',
    '  - update: { "op": "update", "key": ticket key (REQUIRED), "title": string (optional), "body": string (optional), "priority": "low" | "medium" | "high" | "critical" (optional), "status": "open" | "in_progress" | "blocked" (optional), "comment": string (optional) }',
    '  - close: { "op": "close", "key": ticket key (REQUIRED), "resolution": "done" | "wont_do" (optional, defaults to "done"), "comment": string (optional) }',
    '- "proposedActions" (array, optional, defaults to []): actions you want the orchestrator to run. Each element is an object with:',
    '  - "type" (string, REQUIRED): one of the action types from the action catalog above',
    '  - "params" (object, REQUIRED): must match that action type\'s param shape',
    '  - "reason" (string, optional, defaults to ""): why this action should run',
    "",
    'Ticket keys look like "PL-12". In update and close ops, use only keys that appear in the ticket memory above; a create op has no key — the orchestrator assigns one.',
    "",
    "Example of a valid final message:",
    "",
    "```json",
    JSON.stringify(EXAMPLE_REPORT, null, 2),
    "```",
  ].join("\n");
}

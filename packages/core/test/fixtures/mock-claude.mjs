// Mock of the headless Claude Code CLI (`claude -p --output-format json ...`).
// Used by invoke tests, runner integration tests, and scripts/smoke.mjs so no
// test ever needs the real `claude` binary.
//
// Behavior is selected via env MOCK_CLAUDE_MODE:
//   ok      (default) -> success envelope whose `result` is a ```json fence
//                        wrapping the file at MOCK_CLAUDE_REPORT (a PulseReport
//                        JSON path) or the built-in default report below
//   bad-json          -> success envelope whose `result` is not JSON
//   error             -> `is_error: true` envelope
//   garbage           -> non-JSON stdout
//   hang              -> sleeps 120s (drive timeout tests with a small timeoutMs)
//   exit-2            -> exits with code 2 after writing stderr
//
// It always reads stdin fully first, like the real CLI (the prompt arrives
// over stdin, never argv).

import { readFileSync } from "node:fs";

async function readStdin() {
  process.stdin.setEncoding("utf8");
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

// A minimal but VALID PulseReport (see @pulse/shared report.ts): summary, one
// finding, one ticketOps create, and one safe proposedAction so downstream
// integration tests have material to persist and execute.
const DEFAULT_REPORT = {
  summary: "Mock pulse: repo looks healthy overall; one stale issue needs a nudge.",
  findings: [
    {
      title: "Issue #1 has had no activity for 30 days",
      detail: "The oldest open issue appears stale; suggesting a follow-up comment.",
      severity: "warning",
      playbook: "triage",
    },
  ],
  ticketOps: [
    {
      op: "create",
      title: "Follow up on stale issue #1",
      body: "Created by the mock-claude fixture's built-in default report.",
      priority: "medium",
      labels: ["triage"],
    },
  ],
  proposedActions: [
    {
      type: "gh.issue.comment",
      params: {
        number: 1,
        body: "Friendly ping from Pulse: is this issue still relevant?",
      },
      reason: "Issue looks stale; a comment may revive or close it.",
    },
  ],
};

function reportJson() {
  const override = process.env.MOCK_CLAUDE_REPORT;
  if (override) return readFileSync(override, "utf8");
  return JSON.stringify(DEFAULT_REPORT, null, 2);
}

const mode = process.env.MOCK_CLAUDE_MODE || "ok";
const prompt = await readStdin();

function successEnvelope(resultText) {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: resultText,
    num_turns: 3,
    duration_ms: 1234,
    total_cost_usd: 0.0123,
    session_id: "mock-session",
    prompt_chars: prompt.length,
  });
}

switch (mode) {
  case "ok": {
    const fenced = "Here is the pulse report:\n\n```json\n" + reportJson() + "\n```\n";
    process.stdout.write(successEnvelope(fenced));
    break;
  }
  case "bad-json": {
    process.stdout.write(
      successEnvelope("I could not produce JSON this time, sorry - plain text only."),
    );
    break;
  }
  case "error": {
    process.stdout.write(
      JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        result: "Mock failure: the agent hit an unrecoverable error.",
        num_turns: 2,
        duration_ms: 456,
        total_cost_usd: 0.004,
        session_id: "mock-session",
      }),
    );
    break;
  }
  case "garbage": {
    process.stdout.write("*** definitely not json ***\nsegmentation fault (not really)\n");
    break;
  }
  case "hang": {
    await new Promise((resolve) => setTimeout(resolve, 120_000));
    break;
  }
  case "exit-2": {
    process.stderr.write("mock-claude: simulated fatal CLI error\n");
    process.exitCode = 2;
    break;
  }
  default: {
    process.stderr.write(`mock-claude: unknown MOCK_CLAUDE_MODE "${mode}"\n`);
    process.exitCode = 3;
  }
}

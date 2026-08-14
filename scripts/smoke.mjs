// End-to-end smoke test: runs the real CLI (`pulse once`) against a scratch
// workspace whose `claude` and `gh` binaries are the repo's mock fixtures, then
// opens the resulting SQLite database and asserts the whole chain persisted:
// prompt -> report -> findings -> tickets -> executed safe action.
//
//   npm run smoke        (from the repo root)
//
// Nothing here touches the real `claude`/`gh` binaries, the real GitHub, or the
// developer's own pulse.db — everything lives under ./tmp/smoke.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRATCH = path.join(REPO_ROOT, "tmp", "smoke");
const MOCK_CLAUDE = path.join(REPO_ROOT, "packages", "core", "test", "fixtures", "mock-claude.mjs");
const MOCK_GH = path.join(REPO_ROOT, "packages", "core", "test", "fixtures", "mock-gh.mjs");

// Values the built-in mock-claude report emits (see mock-claude.mjs).
const EXPECTED_SUMMARY = "Mock pulse: repo looks healthy overall; one stale issue needs a nudge.";
const EXPECTED_TICKET_KEY = "PL-1";
const EXPECTED_ACTION_TYPE = "gh.issue.comment";

let failures = 0;

function check(label, condition, detail) {
  if (condition) {
    console.log(`PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${label}${detail ? `\n      ${detail}` : ""}`);
  }
}

function section(title) {
  console.log(`\n--- ${title} ---`);
}

// ---------------------------------------------------------------------------
// 1. Build the scratch workspace
// ---------------------------------------------------------------------------

section("setup");

fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });

const targetRepoDir = path.join(SCRATCH, "target-repo");
fs.mkdirSync(targetRepoDir, { recursive: true });
fs.writeFileSync(
  path.join(targetRepoDir, "README.md"),
  "# smoke target repo\n\nA stand-in for the local clone Pulse investigates.\n",
);

const playbooksDir = path.join(SCRATCH, "playbooks");
fs.mkdirSync(playbooksDir, { recursive: true });
const sourcePlaybooks = fs
  .readdirSync(path.join(REPO_ROOT, "playbooks"))
  .filter((name) => name.toLowerCase().endsWith(".md"))
  .sort();
for (const name of sourcePlaybooks) {
  fs.copyFileSync(path.join(REPO_ROOT, "playbooks", name), path.join(playbooksDir, name));
}
if (sourcePlaybooks.length === 0) {
  console.log("FAIL  the repo has no playbooks to copy");
  process.exit(1);
}
const firstPlaybookHeading = `### ${sourcePlaybooks[0].replace(/\.md$/i, "")}`;

const configPath = path.join(SCRATCH, "pulse.config.json");
const dbPath = path.join(SCRATCH, "pulse.db");
const ghLogPath = path.join(SCRATCH, "gh-invocations.jsonl");

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      repo: { owner: "pulse-smoke", name: "target-repo", path: "./target-repo" },
      schedule: { cron: "0 * * * *", runOnStart: false, catchUp: true },
      claude: {
        command: ["node", MOCK_CLAUDE],
        maxTurns: 5,
        timeoutMs: 120000,
        allowedTools: ["Read"],
      },
      gh: { command: ["node", MOCK_GH] },
      limits: { maxOpenTicketsInPrompt: 30, maxSafeActionsPerPulse: 10 },
      db: { path: "./pulse.db" },
      playbooksDir: "./playbooks",
    },
    null,
    2,
  ),
);

console.log(`scratch:  ${SCRATCH}`);
console.log(`config:   ${configPath}`);
console.log(`playbooks: ${sourcePlaybooks.join(", ")}`);

// ---------------------------------------------------------------------------
// 2. Run `pulse once` through the real CLI
// ---------------------------------------------------------------------------

section("pulse once");

const isWin = process.platform === "win32";
const cliArgs = ["tsx", path.join("packages", "core", "src", "cli.ts"), "once", "--config", configPath];
// On win32 npx is a .cmd shim, so it needs a shell; quote anything with spaces.
const quoted = isWin ? cliArgs.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : cliArgs;

const run = spawnSync("npx", quoted, {
  cwd: REPO_ROOT,
  encoding: "utf8",
  shell: isWin,
  env: {
    ...process.env,
    MOCK_GH_LOG: ghLogPath,
    MOCK_CLAUDE_MODE: "ok",
  },
});

if (run.stdout) console.log(run.stdout.trim());
if (run.status !== 0 && run.stderr) console.log(run.stderr.trim());

check("CLI `once` exited 0", run.status === 0, `exit code ${run.status}, signal ${run.signal}`);

// ---------------------------------------------------------------------------
// 3. Assert against the scratch database
// ---------------------------------------------------------------------------

section("database assertions");

if (!fs.existsSync(dbPath)) {
  console.log(`FAIL  database was not created at ${dbPath}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);

const pulses = db.prepare("SELECT * FROM pulses ORDER BY id ASC").all();
check("exactly one pulse row", pulses.length === 1, `found ${pulses.length}`);
const pulse = pulses[0] ?? {};

check("pulse status is success", pulse.status === "success", `status=${pulse.status} error=${pulse.error}`);
check(
  "pulse summary is non-empty and matches the mock report",
  typeof pulse.summary === "string" && pulse.summary.trim().length > 0 && pulse.summary === EXPECTED_SUMMARY,
  `summary=${JSON.stringify(pulse.summary)}`,
);
check(
  "stored prompt contains a playbook heading",
  typeof pulse.prompt === "string" && pulse.prompt.includes(firstPlaybookHeading),
  `expected heading ${JSON.stringify(firstPlaybookHeading)}`,
);
check(
  "stored raw response contains the report summary",
  typeof pulse.raw_response === "string" && pulse.raw_response.includes(EXPECTED_SUMMARY),
  `raw_response length=${pulse.raw_response ? pulse.raw_response.length : 0}`,
);
check(
  "pulse recorded invocation stats",
  typeof pulse.num_turns === "number" && typeof pulse.duration_ms === "number",
  `num_turns=${pulse.num_turns} duration_ms=${pulse.duration_ms}`,
);

const findingCount = db.prepare("SELECT COUNT(*) AS n FROM findings").get().n;
check("at least one finding persisted", findingCount >= 1, `found ${findingCount}`);

const ticket = db.prepare("SELECT * FROM tickets WHERE key = ?").get(EXPECTED_TICKET_KEY);
check(`ticket ${EXPECTED_TICKET_KEY} was created`, ticket !== undefined, "no such ticket");
if (ticket) {
  check(
    `ticket ${EXPECTED_TICKET_KEY} is linked to the pulse`,
    ticket.created_by_pulse_id === pulse.id,
    `created_by_pulse_id=${ticket.created_by_pulse_id}`,
  );
  const created = db
    .prepare("SELECT * FROM ticket_events WHERE ticket_id = ? AND kind = 'created'")
    .all(ticket.id);
  check(`ticket ${EXPECTED_TICKET_KEY} has a 'created' event`, created.length === 1, `found ${created.length}`);
}

const action = db.prepare("SELECT * FROM actions WHERE type = ?").get(EXPECTED_ACTION_TYPE);
check(`safe action ${EXPECTED_ACTION_TYPE} was recorded`, action !== undefined, "no such action");
if (action) {
  check(
    `safe action ${EXPECTED_ACTION_TYPE} executed`,
    action.status === "executed",
    `status=${action.status} error=${action.error}`,
  );
  check("executed action stored a gh result", typeof action.result === "string" && action.result.length > 0);
}

db.close();

// ---------------------------------------------------------------------------
// 4. Assert against the mock-gh invocation log
// ---------------------------------------------------------------------------

section("gh invocation log");

const logExists = fs.existsSync(ghLogPath);
check("mock-gh wrote an invocation log", logExists, `expected ${ghLogPath}`);

if (logExists) {
  const invocations = fs
    .readFileSync(ghLogPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
  const comment = invocations.find(
    (argv) => argv[0] === "issue" && argv[1] === "comment" && argv.includes("-R"),
  );
  check(
    "gh was called as `issue comment ... -R owner/repo`",
    comment !== undefined,
    `logged invocations: ${JSON.stringify(invocations)}`,
  );
  if (comment) {
    const repoIndex = comment.indexOf("-R");
    check(
      "gh targeted the configured repo explicitly",
      comment[repoIndex + 1] === "pulse-smoke/target-repo",
      `-R ${comment[repoIndex + 1]}`,
    );
  }
}

// ---------------------------------------------------------------------------

section("result");
if (failures === 0) {
  console.log("SMOKE PASSED — all assertions green.");
  process.exit(0);
}
console.log(`SMOKE FAILED — ${failures} assertion(s) failed. Scratch kept at ${SCRATCH}`);
process.exit(1);

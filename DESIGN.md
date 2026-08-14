# Pulse — Design & Module Contracts

Pulse is a locally-run agentic loop orchestrator. A Node/TypeScript daemon schedules an
hourly **heartbeat**. Each heartbeat (a **pulse**) shells out to Claude Code in headless
mode (`claude -p`, using the developer's existing subscription — **no Anthropic API key**)
with a constructed prompt containing current state (open tickets, last pulse summary,
playbooks). Claude Code investigates the target GitHub repo read-only (via `gh` CLI) and
returns structured JSON (a **PulseReport**) describing findings, ticket operations, and
proposed actions. **Safe** actions execute automatically via `gh`; **risky** actions queue
for human approval in a Next.js dashboard. The SQLite `tickets` table is the agent's
long-term memory ("internal Jira"); every pulse's prompt includes open tickets and recent
history before new work is proposed.

Non-goals v1: multi-repo, auth/multi-user, cloud deployment, email, vector search.

## Fixed tech stack (do not substitute)

- Node 22 (this machine: 22.16.0), TypeScript strict, **ESM everywhere** (`"type": "module"`,
  NodeNext resolution in core/shared → **relative imports must end in `.js`**).
- SQLite via **`node:sqlite`** (`DatabaseSync`) — built into Node, no native build. Expect an
  `ExperimentalWarning` on stderr; that is fine.
- npm workspaces monorepo. Runtime via **tsx** (no build step for core); `tsc --noEmit` for types.
- zod v4 for all schemas. node-cron v3 for scheduling.
- Dashboard: **Next.js 16 App Router + React 19 + Tailwind CSS v4**, server components +
  server actions, port 4700. `transpilePackages: ["@pulse/shared"]` is already configured.
- Tests: **Vitest**, colocated `*.test.ts` next to sources. `npm test -w @pulse/shared` /
  `-w @pulse/core` from the repo root.
- Subprocesses: `gh` via `execFile`-style **args arrays, never shell string interpolation**.
  `claude` is spawned with `shell: true` on win32 only because the CLI is a `.cmd` shim —
  its args are fixed flags; **the prompt always goes over stdin**, never argv.

## Repo layout & module ownership

```
packages/shared/src/
  types.ts action-defs.ts report.ts config.ts index.ts   # DONE — contracts (do not edit)
  db/                       # [db module] connection, migrations, stores
packages/core/src/
  prompt/                   # [prompt module] build.ts, parse.ts
  claude/                   # [claude module] invoke.ts
  actions/                  # [actions module] gh.ts, execute.ts
  pulse/                    # [runner module] runner.ts, gather.ts
  daemon.ts scheduler.ts cli.ts   # [runner module]
packages/core/test/fixtures/      # [claude module] mock-claude.mjs, mock-gh.mjs
packages/dashboard/app/           # [dashboard module] pages, components, server actions
playbooks/  README.md             # [docs module]
```

Rules for module builders:

- Own ONLY your listed paths. Do not edit package.json, tsconfig, shared contracts, or other
  modules' files. Missing dependency? Note it in your report instead of installing.
- Read `packages/shared/src/*.ts` before writing code — those types/schemas are the law.
- Everything injectable: clocks, spawners, gh runners passed as parameters with production
  defaults, so tests never hit real binaries or real time.
- Timestamps: ISO 8601 UTC strings via `nowIso()` from `@pulse/shared`.

## Database (schema v1) — implemented by the db module in `@pulse/shared/db`

`openDb(path)` → `DatabaseSync` from `node:sqlite`, with `journal_mode=WAL`,
`foreign_keys=ON`, `busy_timeout=5000`, then `migrate(db)` (versioned migrations recorded in
`meta.schema_version`). Two processes (daemon + dashboard) share the DB — WAL handles it.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE pulses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL CHECK (trigger IN ('schedule','manual','startup')),
  status TEXT NOT NULL CHECK (status IN ('running','success','error','timeout','parse_error')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  summary TEXT,
  prompt TEXT,
  raw_response TEXT,
  error TEXT,
  num_turns INTEGER,
  duration_ms INTEGER,
  cost_usd REAL
);

CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,          -- 'PL-' || id, assigned at insert
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','blocked','done','wont_do')),
  priority TEXT NOT NULL DEFAULT 'medium'
    CHECK (priority IN ('low','medium','high','critical')),
  labels TEXT NOT NULL DEFAULT '[]', -- JSON array of strings
  created_by_pulse_id INTEGER REFERENCES pulses(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE ticket_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  pulse_id INTEGER REFERENCES pulses(id),
  kind TEXT NOT NULL CHECK (kind IN ('created','updated','status_changed','commented','closed')),
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pulse_id INTEGER NOT NULL REFERENCES pulses(id),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  playbook TEXT,
  ticket_key TEXT
);

CREATE TABLE actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pulse_id INTEGER NOT NULL REFERENCES pulses(id),
  type TEXT NOT NULL,
  params TEXT NOT NULL,              -- JSON object
  risk TEXT NOT NULL CHECK (risk IN ('safe','risky')),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN
    ('pending_approval','approved','rejected','executing','executed','failed','skipped')),
  result TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  executed_at TEXT
);

CREATE TABLE pulse_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requested_at TEXT NOT NULL,
  consumed_at TEXT
);
```

Store API (exact exports of `@pulse/shared/db` — dashboard and runner code against these):

```ts
openDb(dbPath: string): DatabaseSync           // creates parent dir, pragmas, migrate()
closeDb(db): void
// pulses
createPulse(db, trigger: PulseTrigger): PulseRow                 // status 'running'
finishPulse(db, id, patch: Partial<Pick<PulseRow,'status'|'summary'|'prompt'|'rawResponse'|'error'|'numTurns'|'durationMs'|'costUsd'>> & {status: PulseStatus}): void
setPulsePrompt(db, id, prompt: string): void
getPulse(db, id): PulseRow | undefined
listPulses(db, opts?: {limit?, offset?}): PulseRow[]             // newest first
getRunningPulse(db): PulseRow | undefined
getLastFinishedPulse(db): PulseRow | undefined                   // any non-running status
failStaleRunningPulses(db, olderThanIso: string): number         // running→error, returns count
// tickets (every mutation also writes a ticket_events row; updated_at maintained)
createTicket(db, input: {title, body?, priority?, labels?}, pulseId?): TicketRow
updateTicket(db, key, patch: {title?, body?, priority?, status?}, pulseId?): TicketRow | undefined
commentTicket(db, key, body: string, pulseId?): boolean
closeTicket(db, key, resolution: 'done'|'wont_do', comment?, pulseId?): TicketRow | undefined
getTicketByKey(db, key): TicketRow | undefined
listTickets(db, opts?: {statuses?: TicketStatus[], limit?, offset?}): TicketRow[]  // updated_at desc
countTickets(db, statuses?: TicketStatus[]): number
listTicketEvents(db, ticketId): TicketEventRow[]                 // oldest first
// findings
insertFinding(db, pulseId, f: {title, detail?, severity, playbook?, ticketKey?}): FindingRow
listFindings(db, opts?: {pulseId?, limit?}): FindingRow[]
// actions
insertAction(db, input: {pulseId, type, params, risk, reason, status}): ActionRow
getAction(db, id): ActionRow | undefined
listActions(db, opts?: {statuses?: ActionStatus[], pulseId?, limit?}): ActionRow[]
countActions(db, statuses?: ActionStatus[]): number
claimAction(db, id, fromStatuses: ActionStatus[]): boolean       // atomic → 'executing'
finalizeAction(db, id, outcome: {status:'executed'|'failed', result?, error?}): void
decideAction(db, id, decision: 'approved'|'rejected'): boolean   // only from 'pending_approval'
failStaleExecutingActions(db): number                            // executing→failed (daemon restart recovery)
// pulse requests + meta
requestPulse(db): void
consumePulseRequest(db): boolean                                 // marks oldest unconsumed
hasPendingPulseRequest(db): boolean
setMeta(db, key, value: string): void
getMeta(db, key): string | undefined
```

Atomicity: `claimAction`/`decideAction` use a single guarded `UPDATE ... WHERE status IN (...)`
and check `changes === 1` — this is the double-execution defense; test it.

## Core modules

### prompt module — `core/src/prompt/`

```ts
// build.ts
export interface PromptInput {
  repo: { owner: string; name: string };
  nowIso: string;
  openTickets: TicketRow[];
  recentlyClosed: TicketRow[];
  lastPulse?: { summary: string; finishedAt: string; status: string };
  playbooks: { name: string; content: string }[];
  limits: LoadedConfig["limits"];
}
export function buildPulsePrompt(input: PromptInput): string;
```

Prompt contains, in order: role preamble ("You are Pulse, an autonomous caretaker for
<owner>/<name>… investigate READ-ONLY, never modify anything; you PROPOSE actions, the
orchestrator executes them"); ticket memory (open tickets: key/status/priority/labels/title +
body truncated to `maxTicketBodyChars`, capped at `maxOpenTicketsInPrompt`; recently closed
keys+titles); last pulse summary; playbooks (each truncated to fit `maxPlaybookChars` total);
the action catalog rendered from `ACTION_DEFS` (type, risk, param shape, description); and
output instructions: final message must be EXACTLY one JSON object matching PulseReport
(embed a concrete example). Deterministic output — no Date.now() inside; caller passes nowIso.

```ts
// parse.ts
export function extractJsonObject(text: string): string | undefined;
// Prefers a ```json fenced block; else first balanced {...} via brace scan honoring strings.
export function parsePulseReport(text: string):
  | { ok: true; report: PulseReport }
  | { ok: false; error: string };
```

### claude module — `core/src/claude/invoke.ts` + `core/test/fixtures/`

```ts
export interface InvokeOptions {
  command: string[];            // e.g. ["claude"] or ["node", ".../mock-claude.mjs"]
  model?: string;
  maxTurns: number;
  timeoutMs: number;
  allowedTools: string[];
  extraArgs?: string[];
  cwd: string;                  // target repo clone
  env?: Record<string, string>;
}
export type InvokeResult =
  | { ok: true; resultText: string; durationMs: number; numTurns?: number; costUsd?: number; raw: unknown }
  | { ok: false; kind: "spawn_error" | "timeout" | "nonzero_exit" | "bad_envelope" | "error_result";
      detail: string; durationMs: number; raw?: unknown };
export function invokeClaude(prompt: string, opts: InvokeOptions): Promise<InvokeResult>;
```

Builds argv: `[-p, --output-format, json, --max-turns, N, (--model M)?, --allowedTools <t>...]`
plus extraArgs; writes the prompt to stdin and closes it. Parses stdout as the headless JSON
envelope `{type:"result", subtype, is_error, result, num_turns, duration_ms, total_cost_usd, ...}`;
`is_error`/error subtype → `error_result`. On timeout kill the process tree (win32:
`taskkill /pid <pid> /T /F`). win32 spawns with `shell: true` (`.cmd` shim) — args are fixed
flags only, prompt via stdin.

Fixtures (used by tests here, runner integration tests, and `scripts/smoke.mjs`):

- `mock-claude.mjs`: reads stdin fully; behavior via env `MOCK_CLAUDE_MODE`:
  `ok` (default) → success envelope whose `result` is a ```json fence wrapping either the file
  at `MOCK_CLAUDE_REPORT` (path to a PulseReport JSON) or a built-in minimal report;
  `bad-json` → success envelope with non-JSON result text; `error` → `is_error: true` envelope;
  `garbage` → non-JSON stdout; `hang` → sleep 120s (drive timeout tests with small timeoutMs);
  `exit-2` → exit code 2.
- `mock-gh.mjs`: appends its argv as a JSON line to the file at env `MOCK_GH_LOG` (if set);
  prints a plausible success (e.g. issue URL) to stdout; `MOCK_GH_FAIL=1` → exit 1 with stderr.

### actions module — `core/src/actions/`

```ts
// gh.ts
export interface GhResult { stdout: string; stderr: string; code: number }
export type GhRunner = (args: string[]) => Promise<GhResult>;
export function makeGhRunner(command: string[], opts?: { timeoutMs?: number }): GhRunner;
// execFile semantics, never a shell string. Non-zero exit resolves (code set), spawn failure throws.

// execute.ts
export interface ActionContext { gh: GhRunner; repo: { owner: string; name: string } }
export function validateProposedAction(type: string, params: unknown):
  | { ok: true; def: ActionDef; params: Record<string, unknown> }
  | { ok: false; error: string };          // unknown type or zod failure (message included)
export function executeAction(type: string, params: Record<string, unknown>, ctx: ActionContext):
  Promise<{ ok: true; result: string } | { ok: false; error: string }>;
```

gh invocations (all include `-R owner/name`): issue.comment → `gh issue comment N -R o/r --body B`;
issue.addLabels → `gh issue edit N -R o/r --add-label "a,b"`; pr.comment → `gh pr comment N ...`;
issue.create → `gh issue create --title T --body B [--label l]...` (result = stdout URL);
issue.close → `gh issue close N [--comment C] [--reason completed|"not planned"]`;
pr.close → `gh pr close N [--comment C]`.

### runner module — `core/src/pulse/`, `daemon.ts`, `scheduler.ts`, `cli.ts`

```ts
// pulse/runner.ts
export interface RunnerDeps {
  invoke: typeof invokeClaude;
  gh: GhRunner;
  now?: () => string;           // nowIso override for tests
}
export function runPulse(db, config: LoadedConfig, trigger: PulseTrigger, deps: RunnerDeps):
  Promise<{ pulseId: number; status: PulseStatus }>;
```

Steps: (1) if `getRunningPulse` → skip (return that id, status 'running'); (2) `createPulse`;
(3) gather state via stores + read playbooks from `config.playbooksPath` (`pulse/gather.ts`);
(4) `buildPulsePrompt`, `setPulsePrompt`; (5) `invoke`; failure → `finishPulse` with
error/timeout + detail, stop; (6) `parsePulseReport`; failure → status 'parse_error', store
rawResponse, stop; (7) persist findings; (8) apply ticketOps in order (create/update/close via
stores; op referencing unknown key → insert a warning finding, continue); (9) for each
proposedAction: `validateProposedAction`; invalid → insertAction status 'skipped' with error;
safe → insert 'executing' (claimed), `executeAction`, finalize 'executed'/'failed' — but after
`maxSafeActionsPerPulse` successful+failed safe executions, demote further safe actions to
'pending_approval' with a note appended to reason; risky → 'pending_approval'; (10)
`finishPulse` success with summary + stats from the invoke result. Every step wrapped so an
unexpected throw finishes the pulse as 'error' rather than leaving 'running' forever.

```ts
// scheduler.ts — thin cron wrapper, injectable for tests
export function computeCatchUpNeeded(lastFinishedAt: string | undefined, nowMs: number, cfg): boolean;
export function startCron(cronExpr: string, onTick: () => void): { stop(): void };  // node-cron
// daemon.ts
export function startDaemon(db, config: LoadedConfig, deps: RunnerDeps & { pollMs?: number }): { stop(): Promise<void> };
```

Daemon start: `failStaleRunningPulses` (older than timeoutMs + 5 min), `failStaleExecutingActions`,
set meta daemonStartedAt/Pid, then catch-up/runOnStart pulse if applicable (trigger 'startup');
cron tick → runPulse('schedule') guarded by an in-process mutex AND the DB running-pulse check;
poll loop (default 10s): heartbeat meta, `consumePulseRequest` → runPulse('manual'),
list 'approved' actions → claim → execute → finalize. SIGINT/SIGTERM → graceful stop.

```ts
// cli.ts — commands: start | once [--trigger manual] | status | init  (+ --config <path>)
```
`init`: copy pulse.config.example.json → pulse.config.json if absent, openDb to create schema,
print next steps. `status`: daemon heartbeat/staleness, last pulse, open tickets, pending
approvals. `once`: single runPulse (manual), prints outcome + counts, exits nonzero on
error/timeout/parse_error.

### dashboard module — `packages/dashboard/app/`

Server components read the DB directly via `@pulse/shared/db` (`loadConfig()` → `openDb`,
one module-level lazy singleton in `lib/data.ts`); every page `export const dynamic =
"force-dynamic"`. Server actions (in `lib/actions.ts`, "use server"): approve/reject an
action (via `decideAction` — the DAEMON executes it within its poll loop; the dashboard never
runs gh itself), request-pulse-now (`requestPulse`), create/comment/close ticket (human ops,
`pulseId` undefined). After mutating, `revalidatePath`.

Pages: `/` overview (daemon online/offline badge from meta heartbeat + `DAEMON_STALE_MS`,
last pulse card, counts, pending approvals shortlist, "Run pulse now" button);
`/pulses` + `/pulses/[id]` (summary, findings, ticket ops via events, actions with status,
collapsible raw prompt/response in `<details>`); `/tickets` (filter by status group) +
`/tickets/[id]` (event timeline, human comment/close forms); `/approvals` (pending queue with
params rendered per ACTION_DEFS, approve/reject; below: decided/executed history with
results/errors); `/playbooks` (render playbook files from `config.playbooksPath` — simple
formatting, no new markdown deps). Dark zinc Tailwind theme, sidebar nav in layout.
Status→color chips consistent across pages (one `components/` chip module).

## Error-handling philosophy

The daemon must never die from one bad pulse: every failure lands in the `pulses` row
(status + error) and is visible in the dashboard. Unknown/invalid model output degrades to
recorded 'skipped'/'parse_error' rows, never throws through the loop. gh failures mark the
action 'failed' with stderr captured. Everything the model did or proposed is auditable.

## Testing bar

Unit tests per module (stores incl. claim/decide atomicity + WAL reopen; prompt builder
content/caps/determinism; parser fence/brace/garbage/zod-reject paths; invoker success/timeout/
bad-envelope/nonzero/error_result via mock-claude; validate+execute per action type incl.
param rejection + gh failure), plus runner integration tests wiring real stores + mock claude +
mock gh through `runPulse` (happy path, parse_error path, safe-cap demotion, overlapping-pulse
skip, approval flow: pending → decideAction → claim → execute). Fixtures never require the
real `claude` or `gh`.

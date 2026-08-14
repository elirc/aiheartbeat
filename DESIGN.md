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

`openDb(path)` → `DatabaseSync` from `node:sqlite`, with `busy_timeout=5000` **first**
(the one-time `journal_mode=WAL` switch takes an exclusive lock; with `busy_timeout` still
0 a concurrent first open fails outright with `SQLITE_BUSY` instead of waiting its turn),
then `journal_mode=WAL`, `foreign_keys=ON`, then `migrate(db)` (versioned migrations
recorded in `meta.schema_version`). Two processes (daemon + dashboard) share the DB — WAL
handles it.

`migrate(db, hooks?)` is safe to call repeatedly *and* concurrently: each migration runs in
its own `BEGIN IMMEDIATE` transaction and re-reads `meta.schema_version` **inside** the
write lock, so the process that loses a race sees the winner's committed version and skips
instead of dying on "table pulses already exists". The optional
`hooks.beforeWriteLock?(version)` seam exists only so a test can make that race
deterministic from a single thread.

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
createPulse(db, trigger: PulseTrigger): PulseRow                 // status 'running'; UNGUARDED — prefer claimPulseStart
claimPulseStart(db, trigger: PulseTrigger, opts: {staleBefore: string}, now?): ClaimPulseStartResult
//   = {created: true, pulse: PulseRow} | {created: false, running: PulseRow}
//   Atomic overlap guard + claim in ONE write transaction (see below).
finishPulse(db, id, patch: Partial<Pick<PulseRow,'status'|'summary'|'prompt'|'rawResponse'|'error'|'numTurns'|'durationMs'|'costUsd'>> & {status: PulseStatus}): void
setPulsePrompt(db, id, prompt: string): void
getPulse(db, id): PulseRow | undefined
listPulses(db, opts?: {limit?, offset?}): PulseRow[]             // newest first
getRunningPulse(db): PulseRow | undefined
getLastFinishedPulse(db): PulseRow | undefined                   // any non-running status
failStaleRunningPulses(db, olderThanIso: string, now?): number   // running→error where started_at < cutoff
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
failStaleExecutingActions(db, olderThanIso: string, now?): number // executing→failed where created_at < cutoff
// pulse requests + meta
requestPulse(db): void
consumePulseRequest(db): boolean                                 // marks oldest unconsumed
hasPendingPulseRequest(db): boolean
setMeta(db, key, value: string): void
getMeta(db, key): string | undefined
```

Atomicity: `claimAction`/`decideAction` use a single guarded `UPDATE ... WHERE status IN (...)`
and check `changes === 1` — this is the double-execution defense; test it.

`claimPulseStart` is the same defense one level up, for pulses. A bare `getRunningPulse`
followed by a bare `createPulse` is a check-then-act race two processes (a cron tick and a
`pulse once`, or two daemons) can both win, producing concurrent pulses with duplicate `gh`
side effects; the claim does the read, the decision and the insert inside one
`BEGIN IMMEDIATE`, so exactly one caller can ever get `created: true`. The same transaction
also expires a `running` row older than `opts.staleBefore` (callers pass claude's timeout
plus a grace margin), which makes the claim self-healing: an orphan left by a hard kill is
cleared by the next caller instead of blocking every pulse until the daemon restarts.

Both stale sweeps take an explicit cutoff rather than "everything in flight". They run
while other processes are alive — a `pulse once` in another process legitimately holds a
`running` pulse or an `executing` action — so flipping those rows would both lie about the
outcome and allow a double execution. ISO 8601 UTC strings compare correctly as text.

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
  totalOpenTickets?: number;    // TRUE store counts, not the capped array lengths
  totalClosedTickets?: number;  // absent → fall back to the array lengths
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

Hidden-ticket accounting: the gatherer queries with the caps as its SQL `LIMIT`, so array
lengths can never reveal a backlog. `totalOpenTickets` / `totalClosedTickets` carry the real
`countTickets` totals, and the memory section renders
`(N more open|closed tickets not shown)` from `total − shown` (clamped at 0). This also
covers `maxClosedTicketsInPrompt: 0`, where the closed query is skipped entirely but the
count is still reported. Without it the model silently re-files duplicates of tickets it was
never shown.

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
  disallowedTools: string[];    // REQUIRED, so no caller can silently drop the deny list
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

Builds argv (`buildArgv`, exported for tests):
`[-p, --output-format, json, --max-turns, N, (--model M)?, --allowedTools <t>...,
--disallowedTools <t>...]` plus extraArgs — deny rules after the allow rules, both before
extraArgs. Deny beats allow in Claude Code, so `--disallowedTools` is the last line of
defense against the headless session performing a write with the developer's real
credentials; the allow list itself is enumerated read-only `gh` subcommands rather than
`Bash(gh:*)` (see `DEFAULT_ALLOWED_TOOLS` / `DEFAULT_DISALLOWED_TOOLS` in
`shared/src/config.ts`). Writes the prompt to stdin and closes it. Parses stdout as the headless JSON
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

Param caps live in the catalog (`shared/src/action-defs.ts`): `MAX_BODY_CHARS = 25_000`
bounds every body/comment string. Windows caps an entire command line at 32,767 characters
and bodies travel to `gh` as an argv entry (`--body <text>`), so anything larger could never
be spawned on this platform; oversized model output is recorded as a validation-skipped
action instead of failing at spawn time. Titles cap at 250, labels at 50 chars / 10 per
action.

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
  now?: () => string;                        // nowIso override for tests
  nowMs?: () => number;                      // ms clock for staleness math (default Date.now)
  onPulseCreated?: (pulseId: number) => void; // fires the moment the claim is won
}
export function runPulse(db, config: LoadedConfig, trigger: PulseTrigger, deps: RunnerDeps):
  Promise<{ pulseId: number; status: PulseStatus }>;

export const STALE_PULSE_GRACE_MS = 5 * 60 * 1000;   // grace beyond an op's own timeout
export function stalePulseCutoff(config: LoadedConfig, nowMs: number): string;
```

`STALE_PULSE_GRACE_MS` lives here as the single source of truth and is re-exported by
`daemon.ts`: the claim and the daemon's recovery sweep must agree on the cutoff, or one
would resurrect what the other just expired.

Steps: (1)+(2) `claimPulseStart` — overlap guard and row creation in ONE transaction, with
`staleBefore = stalePulseCutoff(config, nowMs())`; `created: false` → return that running
id with status 'running'. On success `deps.onPulseCreated?.(pulse.id)` fires inside the
try/catch (a throwing hook must still close the row, never leak a 'running' one), before
the model is invoked, so the CLI can wire signal handling to the row it now owns;
(3) gather state via stores + read playbooks from `config.playbooksPath` (`pulse/gather.ts`
— `.md` only, code-unit filename sort, names are the basename minus `.md`);
(4) `buildPulsePrompt`, `setPulsePrompt`; (5) `invoke` (passing both `claude.allowedTools`
and `claude.disallowedTools`); failure → `finishPulse` with
error/timeout + detail, stop; (6) `parsePulseReport`; failure → status 'parse_error', store
rawResponse, stop; (7) persist findings; (8) apply ticketOps in order (create/update/close via
stores; op referencing unknown key → insert a warning finding, continue); (9) for each
proposedAction: `validateProposedAction`; invalid → insertAction status 'skipped' with error;
safe → insert 'executing' (claimed), `executeAction`, finalize 'executed'/'failed' — but after
`maxSafeActionsPerPulse` successful+failed safe executions, demote further safe actions to
'pending_approval' with a note appended to reason; risky → 'pending_approval'; (10)
`finishPulse` success with summary + stats from the invoke result. Every step wrapped so an
unexpected throw finishes the pulse as 'error' rather than leaving the row 'running'. A row
whose owning *process* dies mid-flight is not covered by that wrapper — that is what the
claim's stale sweep and the daemon's per-tick recovery are for.

```ts
// scheduler.ts — thin cron wrapper, injectable for tests
export function computeCatchUpNeeded(lastFinishedAt: string | undefined, nowMs: number, cfg): boolean;
export function startCron(cronExpr: string, onTick: () => void): { stop(): void };  // node-cron
// daemon.ts
export interface DaemonDeps extends RunnerDeps {
  pollMs?: number;
  nowMs?: () => number;                 // catch-up + staleness math (default Date.now)
  log?: (message: string) => void;
  startCronFn?: typeof startCron;       // so tests never wait on real cron
}
export function startDaemon(db, config: LoadedConfig, deps: DaemonDeps): { stop(): Promise<void> };
export { STALE_PULSE_GRACE_MS } from "./pulse/runner.js";  // re-export: one source of truth
```

Daemon start: read the catch-up baseline (`getLastFinishedPulse`) **before** recovery —
recovery stamps `finished_at = now` on the zombie it expires, which would otherwise look
like "a pulse finished a second ago" and suppress the catch-up pulse after exactly the long
outage catch-up exists for; then `recoverStaleRows()`, set meta daemonStartedAt/Pid +
heartbeat, then catch-up/runOnStart pulse if applicable (trigger 'startup'). Cron tick →
runPulse('schedule') guarded by an in-process mutex AND `claimPulseStart`'s DB-level claim.
Poll loop (default 10s): heartbeat meta, `recoverStaleRows()`, then — inside the mutex —
`consumePulseRequest` → runPulse('manual'), then list 'approved' actions → claim → execute →
finalize. SIGINT/SIGTERM → graceful stop.

`recoverStaleRows()` runs at startup **and on every poll tick**, not only at startup: a
pulse orphaned by a hard kill (or by Ctrl+C on a `pulse once`) blocks every later pulse, so
waiting for the next daemon restart to notice is the one failure mode this cannot have.
Cutoffs are recomputed from the current time each sweep, so a row too young at startup is
still caught later — `stalePulseCutoff(config, now)` for pulses,
`now − (DEFAULT_GH_TIMEOUT_MS + STALE_PULSE_GRACE_MS)` for `executing` actions. It is
DB-only, so it deliberately runs *outside* the work mutex, and both cutoffs sit past the
maximum lifetime of a live operation, so a concurrent process's healthy row is never hit.

Manual-request fairness: if a consumed pulse request comes back `status: 'running'` (another
process won the claim), the daemon calls `requestPulse` again rather than silently dropping
the human's "run a pulse now".

```ts
// cli.ts — commands: start | once [--trigger manual] | status | init | help
//                    (+ --config <path>, -h/--help)
```
`init`: copy pulse.config.example.json → pulse.config.json if absent — written to
`INIT_CWD` (the directory `npm run` was invoked from) when no `--config` is given, so the
file lands where the daemon and dashboard, which search upward from their own cwd, will
find it — then openDb to create schema, print next steps. `status`: daemon
heartbeat/staleness, last pulse, open tickets, pending approvals. `once`: single runPulse,
prints outcome + counts, exits nonzero on error/timeout/parse_error; `--help`/`-h` are
normalized to the `help` command by `parseArgs` (so they print usage and exit 0 instead of
tripping the unknown-option branch and exiting 2).

`once` installs SIGINT/SIGTERM handlers for the duration of the run (`withInterruptHandlers`
removes them again afterwards, so an embedder never inherits them). On a signal,
`markPulseInterrupted` finishes the row captured via `onPulseCreated` as
`error: interrupted by signal (…)`, closes the DB, and exits 130 (SIGINT) / 143 (SIGTERM).
Without it Ctrl+C leaves status 'running' and every later pulse skips itself on the overlap
guard until a stale sweep catches it.

Root package.json scripts invoke the CLI directly with tsx from the repo root —
`daemon`/`pulse:once`/`pulse:init`/`pulse:status` = `tsx packages/core/src/cli.ts <cmd>` —
so `npm run pulse:once -- --config <path>` forwards the flag straight to the CLI, and the
config/DB an un-flagged `init` creates land in the repo root. The workspace-level scripts
(`npm run -w @pulse/core once`, etc.) still exist and still work from inside
`packages/core`; the root scripts no longer route through them.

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

Two page-level truthfulness rules, because both pages claim to mirror something else:

- **`/approvals`.** The pending list is `listActions(… limit 100)` (oldest first, the
  daemon's execution order) but the heading count is a separate `countActions`, so it agrees
  with the sidebar badge and the overview stat and a longer backlog does not look exactly
  100 deep forever; when truncated the page says so in-band. "Recent decisions" uses
  `lib/queries.ts` `recentActionIds`, ordered by
  `COALESCE(decided_at, executed_at, created_at) DESC, id DESC` — *decision* recency, not
  creation order. `decided_at` covers approve/reject, `executed_at` covers auto-executed
  safe actions (never decided by a human), `created_at` covers 'skipped' rows which get
  neither; the id tiebreak makes the order total and stable. Ordering by id would bury an
  action approved a second ago behind everything proposed since — and drop it off the panel
  entirely once 25 newer actions exist, which is the common case.
- **`/playbooks`.** `lib/playbooks.ts` must mirror `core/src/pulse/gather.ts` exactly:
  `.md` only (`PLAYBOOK_EXTENSION`), plain code-unit sort (not `localeCompare`, which is not
  deterministic across machines), and `name` = basename minus `.md` with `fileName` kept
  alongside for display. Listing `.txt`/`.markdown` files, or ordering by locale collation,
  would advertise instructions the agent never received in an order it never saw. Unreadable
  files are reported in-band (gather.ts silently skips them, and pointing at the broken file
  is the reason this page exists).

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

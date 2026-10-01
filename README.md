# Pulse — personal workspace and local automation

## Personal workspace

Run `npm run dashboard` and open **http://localhost:4700** to track your work.
The personal workspace works immediately without a Pulse config, GitHub connection,
or running daemon.

- **Today** brings together today's tasks, overdue work, active projects, and due job follow-ups.
- **Projects** keeps multiple ideas and builds organized by status, target date, and project link.
  Progress is the percentage of linked tasks that are complete. Use **View tasks** to add
  or manage work for a particular project.
- **Job applications** tracks companies, roles, listing links, application dates, notes,
  and stages from Saved through Interview and Offer. Set a follow-up date to surface
  the application on Today; clear or reschedule it after following up. Rejected and
  withdrawn applications stay in your history and no longer produce reminders.
- **All tasks** supports priorities, project links, notes, completion, and due dates.
  Undated tasks live in Inbox. Dates use the browser's local calendar, and unfinished
  overdue work stays visible until completed or rescheduled.

Create, edit, search, filter, or delete items directly in the dashboard. Deleting a
project keeps its tasks as personal tasks. Export workspace downloads a JSON snapshot.
Personal data is stored in `workspace.db` at the repository root and survives app
restarts. Set `PULSE_WORKSPACE_DB` to use a different database path. This is a local,
single-user workspace; it does not provide account login or cloud synchronization.

The original repository monitoring dashboard is under **Automation → Overview**
(`/automation`). The setup and architecture below describe that optional automation
engine; its existing database and workflows are unchanged.


Pulse is a locally-run agentic loop. A small Node daemon wakes up once an hour (a
**pulse**), shells out to **Claude Code in headless mode** (`claude -p`) using your
existing Claude Code subscription — **no Anthropic API key** — and hands it a prompt
containing the current state of the world: open tickets, the last pulse's summary, and
your playbooks. Claude Code investigates the target GitHub repo **read-only** (via the
`gh` CLI inside your local clone) and replies with one structured JSON object, a
**PulseReport**: findings, ticket operations, and proposed actions.

The orchestrator — not the model — then decides what happens:

- **Safe** actions (comment on an issue/PR, add labels) execute automatically via `gh`.
- **Risky** actions (create/close issues, close PRs) queue for your approval in a local
  Next.js dashboard.

A SQLite `tickets` table is the agent's long-term memory — its internal Jira. Every
pulse's prompt includes the open tickets and recent history, so the agent picks up where
it left off instead of rediscovering the same problems every hour.

## Architecture

Monorepo (npm workspaces):

- `packages/shared` — contracts (types, PulseReport zod schema, action catalog, config
  loader) and the SQLite layer (`@pulse/shared/db`, built on `node:sqlite`).
- `packages/core` — prompt builder/parser, Claude invoker, action executor, pulse
  runner, cron scheduler, daemon, CLI.
- `packages/dashboard` — Next.js dashboard on port 4700, reading the same SQLite DB.
- `playbooks/` — markdown playbooks injected into every pulse prompt.

One pulse, end to end:

```
        cron tick / "Run now" / catch-up
                     |
                     v
 +--------------- daemon ----------------+
 |  gather state:  open tickets,         |
 |  last pulse summary, playbooks        |
 |                 |                     |
 |                 v                     |
 |          buildPulsePrompt             |
 |                 |                     |
 |                 v   (prompt on stdin) |
 |   claude -p --output-format json      |----> reads target repo clone
 |                 |                     |      (gh / git / Read, READ-ONLY)
 |                 v                     |
 |    parse PulseReport JSON (zod)       |
 |     |         |            |          |
 |     v         v            v          |
 | findings  ticketOps   proposedActions |
 |  (log)    (SQLite      |        |     |
 |            tickets)   safe    risky   |
 |                        |        |     |
 |                        v        v     |
 |                  gh exec    pending   |
 |                  (auto)     approval  |
 +---------------------------------------+
                                  |
                                  v
                     dashboard :4700  --approve-->  daemon executes via gh
```

Everything lands in SQLite (`pulses`, `findings`, `tickets`, `ticket_events`,
`actions`), so every pulse — including its raw prompt and raw model response — is
auditable in the dashboard.

## Requirements

- **Node 22.13+** (Pulse uses the built-in `node:sqlite`; no native builds).
- **Claude Code CLI** installed and logged in (`claude` on PATH; a plain
  `claude -p "hi"` should work). Pulse uses your subscription — no API key.
- **GitHub CLI** installed and authenticated (`gh auth status` succeeds) with access to
  the target repo.
- A **local clone** of the target repo (Claude Code runs inside it).

## Quickstart

Run these from the repo root:

```
npm install
npm run pulse:init          # copies pulse.config.example.json -> pulse.config.json, creates the DB
# edit pulse.config.json: repo owner/name and the path to your local clone
npm run daemon              # starts the hourly loop (leave running)
npm run dashboard           # -> http://localhost:4700
```

`pulse:init` writes `pulse.config.json` next to where you ran `npm run` (the repo root),
and — because the default `db.path` is `pulse.db`, resolved against the config file's own
directory — the SQLite file lands beside it as `<repo root>/pulse.db`. Both are already
gitignored; move them anywhere you like by editing `db.path` or passing `--config`.

Useful one-offs:

```
npm run pulse:once          # run a single pulse right now (exit code reflects outcome)
npm run pulse:status        # daemon health, last pulse, open tickets, pending approvals
```

All four scripts (`daemon`, `pulse:once`, `pulse:init`, `pulse:status`) run
`tsx packages/core/src/cli.ts <command>` from the repo root, so extra CLI flags pass
through after npm's `--` separator:

```
npm run pulse:once -- --config ../elsewhere/pulse.config.json
npm run pulse:once -- --trigger schedule
npm run pulse:once -- --help      # usage for all commands and flags (exit 0)
npm run daemon    -- --config ../elsewhere/pulse.config.json
```

Without `--config`, Pulse uses the `PULSE_CONFIG` environment variable, and failing that
searches upward from the current directory for `pulse.config.json`.

## Configuration reference (`pulse.config.json`)

Relative paths resolve against the directory containing the config file. Every field
below except `repo.*` has a default and may be omitted.

| Field | Default | Meaning |
| --- | --- | --- |
| `repo.owner` | *(required)* | GitHub owner/org of the target repo. |
| `repo.name` | *(required)* | Repo name. Actions run with `-R owner/name`. |
| `repo.path` | *(required)* | Path to your local clone; used as the working directory for the `claude` subprocess. |
| `schedule.cron` | `"0 * * * *"` | node-cron expression for the heartbeat (default: top of every hour). |
| `schedule.runOnStart` | `false` | Run a pulse immediately when the daemon starts. |
| `schedule.catchUp` | `true` | On daemon start, run a catch-up pulse if the last finished pulse is older than `catchUpAfterMs`. |
| `schedule.catchUpAfterMs` | `3900000` (65 min) | Staleness threshold for catch-up. |
| `claude.command` | `"claude"` | Command to invoke Claude Code. A string **or** a string array — e.g. `["node", "packages/core/test/fixtures/mock-claude.mjs"]` to substitute a test double. |
| `claude.model` | *(unset)* | Optional `--model` override; omit to use your CLI default. |
| `claude.maxTurns` | `40` | `--max-turns` cap for the headless session. |
| `claude.timeoutMs` | `900000` (15 min) | Hard timeout; on expiry the process tree is killed and the pulse is recorded as `timeout`. |
| `claude.allowedTools` | *(the enumerated read-only list below)* | `--allowedTools` rules for the headless session. In `claude -p` there is no human to answer a permission prompt, so every entry here is auto-approved — which is why the `gh` entries are individual read-only subcommands, never a blanket `Bash(gh:*)`. |
| `claude.disallowedTools` | *(the write-verb deny list below)* | `--disallowedTools` rules. Deny beats allow in Claude Code, so these stay blocked even if you widen `allowedTools`. |
| `claude.extraArgs` | `[]` | Extra argv appended to the `claude` invocation. |
| `gh.command` | `"gh"` | Command used to execute actions. String **or** string array (e.g. `["node", ".../mock-gh.mjs"]` for offline testing). |
| `limits.maxOpenTicketsInPrompt` | `30` | Max open tickets rendered in the prompt's memory section; any beyond that are summarized as `(N more open tickets not shown)` using the real store count. |
| `limits.maxClosedTicketsInPrompt` | `10` | Max recently-closed tickets (keys + titles) shown; the remainder is likewise reported as a count (including when this is `0`). |
| `limits.maxTicketBodyChars` | `500` | Each ticket body is truncated to this many characters in the prompt. |
| `limits.maxPlaybookChars` | `24000` | Total character budget for playbooks in the prompt. |
| `limits.maxSafeActionsPerPulse` | `10` | After this many safe actions have executed in one pulse, further safe actions are demoted to pending approval. |
| `db.path` | `"pulse.db"` | SQLite database file. Relative to the config file, so the default puts it in the repo root. |
| `playbooksDir` | `"playbooks"` | Directory of `.md` playbooks injected into every prompt. |

### Tool permission defaults

These are the exact defaults (`DEFAULT_ALLOWED_TOOLS` / `DEFAULT_DISALLOWED_TOOLS` in
`packages/shared/src/config.ts`). Setting either key in `pulse.config.json` **replaces**
that list wholesale — it does not merge.

```jsonc
// claude.allowedTools — auto-approved, read-only
[
  "Bash(gh issue list:*)",
  "Bash(gh issue view:*)",
  "Bash(gh pr list:*)",
  "Bash(gh pr view:*)",
  "Bash(gh pr diff:*)",
  "Bash(gh pr checks:*)",
  "Bash(gh run list:*)",
  "Bash(gh run view:*)",
  "Bash(gh label list:*)",
  "Bash(gh search:*)",
  "Bash(gh repo view:*)",
  "Bash(git log:*)",
  "Bash(git diff:*)",
  "Bash(git show:*)",
  "Read",
  "Grep",
  "Glob"
]

// claude.disallowedTools — deny beats allow, defense in depth
[
  "Bash(gh api:*)",
  "Bash(gh issue create:*)",
  "Bash(gh issue close:*)",
  "Bash(gh issue edit:*)",
  "Bash(gh issue comment:*)",
  "Bash(gh issue delete:*)",
  "Bash(gh pr create:*)",
  "Bash(gh pr close:*)",
  "Bash(gh pr edit:*)",
  "Bash(gh pr merge:*)",
  "Bash(gh pr comment:*)",
  "Bash(gh pr review:*)",
  "Bash(gh release:*)",
  "Bash(gh secret:*)",
  "Bash(gh variable:*)",
  "Bash(gh workflow:*)",
  "Bash(gh label create:*)",
  "Bash(gh label edit:*)",
  "Bash(gh label delete:*)",
  "Bash(gh repo edit:*)",
  "Bash(gh repo delete:*)",
  "Bash(gh gist:*)"
]
```

`gh api` is deliberately absent from the allow list *and* present on the deny list: it
writes via `-X` / `--method` / `-f`, so no pattern over its arguments is safely read-only.

## How a pulse works

1. **Claim** — one atomic step does the overlap guard *and* creates the `running` row,
   under a single SQLite write transaction, recording the trigger
   (`schedule` / `manual` / `startup`). If another process already holds a running pulse,
   this trigger is skipped and that pulse's id is returned. The same transaction expires
   a `running` row that started longer ago than `claude.timeoutMs` + 5 min grace — an
   abandoned pulse cannot wedge the loop (see *Crash recovery* below).
2. **Gather** — open tickets, recently closed tickets, the last pulse's summary, and the
   playbook `.md` files are loaded.
3. **Prompt** — everything is assembled into one deterministic prompt (role preamble,
   ticket memory, last pulse summary, playbooks, the action catalog, and strict output
   instructions with a concrete PulseReport example). The prompt is stored on the pulse
   row.

   The ticket-memory section is capped by `limits.maxOpenTicketsInPrompt` /
   `maxClosedTicketsInPrompt`, and when tickets are held back it says so with the **true**
   remaining count — `(15 more open tickets not shown)`, counted against the whole store
   rather than against the already-capped query. The agent therefore knows its memory is
   partial and can avoid re-filing duplicates of tickets it was not shown.
4. **Invoke** — `claude -p --output-format json --max-turns N --allowedTools ...
   --disallowedTools ...` runs inside your repo clone; the prompt goes over stdin.
   Timeout or spawn failure finishes the pulse as `timeout` / `error`.
5. **Parse** — the final message must contain exactly one JSON object matching the
   PulseReport schema. If extraction or zod validation fails, the pulse is recorded as
   `parse_error` and the raw response is kept for inspection.
6. **Findings** are persisted.
7. **Ticket ops** are applied in order (create / update / close). An op referencing an
   unknown PL-key becomes a warning finding; the pulse continues.
8. **Proposed actions** are validated against the catalog. Invalid ones are recorded as
   `skipped`. Safe ones execute immediately via `gh` (up to the per-pulse cap — overflow
   is demoted to `pending_approval`). Risky ones are queued as `pending_approval`.
9. The pulse finishes `success` with a summary and stats (turns, duration, cost).

Any unexpected throw finishes the pulse as `error` — the daemon never dies from one bad
pulse.

### Crash recovery

A pulse row is closed out by the process that owns it, and three independent mechanisms
cover the cases where that process can't:

- **`pulse once` interrupted** — Ctrl+C (or `SIGTERM`) is caught, the in-flight pulse row
  is finished as `error: interrupted by signal (SIGINT)`, the DB is closed, and the
  process exits 130 (143 for `SIGTERM`).
- **The claim self-heals** — a `running` row older than `claude.timeoutMs` + 5 min grace
  is expired inside the very transaction that starts the next pulse. So even if nothing
  else ever runs, the *next* pulse from any source clears the orphan and proceeds.
- **The daemon reaps continuously** — recovery runs at daemon start **and on every poll
  tick** (~10 s), not only at startup: stale `running` pulses use the same cutoff, and
  actions stuck in `executing` are failed once they are older than the gh timeout (60 s)
  plus the same 5 min grace. Both cutoffs are recomputed from the current time on each
  sweep and sit past the maximum lifetime of a live operation, so a healthy row belonging
  to another process is never touched.

Between them, no pulse stays `running` and no action stays `executing` indefinitely — a
hard-killed or hung process is cleaned up by the next tick or the next pulse, whichever
comes first, without waiting for a daemon restart.

## The safety model

- **Whitelist, not trust.** The model can only *propose* actions. The catalog in
  `packages/shared/src/action-defs.ts` is the complete list of action types the
  orchestrator will ever run; anything else is recorded as `skipped`.
- **The registry decides risk, not the model.** Each catalog entry is classified
  `safe` (issue/PR comments, adding labels) or `risky` (creating issues, closing
  issues/PRs). Whatever the model claims, classification comes from the registry.
- **Params are zod-validated** against each action's schema before anything runs;
  failures are recorded with the validation error. Bodies and comments cap at **25,000
  characters** (`MAX_BODY_CHARS`): Windows caps an entire command line at 32,767
  characters and a body travels to `gh` as an argv entry, so anything larger could never
  be spawned — it is recorded as a `skipped` validation failure instead of blowing up at
  spawn time.
- **Approval flow.** Risky actions sit in `pending_approval` until you approve or reject
  them in the dashboard. The dashboard only flips the status; the **daemon** performs
  the execution in its poll loop, with an atomic claim so an action can never run twice.
- **Rate limiting.** After `maxSafeActionsPerPulse` safe executions in a single pulse,
  the rest are demoted to approval — a runaway report can't spam your repo.
- **Auditability.** Every action row keeps its params, reason, status, result/stderr,
  and timestamps; every pulse keeps its full prompt and raw response.
- `gh` is always invoked with an args array, never shell string interpolation.
- **Read-only is enforced at the tool-permission layer, not just by instructions.** The
  prompt tells the session to investigate read-only, but the prompt is not the guarantee —
  it reads untrusted issue and PR text, so it must not be the only thing standing between
  that text and your credentials. `--allowedTools` lists individual read-only `gh`
  subcommands (`gh issue list`, `gh pr diff`, `gh run view`, …), so a write like
  `gh pr merge` is not auto-approved; with no human present in `claude -p` to answer a
  permission prompt, an un-allowed tool call simply does not run. The earlier blanket
  `Bash(gh:*)` rule silently auto-approved every write verb `gh` has, which would have
  routed around the approval gate this whole product exists for.
- **Deny list as defense in depth.** `--disallowedTools` blocks the write verbs outright:
  `gh api`; every `gh issue` and `gh pr` write verb (create, close, edit, comment, delete,
  merge, review); `gh release`, `gh secret`, `gh variable`, `gh workflow`; label
  create/edit/delete; `gh repo edit`/`delete`; and `gh gist`. Deny rules beat allow rules
  in Claude Code, so these stay blocked even if someone widens `allowedTools` in their own
  `pulse.config.json`.
- **Writes go through the orchestrator, never the model's own shell.** Every mutation of
  your repo happens in the action executor, after registry classification, zod validation
  and (for risky actions) your approval.

## Dashboard tour (http://localhost:4700)

- **`/` Overview** — daemon online/offline badge (from its heartbeat), last pulse card,
  open-ticket and pending-approval counts, and a **Run pulse now** button (queues a
  request the daemon picks up within ~10 s).
- **`/pulses`** and **`/pulses/[id]`** — pulse history; per pulse: summary, findings,
  ticket ops, actions with status, and the raw prompt/response in collapsible sections.
- **`/tickets`** and **`/tickets/[id]`** — the agent's memory. Filter by status, read
  the full event timeline, add human comments, or close tickets yourself.
- **`/approvals`** — the pending queue with each action's type, params, and the model's
  reason, oldest first (the order the daemon executes them in). The heading shows the
  **true** pending count, matching the sidebar badge and the overview stat; if the queue
  is longer than one page (100), a notice says so rather than letting a backlog look
  exactly 100 deep forever. Below: **Recent decisions**, the last 25 decided or executed
  actions ordered by *decision* recency (`decided_at`, else `executed_at`, else
  `created_at`) — an action proposed days ago and approved a second ago shows up at the
  top instead of being buried behind everything proposed since.
- **`/playbooks`** — exactly the files the prompt injects, in the same order: `.md` only,
  sorted by filename code units, each named without its `.md` suffix. It mirrors the
  pulse's own gather step, so a file listed here is one the agent actually received.

## Playbooks

Playbooks are `.md` files directly inside `playbooksDir` (no recursion, no other
extensions), included in every prompt (up to `maxPlaybookChars` total) in filename order.
Ship three by default:

- `01-triage-new-issues.md` — label and track new issues.
- `02-stale-prs.md` — nudge stalled PRs, at most once per PR per week.
- `03-ci-health.md` — watch default-branch CI, track breakage and flakes.

Writing your own: copy the shared structure — **Goal**, **When to act**, **How to
investigate** (concrete read-only `gh` commands), **What to record** (finding severity
guidance + when to create/update/close Pulse tickets), **What to propose** (which
catalog action types apply), **Guardrails** (anti-spam rules). Keep each under ~120
lines; remind the agent to check its existing open tickets first and reference them by
PL-key instead of duplicating; only ever reference catalog action types. Numbered
filename prefixes control ordering in the prompt.

## Testing

```
npm test          # all workspaces (Vitest)
npm run typecheck # tsc --noEmit across workspaces
npm run smoke     # offline end-to-end pulse using mock-claude / mock-gh fixtures
```

Everything runs fully offline: the fixtures in `packages/core/test/fixtures/`
(`mock-claude.mjs`, `mock-gh.mjs`) stand in for the real binaries, and clocks/spawners
are injectable throughout. No test ever needs the real `claude` or `gh`.

## Troubleshooting

- **`ExperimentalWarning: SQLite is an experimental feature`** on stderr — harmless;
  `node:sqlite` is built in but still flagged experimental in Node 22.
- **Dashboard shows daemon "offline"** — the daemon writes a heartbeat every ~10 s; the
  badge goes stale after 90 s. Start (or restart) it with `npm run daemon`.
- **`claude` or `gh` not found** — check they're on the PATH of the shell running the
  daemon, or set `claude.command` / `gh.command` to an explicit command array
  (e.g. `["C:\\Users\\me\\AppData\\...\\claude.cmd"]`).
- **Pulse ended `parse_error`** — the model's final message wasn't a valid PulseReport.
  The raw response is stored on the pulse row: open `/pulses/[id]` and expand the raw
  response to see what it actually said.
- **Pulse ended `timeout`** — raise `claude.timeoutMs` or lower `claude.maxTurns`; the
  partial session is discarded, and nothing was executed.
- **No config found** — run `npm run pulse:init` from the repo root, or point Pulse at an
  existing file with `npm run pulse:once -- --config <path>` (the `--` is npm's separator
  and is required for the flag to reach the CLI), or set `PULSE_CONFIG`.
- **The agent says it couldn't run a `gh` command** — `claude.allowedTools` is an
  enumerated list of read-only subcommands, so anything not on it (including harmless
  read-only commands nobody thought of, like `gh cache list`) is refused, with no human
  around to approve it. Add the specific read-only pattern to `claude.allowedTools` —
  remembering that setting the key replaces the default list, so copy the defaults above
  and append. Never re-widen it to `Bash(gh:*)`: that auto-approves every write verb `gh`
  has. If a pattern you added still has no effect, check it isn't matched by
  `claude.disallowedTools` — deny wins.
- **A pulse looks stuck in `running`** — nothing else runs while it is held, but nothing
  stays held: the daemon's poll loop expires it once it is older than
  `claude.timeoutMs` + 5 min, and so does the next pulse's claim. `npm run pulse:status`
  shows the last finished pulse; the `/pulses` page shows the expired row with its
  `Stale running pulse marked failed (stale recovery)` error.

## v1 non-goals

Single repo, single user, local only. No multi-repo, no auth/multi-user, no cloud
deployment, no email/notifications, no vector search. The loop is deliberately simple:
one hourly pulse, one SQLite file, one dashboard on localhost.

## CRUD learning course

Start with the [personal workspace upskilling course](astraupskill/README.md) for the actual HTTP-to-SQLite path, boundary checks, tests, exercises and worked solutions.

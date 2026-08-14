# Pulse — local loop orchestrator with ticket memory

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

```
npm install
npm run pulse:init          # copies pulse.config.example.json -> pulse.config.json, creates the DB
# edit pulse.config.json: repo owner/name and the path to your local clone
npm run daemon              # starts the hourly loop (leave running)
npm run dashboard           # -> http://localhost:4700
```

Useful one-offs:

```
npm run pulse:once          # run a single pulse right now (exit code reflects outcome)
npm run pulse:status        # daemon health, last pulse, open tickets, pending approvals
```

All commands accept `--config <path>`; otherwise Pulse uses `PULSE_CONFIG` or searches
upward from the current directory for `pulse.config.json`.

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
| `claude.allowedTools` | `["Bash(gh:*)", "Bash(git log:*)", "Bash(git diff:*)", "Bash(git show:*)", "Read", "Grep", "Glob"]` | `--allowedTools` whitelist for the headless session — read-only investigation tools. |
| `claude.extraArgs` | `[]` | Extra argv appended to the `claude` invocation. |
| `gh.command` | `"gh"` | Command used to execute actions. String **or** string array (e.g. `["node", ".../mock-gh.mjs"]` for offline testing). |
| `limits.maxOpenTicketsInPrompt` | `30` | Max open tickets included in the prompt's memory section. |
| `limits.maxClosedTicketsInPrompt` | `10` | Max recently-closed tickets (keys + titles) shown. |
| `limits.maxTicketBodyChars` | `500` | Each ticket body is truncated to this many characters in the prompt. |
| `limits.maxPlaybookChars` | `24000` | Total character budget for playbooks in the prompt. |
| `limits.maxSafeActionsPerPulse` | `10` | After this many safe actions have executed in one pulse, further safe actions are demoted to pending approval. |
| `db.path` | `"pulse.db"` | SQLite database file. |
| `playbooksDir` | `"playbooks"` | Directory of `.md` playbooks injected into every prompt. |

## How a pulse works

1. **Overlap guard** — if a pulse is already running, the new trigger is skipped.
2. A `pulses` row is created (`running`), recording the trigger
   (`schedule` / `manual` / `startup`).
3. **Gather** — open tickets, recently closed tickets, the last pulse's summary, and the
   playbook files are loaded.
4. **Prompt** — everything is assembled into one deterministic prompt (role preamble,
   ticket memory, last pulse summary, playbooks, the action catalog, and strict output
   instructions with a concrete PulseReport example). The prompt is stored on the pulse
   row.
5. **Invoke** — `claude -p --output-format json --max-turns N --allowedTools ...` runs
   inside your repo clone; the prompt goes over stdin. Timeout or spawn failure finishes
   the pulse as `timeout` / `error`.
6. **Parse** — the final message must contain exactly one JSON object matching the
   PulseReport schema. If extraction or zod validation fails, the pulse is recorded as
   `parse_error` and the raw response is kept for inspection.
7. **Findings** are persisted.
8. **Ticket ops** are applied in order (create / update / close). An op referencing an
   unknown PL-key becomes a warning finding; the pulse continues.
9. **Proposed actions** are validated against the catalog. Invalid ones are recorded as
   `skipped`. Safe ones execute immediately via `gh` (up to the per-pulse cap — overflow
   is demoted to `pending_approval`). Risky ones are queued as `pending_approval`.
10. The pulse finishes `success` with a summary and stats (turns, duration, cost).

Any unexpected throw finishes the pulse as `error` — the daemon never dies from one bad
pulse, and no pulse is left `running` forever.

## The safety model

- **Whitelist, not trust.** The model can only *propose* actions. The catalog in
  `packages/shared/src/action-defs.ts` is the complete list of action types the
  orchestrator will ever run; anything else is recorded as `skipped`.
- **The registry decides risk, not the model.** Each catalog entry is classified
  `safe` (issue/PR comments, adding labels) or `risky` (creating issues, closing
  issues/PRs). Whatever the model claims, classification comes from the registry.
- **Params are zod-validated** against each action's schema before anything runs;
  failures are recorded with the validation error.
- **Approval flow.** Risky actions sit in `pending_approval` until you approve or reject
  them in the dashboard. The dashboard only flips the status; the **daemon** performs
  the execution in its poll loop, with an atomic claim so an action can never run twice.
- **Rate limiting.** After `maxSafeActionsPerPulse` safe executions in a single pulse,
  the rest are demoted to approval — a runaway report can't spam your repo.
- **Auditability.** Every action row keeps its params, reason, status, result/stderr,
  and timestamps; every pulse keeps its full prompt and raw response.
- `gh` is always invoked with an args array (never shell string interpolation), and the
  headless Claude session is limited to read-only tools via `allowedTools`.

## Dashboard tour (http://localhost:4700)

- **`/` Overview** — daemon online/offline badge (from its heartbeat), last pulse card,
  open-ticket and pending-approval counts, and a **Run pulse now** button (queues a
  request the daemon picks up within ~10 s).
- **`/pulses`** and **`/pulses/[id]`** — pulse history; per pulse: summary, findings,
  ticket ops, actions with status, and the raw prompt/response in collapsible sections.
- **`/tickets`** and **`/tickets/[id]`** — the agent's memory. Filter by status, read
  the full event timeline, add human comments, or close tickets yourself.
- **`/approvals`** — the pending queue with each action's type, params, and the model's
  reason. Approve or reject; below, the decided/executed history with results and
  errors.
- **`/playbooks`** — the playbook files currently being injected into prompts.

## Playbooks

Playbooks are plain markdown files in `playbooksDir`, included in every prompt (up to
`maxPlaybookChars` total). Ship three by default:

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
- **No config found** — run `npm run pulse:init`, pass `--config <path>`, or set the
  `PULSE_CONFIG` environment variable.

## v1 non-goals

Single repo, single user, local only. No multi-repo, no auth/multi-user, no cloud
deployment, no email/notifications, no vector search. The loop is deliberately simple:
one hourly pulse, one SQLite file, one dashboard on localhost.

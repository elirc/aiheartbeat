# Blind code review — Pulse orchestrator (60 minutes)

You are the reviewer on a PR that merges the current `master` branch of this
repo into a team's shared fork. Nobody has told you what's wrong with it —
find out.

## Scope

Review these paths (skip `packages/dashboard/lib/workspace*`,
`packages/dashboard/app/api/workspace/`, and `packages/dashboard/app/{applications,tasks,projects}` —
that's the unrelated personal-workspace feature, not the agent loop):

- `packages/shared/src/config.ts` (allow/deny tool lists, limits)
- `packages/shared/src/action-defs.ts`
- `packages/shared/src/db/*.ts` (pulses, actions, connection)
- `packages/core/src/claude/invoke.ts`
- `packages/core/src/actions/{gh,execute}.ts`
- `packages/core/src/pulse/{runner,gather}.ts`
- `packages/core/src/daemon.ts`
- `packages/core/src/prompt/{build,parse}.ts`
- `packages/dashboard/lib/actions.ts` (the approve/reject server actions)

## What this system does, in one paragraph

Once an hour a daemon shells out to headless Claude Code (`claude -p`)
against a real GitHub repo clone, using your logged-in Claude Code
subscription. The prompt hands the model open tickets, the last pulse's
summary, and markdown playbooks — all of which can contain attacker text if
someone opens a malicious issue on the target repo, since the agent reads
issues/PRs read-only as part of its investigation. The model replies with one
JSON `PulseReport`: findings, ticket operations, and **proposed actions**
(comment on an issue, close a PR, etc). The orchestrator, not the model,
decides whether a proposed action executes immediately (`safe`) or waits for
a human click in the dashboard (`risky`).

## Task

1. Read the scoped files. Don't run the code yet — this is a *review*, not
   a debug session.
2. Write down every finding you'd raise on this PR, ranked
   **P0 (ships a real incident) → P3 (nit)**. For each: file:line, what's
   wrong, why it matters in production, and what you'd ask the author to do
   about it.
3. Pay special attention to the **agentic-engineering surface**: what stops
   text the model reads (an issue body, a PR title, a playbook someone
   edited) from turning into an action the model *takes*? What happens if
   the `claude` subprocess never exits? What happens if two triggers (a cron
   tick, a manual "run now," a second daemon) fire at once? What happens if
   the model's JSON lies about what it did?
4. Note anything that looks like an **old-AI-generated smell**: a fake
   integration, a test with no real assertion, a hardcoded secret or
   fallback, a missing transaction boundary, boilerplate that doesn't match
   what the docs claim.

When you're done, compare against `_answers/review.md` using
`review/COMPARE.md`.

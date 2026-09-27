# Study guide: Pulse orchestrator (aiheartbeat)

*Audience: a junior engineer with shaky fundamentals who wants to learn to direct, constrain and verify coding agents.
Tier: DRILL (agentic engineering). Written B08, 2026-09-26. Everything here points at material that already exists in
`training/` or in the code; concepts live once in the central curriculum and are linked, not re-taught.*

## What this app is and why it's in the portfolio
Once an hour a daemon (`packages/core/src/daemon.ts`) shells out to headless Claude Code (`claude -p`, spawned in
`packages/core/src/claude/invoke.ts`) against a real GitHub repo. The model reads issues and PRs, replies with a JSON
`PulseReport` (`packages/core/src/prompt/parse.ts`), and the **orchestrator, not the model**, decides whether each proposed
action runs now (`safe`) or waits for a human click in the dashboard (`risky`, `packages/shared/src/action-defs.ts`).
It is in the portfolio because it is the only project that is *itself* an agent harness: every lesson about "how do you let
an agent act without letting it do damage" is visible in ~15k lines you can read in a week.

It is also the repo where **an agent really did destroy source files during this apprenticeship** (B04, see
`Desktop\opusorganize\batch4report\REPORT.md` §1). That incident is the centerpiece of `01-agentic-practice.md`.

## Prerequisites (do these first, ~1 evening each)
1. **Verifying code you didn't write** — [curriculum 05](../../opusorganize/apprenticeship/curriculum/05-verify-before-trust.md).
   The verification ladder is the spine of every session below.
2. **Agent-harness safety** — [curriculum 15 §5–6](../../opusorganize/apprenticeship/curriculum/15-llm-features-in-production.md)
   (prompt injection as trust levels; least-privilege tools, tree-killing timeouts, human gates).
3. **Check-then-act races** — [curriculum 03](../../opusorganize/apprenticeship/curriculum/03-concurrency-races.md), then read
   `claimPulseStart` in `packages/shared/src/db/pulses.ts` and `claimAction` in `packages/shared/src/db/actions.ts`.
4. **Characterization tests** — [curriculum 04](../../opusorganize/apprenticeship/curriculum/04-characterization-tests.md);
   see the house style in `packages/core/src/prompt/parse.test.ts`.
5. **Node child processes** — read `invokeClaude` in `packages/core/src/claude/invoke.ts` top to bottom, including the win32
   `.cmd` shim / `shell: true` comment and `killTree`. You need to know what `child.unref()` does *not* do.
6. **Windows filesystem links** — know that npm workspaces (`package.json` → `"workspaces": ["packages/*"]`) link
   `node_modules/@pulse/*` to `packages/*`, and on Windows those links are **directory junctions**. Session 1 makes this concrete.

## Before you run anything
- `node_modules` was removed from this repo after B04. Run `npm ci` once at the repo root before any test session.
  **Never** "clean" it with `rm -rf` / `Remove-Item -Recurse` — that is exactly how B04 deleted `packages/*`. If an install is
  broken, delete nothing: re-run `npm ci`, or ask for help.
- The four files `README.md`, `packages/dashboard/app/api/workspace/route.ts`, `packages/dashboard/lib/workspace-store.ts`,
  `packages/dashboard/lib/workspace-store.test.ts` hold the owner's **uncommitted** work. Do not check out branches in this
  working tree; use `git worktree add` into a scratch folder, or read diffs with `git diff master <branch>`.

## Study route (9 sessions, ~10 h)
Legend: **BY HAND** = you, no agent. **DELEGATE** = hand to a coding agent, then verify with the checklist in
`01-agentic-practice.md`.

| # | Session (time) | Exact material | Do vs. delegate | Exit criterion (verifiable) |
|---|---|---|---|---|
| 1 | Map the harness (60 min) | `DESIGN.md`, `packages/core/src/pulse/runner.ts` (action loop ~L315–380), `action-defs.ts`, `config.ts` | BY HAND: read and draw the path from `claude -p` stdout to a `gh` call. DELEGATE: after drawing, ask an agent for the same diagram and diff it against yours — every disagreement gets settled by reading the code, not by trusting either. | You can draw, without notes, the 5 hops: invoke → parse → validate (`validateProposedAction`) → risk from `ACTION_DEFS` → `insertAction` status. |
| 2 | On-ramp (75 min) | `learn/00-onramp.md` exercises 1–6 | BY HAND: all predictions on paper first. DELEGATE: none. | ≥5/6 match `learn/_answers/00-onramp.md`. |
| 3 | On-ramp + first test (75 min) | `00-onramp.md` exercises 7–10 | BY HAND: write the characterization test yourself. DELEGATE: ask an agent to *review* your test for missing cases, then decide which suggestions are real. | Your `argv-from-config.test.ts` passes on `master` (`cd packages/core && npx vitest run src/claude/argv-from-config.test.ts`) and you can answer ex. 10c without notes. |
| 4 | Blind review (80 min) | `training/review/EXERCISE.md` → `COMPARE.md` → `training/_answers/review.md` | BY HAND: the whole review. An agent review here would teach you nothing. | You found ≥2 of the 4 P1s and can explain P1-1 (last-fence spoofing) in your own words. |
| 5 | Incident 001 (60 min) | `training/incidents/001-gh-write-allowlist-leak.md`, branch `training/incidents/001-gh-write-allowlist-leak` | BY HAND: hypothesis before `git diff master <branch>`; diagnosis. DELEGATE: none yet. | `npx vitest run src/config.test.ts` in `packages/shared` on a worktree of the branch shows 8 pass / 1 fail, and you predicted which test before running. |
| 6 | Incident 002 (60 min) | `training/incidents/002-timeout-no-kill.md`, branch `training/incidents/002-timeout-no-kill` | BY HAND: reconcile the "process tree killed" log with reality. | `npx vitest run src/claude/invoke.test.ts` in `packages/core` shows 45/5; you can say why the 6th timeout test ("hang mode…") still passes. |
| 7 | Agent drills A+B (90 min) | `learn/01-agentic-practice.md` Drill 1 (the real B04 data-loss) | BY HAND: timeline, root cause, the constraint spec. DELEGATE: the read-only junction-audit script — then review it. | Your spec would have blocked the B04 command (rubric in `learn/_answers/01-agentic-practice.md`); recovered-file hashes verified. |
| 8 | Agent drills C–D (90 min) | `01-agentic-practice.md` Drills 2–4 | BY HAND: specs + adversarial review. DELEGATE: the implementation. | Each agent diff passes the verification checklist; you rejected at least one agent claim with evidence. |
| 9 | Interview kit (60 min) | `training/interview/TECHNICAL_QUESTIONS.md`, `PROJECT_STORIES.md`; model answers in `training/_answers/interview-technical.md` (added B08) | BY HAND: answer all 10 with file:line before opening answers. Story 3 must use the B04 data-loss drill. | ≥7/10 answers cite the same file as the model answer; you can tell the B04 story in 2 minutes. |

## How you know you're done here
- You can explain, cold, the four layers between attacker text in an issue and a real `gh` write (tool allow/deny lists →
  JSON-only action channel → `ACTION_DEFS` risk registry → human approval + `claimAction`).
- You have written one agent-constraint spec that you would actually paste into a real agent brief, and it names the B04
  failure mode (recursive delete through junctions) and a non-destructive alternative.
- You have *rejected* agent output at least once for a reason a test did not catch.

## Where to go next
- **Next in the competency graph: `Desktop\gitvg\relay`** (durable execution, [curriculum 18](../../opusorganize/apprenticeship/curriculum/18-durable-execution.md)).
  Pulse's `claimPulseStart` stale-row sweep and `failStaleExecutingActions` are hand-rolled leases; relay teaches leases and
  timers properly.
- Then apply the agent-direction habits for real on **gitjira-app** (the portfolio's NOW item: a real AWS deploy).

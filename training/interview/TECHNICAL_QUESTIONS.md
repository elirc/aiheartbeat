# TECHNICAL_QUESTIONS — Pulse orchestrator

Ten questions, all specific to this repo, themed around this batch's focus:
**how do you safely run coding agents in automation.** Answer from the code,
not from general knowledge — every question below has a real, checkable
answer in this repo. No sealed answer file for these; the code is the
answer key. If you can't cite a file/line, you don't have the answer yet.

1. **Permission boundary.** `packages/shared/src/config.ts` defines
   `DEFAULT_ALLOWED_TOOLS` and `DEFAULT_DISALLOWED_TOOLS` for the headless
   `claude -p` session. Why does the deny list exist at all, given the
   allow list is already supposedly "read-only subcommands only"? What
   specific mistake does the deny list protect against that a careful
   allow list alone wouldn't? (Cite the code comment that answers this,
   then explain it in your own words as if the comment didn't exist.)

2. **Trust boundary.** The model reads issue and PR bodies on the target
   repo as part of its investigation (`Bash(gh issue view:*)` etc. are
   allowed). Walk through exactly what stops an external contributor who
   opens a malicious issue from getting Pulse to take a destructive action
   on the repo. Name every layer, in order, that attacker-controlled text
   has to pass through before it could become a real `gh` write.

3. **Risk classification.** Why is `risk: ActionRisk` a field on
   `ActionDef` in `packages/shared/src/action-defs.ts` (decided by the
   codebase's own static registry) instead of a field the model sets on
   its own `ProposedAction`? What would break if you moved risk
   classification into the model's output schema?

4. **Output parsing.** `packages/core/src/prompt/parse.ts` extracts a
   `PulseReport` from the model's final message by scanning for the last
   fenced ` ```json ` block. What's the failure mode this leaves open, and
   what would you change about the contract between the orchestrator and
   `claude -p` to close it? (This is incident-review material — see
   `training/_answers/review.md` P1-1 if you're stuck, but try first.)

5. **Concurrency.** `claimPulseStart` in `packages/shared/src/db/pulses.ts`
   wraps a read-decide-insert sequence in one `BEGIN IMMEDIATE`
   transaction. Explain precisely what could go wrong if it were instead
   implemented as a plain `getRunningPulse()` followed by a plain
   `createPulse()` — two separate statements, no transaction. Who could
   trigger the two overlapping callers in practice (name two real
   triggers from this codebase, not a hypothetical)?

6. **Timeout and kill.** `invokeClaude` in `packages/core/src/claude/invoke.ts`
   spawns the `claude` subprocess and sets a `setTimeout` for
   `opts.timeoutMs`. On win32, why does the timeout handler call
   `taskkill /pid <pid> /T /F` instead of just `child.kill()`? What's
   different about how the `claude` CLI is spawned on Windows that makes
   `child.kill()` alone insufficient?

7. **Human-in-the-loop.** Trace what happens to a `risky` action from the
   moment the model proposes it to the moment `gh` actually runs, through
   every file it touches
   (`runner.ts` → `db/actions.ts` → the dashboard → `daemon.ts`). At which
   exact step could a human's approval be bypassed if one guard in this
   chain were missing, and which guard is it?

8. **Cost / runaway limits.** Name every mechanism in this codebase that
   bounds how much a single pulse can cost or do:
   `claude.maxTurns`, `claude.timeoutMs`, `limits.maxSafeActionsPerPulse`,
   the `MAX_BODY_CHARS` cap, the `maxOpenTicketsInPrompt`/
   `maxTicketBodyChars` prompt caps. For each, say what specific runaway
   scenario it prevents. Which of these, if doubled, would you be
   comfortable approving without further review, and which would you push
   back on?

9. **Failure handling.** `runner.ts`'s `runPulse` has a top-level
   `try/catch` around the entire pulse. What's the one invariant the
   function's own doc comment promises ("NEVER leaves a pulse row in
   status 'running'")? Why does that specific invariant matter more here
   than in a typical request handler — what would a violation of it do to
   *every subsequent* pulse, not just the failed one?

10. **Verifying agent output before merging.** You're reviewing a PR an
    agent produced against this repo (maybe your own incident fix). What
    specific checks from the master checklist would you run here — beyond
    "read the diff"? Name at least: which test file(s) you'd run first
    given what changed, what you'd grep for to rule out a fake/placeholder
    implementation, and how you'd confirm a DB migration (if any) is
    reversible. Ground each answer in this repo's actual test/migration
    setup (`packages/shared/src/db/connection.ts` `MIGRATIONS`, the
    `vitest` per-package test scripts).

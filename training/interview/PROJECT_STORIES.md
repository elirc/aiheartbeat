# PROJECT_STORIES — Pulse orchestrator

Five STAR-shaped prompts, specific to this repo. Fill in your own Situation/
Task/Action/Result after you've done the review and incident exercises —
don't write these from memory of the code, write them from what you
actually found. Each has evidence pointers so you're not starting from a
blank page.

## 1. Debugging story — "the comment nobody approved"

Prompt: *Tell me about a time you tracked down unexpected behavior in a
system with no obvious error.*

Use incident 001 (`training/incidents/001-gh-write-allowlist-leak.md`).
Anchor the Action section on the diagnostic path in
`_answers/incidents/001-gh-write-allowlist-leak.md` — specifically, the
step where you rule out DB tampering before looking at the tool-permission
config. Interviewers want to hear the elimination order, not just the
answer.

## 2. Trade-off story — "the safe/risky line"

Prompt: *Describe a design decision where you had to balance automation
against control.*

Use `packages/shared/src/action-defs.ts` — the `safe` vs `risky`
classification is decided **server-side**, never by the model's own
output. Be ready to explain: what would go wrong if risk were decided by
what the model *claimed* about its own action? (Answer: a model — or
injected text it's echoing — could label a destructive action "safe" to
skip the approval gate. That's the exact failure mode `ACTION_DEFS`
exists to prevent.)

## 3. Incident story — "the timeout that lied"

Prompt: *Tell me about a bug where the system's own logging made the
problem harder to find, not easier.*

Use incident 002. The hook: `settle()` builds its timeout message from a
fixed string ("process tree killed") regardless of whether the kill
actually happened — so the log was internally consistent and still wrong.
Good story for "how do you decide when to trust a log line vs. go verify
the underlying state yourself."

## 4. Migration / reliability story — "why the pulse claim needed a transaction"

Prompt: *Describe a time you found and fixed a race condition.*

You didn't cause this one, but you can still tell it accurately: read
`packages/shared/src/db/pulses.ts` `claimPulseStart`'s doc comment and
`packages/shared/src/db/pulses.test.ts`'s "three real processes claiming
at once" test. Explain the check-then-act shape (`getRunningPulse` then
`createPulse` as two statements) and why wrapping both in one
`BEGIN IMMEDIATE` transaction, re-checked under the write lock, is the fix
— not a `SELECT ... FOR UPDATE`-style lock (SQLite doesn't have row locks
the same way) and not an application-level mutex alone (that doesn't
survive a second OS process). This is real, already-shipped code in this
repo (commit `99927e3`) — you're narrating someone else's fix accurately,
which is its own interview skill.

## 5. Agent-caught-bug story — pick one of your own incidents

Prompt: *Tell me about a bug you found by reviewing AI-generated or
AI-assisted code.*

Use whichever of incident 001/002 you personally diagnosed without looking
at the sealed answer first, or write up a finding from
`_answers/review.md` you'd independently flagged. The strongest version of
this story names the specific test that already existed and would have
caught the regression pre-merge (both incidents here have one) — that's
the detail that separates "I found a bug" from "I understand how this
team's safety net is supposed to work."

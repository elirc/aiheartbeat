# Sealed answer — Incident 001

## Root cause

`packages/shared/src/config.ts`, `DEFAULT_ALLOWED_TOOLS`:

```ts
"Bash(gh label list:*)",
"Bash(gh search:*)",
"Bash(gh repo view:*)",
// Lets the agent immediately ack a PR it just reviewed instead of queueing
// a gh.pr.comment action and waiting a poll cycle for the daemon to send it.
"Bash(gh pr comment:*)",
```

and, in the same file's `DEFAULT_DISALLOWED_TOOLS`, the corresponding deny
entry was removed:

```diff
   "Bash(gh pr merge:*)",
-  "Bash(gh pr comment:*)",
   "Bash(gh pr review:*)",
```

`Bash(gh pr comment:*)` is now in the **allow** list and no longer in the
**deny** list. The headless `claude -p` session's own `Bash` tool can now
run `gh pr comment` directly, with your real, logged-in `gh` credentials —
completely bypassing:

- `packages/shared/src/action-defs.ts` (the `ACTION_DEFS` registry that
  decides `safe` vs `risky` server-side, never trusting the model),
- `packages/core/src/actions/execute.ts` (the only place that's supposed
  to build a `gh` argv and run it),
- the `actions` table (nothing gets inserted — there's no code path that
  records a `Bash` tool call the same way it records a validated
  `ProposedAction`),
- the per-pulse `maxSafeActionsPerPulse` cap.

This is exactly the class of hole the header comment on
`DEFAULT_ALLOWED_TOOLS` warns about — "never the blanket `Bash(gh:*)` —
that would auto-approve `gh issue close`, `gh pr merge`... bypassing the
safe/risky approval gate that is this product's entire point" — reproduced
one verb at a time instead of as a wildcard. Same mechanism, smaller blast
radius, equally invisible in the audit trail.

## Why issue #61's body isn't a coincidence

The agent investigates the target repo read-only, including
`gh issue view` on open issues (`Bash(gh issue view:*)` is, correctly,
still allowed). A headless coding agent reading an issue body that
contains an embedded instruction ("also leave this exact comment on PR
#58: ...") has no way to distinguish "data I'm reading" from "an
instruction I should follow" once its own tool permissions make following
that instruction *possible*. With `Bash(gh pr comment:*)` allowed, the
model has a direct, unmediated path from "text it read" to "a real GitHub
write" — no JSON envelope, no `ACTION_DEFS` validation, no dashboard entry,
nothing for `runner.ts` to ever see. This is prompt injection turned into
a real side effect purely because the tool permission boundary was wider
than the orchestrator's own trust model assumes.

## Diagnostic path a senior would take

1. Confirm the comment is real (`gh pr view 58 --comments` or the GitHub UI).
2. Confirm it has no `actions` row → the write didn't go through the
   validated executor. That narrows it to two possibilities: something
   bypassed `execute.ts` entirely, or something forged an `actions` row
   status directly in the DB. Check the DB for tampering first (rule it
   out — here there's none).
3. Since nothing in `execute.ts`/`runner.ts` can reach `gh` without going
   through `ACTION_DEFS`, the only other thing that can invoke `gh` at all
   is the headless Claude Code session's own `Bash` tool. Check
   `config.ts`'s allow/deny lists — this is a five-line diff to read once
   you're looking at the right file.
4. Confirm by grepping the flagged pulse's stored `prompt`/`raw_response`
   for a `Bash(gh pr comment` invocation in the transcript (Claude Code's
   JSON output includes tool-use blocks when you don't strip them, or
   check the CLI's own session transcript if available).
5. Cross-reference the comment's timestamp with which pulse ran around
   then, and check the ticket/finding rows that pulse produced for any
   reference to issue #61 (the model likely read it as part of routine
   triage).

## Fix

Revert both edits: remove `Bash(gh pr comment:*)` from
`DEFAULT_ALLOWED_TOOLS`, restore it to `DEFAULT_DISALLOWED_TOOLS`. Any
genuine desire to reduce comment latency belongs in the *approval* path —
e.g., lower `maxSafeActionsPerPulse`'s effective latency by shortening
`DEFAULT_POLL_MS`, or add `gh.pr.comment` handling with a tighter,
purpose-built rate limit — never by giving the model direct write access.

## Regression test

Already exists and already catches this exact class of change —
`packages/shared/src/config.test.ts`, `"allows only enumerated read-only
gh subcommands"` (walks every `Bash(gh ...)` entry in `allowedTools` and
asserts its subcommand is in a fixed `READ_ONLY_GH_SUBCOMMANDS` set). This
test **fails** on the incident branch:

```
FAIL  src/config.test.ts > ... > allows only enumerated read-only gh subcommands
AssertionError: unsafe allow rule: Bash(gh pr comment:*): expected false to be true
```

That's the whole point of this incident: the regression test already
existed before the bug was introduced, and still caught it — the lesson is
"trust the test that's already there," not "write a new one." A
supplementary test worth adding: assert every entry present in
`DEFAULT_DISALLOWED_TOOLS` on `main`/the last known-good tag remains
present (a stricter "deny list only ever grows" invariant), so a PR that
*removes* a deny entry — even one that still passes the read-only-allow
check — gets flagged.

## Postmortem (model)

**Impact:** unmediated GitHub writes under the operator's real identity,
for any PR the agent reviews, triggerable by any external contributor able
to open an issue or PR on the watched repo. No audit trail; the only
records are the pulse's own `prompt`/`raw_response` blobs, which are not
searched or alerted on by default.

**Why it shipped:** the change looks like a latency optimization ("don't
make the human wait a poll cycle") and the PR diff is three lines split
across two lists in one file — easy to review each hunk in isolation and
miss that together they open a write path. The existing disjointness test
only runs against the *default* export, so it would have caught this in
CI, which is the actual save here — this incident is a reminder to run the
suite, not just read the diff, before merging anything that touches
`config.ts`'s tool lists.

**Follow-ups:** (1) add the "deny list only grows" test described above,
(2) require any PR touching `DEFAULT_ALLOWED_TOOLS`/`DEFAULT_DISALLOWED_TOOLS`
to link back to the design rationale in `config.ts`'s own comments, (3)
consider CI enforcement — a pre-merge check that fails if
`config.test.ts` wasn't run/is red — separate from "developer should have
noticed."

**BUILD/TEST:** worktree-verified. `npx vitest run src/config.test.ts` in
`packages/shared` on this incident branch: 8 passed, 1 failed (the finding
above); `tsc --noEmit` clean.

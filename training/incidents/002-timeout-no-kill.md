# Incident 002 — daemon says "timeout", GitHub CLI keeps running

**Branch:** `training/incidents/002-timeout-no-kill`
**Reported by:** you, after noticing `claude.exe`/`node.exe` piling up in Task
Manager over a week of the daemon running unattended
**Severity:** SEV-3 (resource leak, potential for silent duplicate work)

## What was observed

`pulse.db`'s `pulses` table shows several rows with `status = 'timeout'`
over the past week — not alarming by itself, `claude.timeoutMs` is set to
15 minutes and occasionally a pulse legitimately runs long on a busy repo.

What's odd: Task Manager on the machine running the daemon shows **more**
`node.exe`/`claude`-related processes than the daemon should ever have
alive at once. A `pulse once` invocation from the CLI, run by hand to
double check things, appears to leave a lingering process behind after it
reports `timeout` and the CLI itself exits back to the shell prompt.

```
> npm run pulse:once
[pulse] manual pulse #142 -> timeout
> _
(shell prompt returns immediately)

# Task Manager, 20 minutes later: a node.exe process is still there,
# still holding a handle open on the target repo's .git directory,
# CPU usage near zero but memory climbing slowly.
```

No crash, no error in the daemon's own log beyond the expected
`"claude did not finish within 900000ms; process tree killed"` message —
which is what makes this confusing: the log claims the tree was killed.

## What you have to work with

- The exact log line above, verbatim, from `packages/core/src/claude/invoke.ts`.
- `pulses.raw_response` for the timed-out rows (empty/undefined — expected
  for a real timeout, so not informative here).
- The full diff history of `packages/core/src/claude/invoke.ts` on `master`.
- The existing test suite for that file
  (`packages/core/src/claude/invoke.test.ts`) — note whether it currently
  passes or fails on this branch, and what that tells you.

## Your task

1. Reconcile the log message ("process tree killed") with the observed
   behavior (a process that outlives the CLI). Is the log lying, or is
   something *else* wrong?
2. Find the root cause with evidence (file + line).
3. Explain the blast radius: what could a genuinely hung `claude` process
   keep doing in the target repo's working copy after the orchestrator has
   already moved on and recorded the pulse as failed?
4. Propose the fix and the regression test that would have caught this.

No hints below this line. Compare your findings against
`_answers/incidents/002-timeout-no-kill.md` when done.

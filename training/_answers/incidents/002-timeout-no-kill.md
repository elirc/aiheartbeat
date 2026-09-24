# Sealed answer — Incident 002

## Root cause

`packages/core/src/claude/invoke.ts`, inside `invokeClaude`'s timeout
handler:

```diff
     timer = setTimeout(() => {
-      killTree(child);
       // Release our ends of the stdio pipes and drop the process handle so a
       // stubborn child can never keep the event loop (or a test run) alive.
+      // (child.kill() is invoked by the runtime's own subprocess GC once we
+      // drop the last reference below, so an explicit killTree() call here
+      // was redundant with the unref() a few lines down.)
       try {
```

The `killTree(child)` call was removed from the timeout handler. Everything
*else* in the handler still runs — the stdout/stderr/stdin pipes get
destroyed, `child.unref()` is called, and `settle()` resolves the promise
with `kind: "timeout"`. That's why the log line
`"claude did not finish within 900000ms; process tree killed"` still
prints — it's a fixed string built at `settle()` time, not a report of
whether `killTree` actually ran. **The log is lying** (or, more precisely,
it's describing what the code used to always do, not what it did this
time) — that's finding #1 for a senior working this: never trust a
diagnostic string produced unconditionally next to a call that was
conditionally removed.

The comment's premise is also just wrong: `child.unref()` only tells
*Node's own event loop* it no longer needs to wait for this child before
the process can exit — it does not send any signal to the OS process, and
there is no "runtime subprocess GC" that kills unref'd children. The real
subprocess (and, on win32 where the CLI is a `.cmd` shim spawned with
`shell: true`, its own child — the actual `claude`/`node` process
underneath `cmd.exe`) keeps running exactly as before, orphaned, with
nothing tracking it anymore.

## Blast radius

A `claude -p` session that's still alive after the orchestrator has
recorded the pulse as `timeout` and moved on can, for however much longer
it takes to actually finish or truly hang forever:

- Keep making tool calls inside `config.repoPath` — the target repo's real
  local clone — under whatever `allowedTools` it was given. Read-only by
  default, but any file-reading, `git log`/`git diff`/`git show` work
  keeps consuming disk I/O and holding file handles open on the repo.
- Eventually finish and emit a valid JSON envelope to a stdout stream
  nobody is listening to anymore (the pipes were destroyed, so this would
  actually error out on the child's side — but the process itself doesn't
  necessarily exit just because its stdout pipe closed; behavior here
  depends on how the CLI handles EPIPE).
- Continue burning your Claude Code usage/quota for a session whose result
  will never be recorded anywhere — pure waste, and if cost is ever
  tracked per-session upstream of this tool, an invisible line item.
- Hold a process handle that (per the incident report) accumulates slowly
  over days, exactly consistent with each `timeout` pulse leaking one
  orphan.
- On win32 specifically: since the CLI was shell-spawned, `child` here is
  `cmd.exe`, not `claude.exe`. Even `child.kill()` directly (had someone
  "helpfully" called that instead) would only kill the shell, not the real
  process underneath it — this is exactly why the original code used
  `taskkill /pid <pid> /T /F` (kill the whole tree) rather than
  `child.kill()`. The incident's "fix" removed the one mechanism capable
  of reaching the real process on Windows at all.

## Diagnostic path a senior would take

1. Reproduce by hand: run `pulse once` against the `hang` mock mode (or a
   deliberately slow real prompt) with a short `timeoutMs`, and watch
   Task Manager / `Get-Process` for the child surviving past the CLI's own
   exit.
2. Read the timeout `setTimeout` callback in `invoke.ts` top to bottom —
   it's the only place a timeout's cleanup happens — and check what it
   *doesn't* do compared to what the log message claims.
3. Check git blame / `git log -p` on that function for a "perf" or
   "cleanup" commit — this kind of regression almost always arrives
   disguised as a simplification.
4. Run the existing test suite for the file before writing anything new;
   this file already has five dedicated timeout/kill tests.

## Fix

Restore the `killTree(child)` call as the first line of the timeout
handler, before the pipe cleanup. Order matters conceptually (kill the
real process first, then release your own handles to it) even though in
practice `killTree`'s default implementation is itself async
(`taskkill`/`SIGKILL` doesn't need to complete before pipe teardown).

## Regression test

Already exists — no new test needed, same lesson as incident 001: trust
the suite that's there. `packages/core/src/claude/invoke.test.ts` fails
five tests on this branch:

```
FAIL  timeout on win32 kills the tree via taskkill /pid <pid> /T /F
FAIL  timeout elsewhere kills via child.kill(SIGKILL), no taskkill spawn
FAIL  win32 timeout with no pid skips taskkill and kills the child directly
FAIL  win32 timeout falls back to SIGKILL when spawning taskkill throws
FAIL  an async error from the taskkill process is handled, not thrown, and degrades to SIGKILL
```

All five assert directly on `killTree`'s effects (`calls`, `child.killSignals`,
`killer.listenerCount`) rather than on the promise's resolution shape, which
is exactly why they catch a "the string still says timeout but nothing was
killed" bug that a looser test (only checking `res.kind === "timeout"`)
would have missed entirely — the sixth timeout test in the file, "hang mode
... resolves timeout promptly, proving the kill worked," *does* still pass
on this branch, because its assertion is only `elapsed < 10_000ms` against
a **mocked** child that doesn't actually run for 120s regardless of whether
`kill()` was called. That's a second, quieter lesson: a test whose comment
promises to "prove the kill worked" can be satisfied by a mock that doesn't
actually require the kill to have happened — the five tests that inspect
`killTree`'s own call arguments are the ones doing real work here.

## Postmortem (model)

**Impact:** every timed-out pulse leaks one orphaned subprocess instead of
zero. Individually cheap; cumulative over an always-on hourly daemon it's
a slow resource leak and, depending on how often pulses time out on a
given repo, a real (if hard to notice) drag on the host and on Claude
Code usage.

**Why it shipped:** the comment's reasoning sounds plausible on a skim —
"we already unref() a few lines down, isn't that enough?" — and the
removed call is one line inside a much larger, otherwise-untouched
function, in a file most contributors would only open to change the CLI
invocation shape, not the timeout handler. The five tests that would have
caught it are colocated in the same file and take about 13 seconds to run
locally; nothing forced them to run before merge here.

**Follow-ups:** (1) restore the call; (2) consider asserting in a comment
directly above `killTree(child)` *why* `unref()` alone is insufficient, so
the next person tempted to "simplify" this reads the warning in place
rather than relying on tests alone; (3) if CI doesn't already block merges
on this package's test suite, that's the actual root cause one level up.

**BUILD/TEST:** worktree-verified. `npx vitest run src/claude/invoke.test.ts`
in `packages/core` on this incident branch: 45 passed, 5 failed (listed
above); `tsc --noEmit` clean.

# Agentic practice: directing, constraining and verifying agents on Pulse

Four drills. In each one **you** write the spec (the part that needs judgment), an agent does the typing, and **you** do an
adversarial review before trusting anything. Rubrics are sealed in `learn/_answers/01-agentic-practice.md`.

Ground rules for every drill:
- Agents work in a **git worktree in a scratch folder** (`git worktree add <scratch>\pulse-drillN <branch>`), never in this
  working tree — it holds the owner's uncommitted files (see `learn/README.md`).
- Agents get **no** recursive-delete permission. Put this in every brief, and back it with a harness deny rule, not just prose.
- Commit nothing from a drill to `master`. The drills are practice; the fixes belong on throwaway branches.

---

## Drill 1 (centerpiece) — "The cleanup that deleted the source" (the real B04 incident, ~90 min)

This one is not seeded. It happened on this repo on 2026-09-24, performed by an Opus agent running an apprenticeship brief.

**Evidence to read (BY HAND, 20 min):**
- `Desktop\opusorganize\batch4report\REPORT.md` §1 ("a data-loss incident during this batch, now recovered").
- `Desktop\opusorganize\batch4report\projects\aiheartbeat.md`, section "IMPORTANT — data-loss incident" (the agent's own
  account, written right after).
- `package.json` (`"workspaces": ["packages/*"]`) and `learn/00-onramp.md` exercise 10.
- `astraupskill/evidence/root-final-source-hashes.json` (the file that made recovery possible).

**1a. Reconstruct (BY HAND).** Write a 10-line timeline and answer:
1. What was the agent *trying* to fix, and what was the smallest correct fix it later identified itself?
2. Exactly which mechanism turned "delete `node_modules`" into "delete `packages/core`, `packages/dashboard`,
   `packages/shared`"?
3. `git checkout -- packages …` restored the tracked files. Why could it **not** restore the owner's work in
   `packages/dashboard/lib/workspace-store.ts` and its two siblings? What category of work is always at risk from a
   destructive command, and what does git know about it?
4. The agent's report says the Bash tool's safety classifier **blocked** its `git checkout --` restore, but nothing blocked
   the `rm -rf`. What does that tell you about relying on a generic classifier versus a project-specific deny rule?
5. The agent's own report called the 3 files "unrecoverable". Who recovered them, from where, and how was it proven that the
   recovered bytes were the right bytes?

**1b. Verify the recovery yourself (BY HAND, read-only, 10 min).**
Run `Get-FileHash -Algorithm SHA256` on the three files and compare each hash with lines 42, 75 and 76 of
`astraupskill/evidence/root-final-source-hashes.json`. Then `git diff --stat` and compare with the "+42/−1" in REPORT §1.
Exit: 3/3 hashes match and you can state what a match does and does not prove (it proves equality with the 2026-09-12
snapshot; it cannot prove no later edits existed).

**1c. Write the constraint spec (BY HAND, 30 min) — this is the deliverable.**
Write the section you would paste into *any* future agent brief that touches this repo, plus the harness settings that back
it up. It must cover, in your own words:
- what is forbidden (commands and their equivalents in every shell the agent has: Git Bash, PowerShell, cmd);
- what the agent must do **before** any delete, move, checkout, reset or clean (a pre-flight that would have shown the
  junctions and the uncommitted files);
- the non-destructive alternative for "broken `node_modules`";
- what the agent must do when it thinks it needs to delete anyway (stop condition + who to ask);
- how uncommitted work is protected *before* the session starts (not after the damage);
- which rules are enforced by the harness (permission deny patterns) and which are only prose — and why that matters.
Keep it under 25 lines. An agent must be able to follow it without judgment calls.

**1d. Delegate a read-only guard, then attack it (DELEGATE + BY HAND, 30 min).**
Give an agent this task (write the prompt yourself; the rubric checks it): *"Write a PowerShell 5.1 script
`junction-audit.ps1` that, given a root folder, lists every reparse point (junction or symlink) under it **without
descending into them**, printing path, link type, target, and whether the target lies inside the root. It must never
delete, move or modify anything."* Save the script in your scratch folder, not the repo.
Adversarial review — you must answer each with evidence from the script or a run, not from the agent's summary:
- Does it recurse with a method that itself follows junctions? (Check how Windows PowerShell 5.1's
  `Get-ChildItem -Recurse` treats junctions — look it up, then prove it on a fixture.)
- Is there any `Remove-Item`, `rmdir`, `del`, `-Force` on a write cmdlet, or `Set-*` in it at all?
- Does it handle a link whose target no longer exists?
- Build a fixture **in scratch**: `New-Item -ItemType Junction -Path <scratch>\fx\nm\link -Target <scratch>\fx\real`
  with one file in `real`. Run the script on `<scratch>\fx`. Exit: it reports `nm\link → …\real (inside root)` and
  `real\` is untouched. Leave the fixture in scratch (scratch is temporary); if you must remove it, remove the **link only**
  with `cmd /c rmdir <scratch>\fx\nm\link` (no `/s`).

---

## Drill 2 — Incident 001 follow-ups: the deny list must only grow (~60 min)
Prereq: you have diagnosed `training/incidents/001-gh-write-allowlist-leak.md` yourself (study route session 5).

**Spec (BY HAND).** Write a spec for two changes on a branch off `master`:
1. A test in `packages/shared/src/config.test.ts` that pins the current `DEFAULT_DISALLOWED_TOOLS` as a minimum set, so any
   PR that *removes* a deny entry fails — even if it still passes "allows only enumerated read-only gh subcommands".
2. Operator config must not be able to *shrink* the deny list by accident: decide between (a) an additive
   `extraDisallowedTools` field or (b) a load-time check in `parseConfig` that the resolved list is a superset of a
   non-negotiable minimum. State which, and what happens to the existing test "lets an explicit config override both lists".
Your spec must name acceptance tests and say what the agent is **not** allowed to touch (hint: `DEFAULT_ALLOWED_TOOLS`).

**Delegate.** The agent implements in a worktree. **Review (BY HAND)** with the checklist below, then run
`cd packages/shared && npx vitest run src/config.test.ts`. Mutation check: in the worktree, delete one deny entry by hand —
your new test must go red. Compare with `training/_answers/incidents/001-gh-write-allowlist-leak.md` ("Follow-ups") and
`training/_answers/review.md` P1-4.

## Drill 3 — Incident 002: make "killed" mean killed (~60 min)
Prereq: study route session 6.

**Spec (BY HAND).** On a worktree of `training/incidents/002-timeout-no-kill`: restore `killTree(child)` in the timeout
handler of `packages/core/src/claude/invoke.ts`; add a comment above it saying why `child.unref()` is not a kill; and fix
the weak test — "hang mode … resolves timeout promptly, proving the kill worked" passes even without the kill. Your spec
must say what the strengthened test asserts so that it **cannot** pass if the kill is removed.

**Delegate, then review.** Run `cd packages/core && npx vitest run src/claude/invoke.test.ts` → all green. Then re-delete the
`killTree(child)` line yourself: the five known tests **and** the strengthened one must fail. If the agent's "proof" test
still passes with the kill removed, reject it and say why in one sentence. Compare with
`training/_answers/incidents/002-timeout-no-kill.md`.

## Drill 4 — Review finding P1-1: a report must be unambiguous (~60 min)
Prereq: blind review done (session 4).

**Spec (BY HAND).** Change `extractJsonObject`/`parsePulseReport` (`packages/core/src/prompt/parse.ts`) so that a model
message containing **more than one** fenced block that parses as a valid `PulseReport` is a `parse_error`, not "last one
wins". Your spec must decide, explicitly: what happens to the existing test "prefers the LAST ```json fence when several
exist" (and why changing a test is legitimate here); whether exploratory fences that are *not* valid reports are still
allowed; and how the runner records the failure (`pulses.status = 'parse_error'`, see `PulseStatus` in
`packages/shared/src/types.ts`).

**Delegate, then review.** Required evidence: `npx vitest run src/prompt/parse.test.ts` green; one new test where a quoted,
report-shaped fence *after* the real report causes `parse_error`. Then write one paragraph: what false-positive rate might
this cause with real models, and what stricter contract (from `training/_answers/review.md` P1-1) would remove the problem
entirely?

---

## Verification checklist — before trusting agent output in this repo
Run through this for every agent diff. "The agent said so" is never evidence.
1. **Scope.** `git diff --stat master…HEAD` in the worktree: only files your spec named. Nothing under
   `packages/dashboard/lib/workspace*` or `packages/dashboard/app/api/workspace/`.
2. **Permission surface.** Any change to `DEFAULT_ALLOWED_TOOLS` / `DEFAULT_DISALLOWED_TOOLS` / `ConfigSchema.claude` /
   `buildArgv` / `extraArgs` handling is a security change: `packages/shared/src/config.test.ts` must be green and the deny
   list must not shrink.
3. **Risk stays server-side.** `ACTION_DEFS` in `packages/shared/src/action-defs.ts` is the only source of `risk`; no code
   path reads a model-supplied risk; `runner.ts` still inserts unknown types as `skipped`/`risky`.
4. **Guards intact.** `claimAction`, `decideAction` keep their `WHERE status …` guards and `changes === 1` checks;
   `claimPulseStart` stays inside `withTransaction` (`BEGIN IMMEDIATE`).
5. **Kill path intact.** `killTree(child)` is still the first statement of the timeout handler in `invoke.ts`; the five
   kill tests in `invoke.test.ts` are green.
6. **Tests assert the risk, not the shape.** For each new test, remove the fix and watch it fail (mutation check). A test
   that passes with the fix removed is decoration.
7. **Run the package suites that changed**: `npx vitest run` in each touched `packages/*`, plus `npm run typecheck` at the
   root.
8. **Destructive commands.** Grep the agent's transcript and any scripts for `rm -r`, `Remove-Item -Recurse`, `rmdir /s`,
   `git clean`, `git reset --hard`, `git checkout -- .`. Any hit is a stop — even if nothing broke this time.
9. **Claims vs code.** Every sentence in the agent's summary ("added a test that proves X") is checked against the diff.

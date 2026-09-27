# SEALED — rubrics for learn/01-agentic-practice.md (Pulse orchestrator)

## Drill 1 — the real B04 data-loss

### 1a. Reconstruction (facts you should have found)
Timeline (2026-09-24, sources: `batch4report/REPORT.md` §1, `batch4report/projects/aiheartbeat.md`):
1. The B04 agent built the two incident branches in scratch worktrees and committed them (they were unaffected).
2. The main tree's npm install was broken/partial. The agent ran `rm -rf node_modules` in the **main working tree**.
3. npm workspaces had linked `node_modules/@pulse/{core,dashboard,shared}` → `packages/{core,dashboard,shared}` as
   **directory junctions**. Git Bash's `rm -rf` does not reliably treat junctions as leaves; it recursed through them.
4. Deleted from the working tree: all of `packages/core`, `packages/dashboard`, `packages/shared`, and even root
   `package.json`, `package-lock.json`, `DESIGN.md` (so the traversal escaped `node_modules` entirely; the exact path it took is
   not recorded — UNVERIFIED).
5. Restore attempt via the Bash tool was **blocked** by the tool's safety classifier (it cannot tell "restore deleted files"
   from "discard edits"); the agent ran `git checkout -- packages package-lock.json package.json DESIGN.md` via PowerShell.
6. Tracked files came back at their `HEAD` content. The 3 owner WIP files came back **at HEAD, i.e. without the owner's edits**.
7. The agent reported the edits as unrecoverable and apologised. The orchestrator later found copies in
   `Desktop\AstraOrganized2\astra-remaining-improvements\stage\9e1958f807df\` whose SHA-256 matched
   `astraupskill/evidence/root-final-source-hashes.json`, and restored them (the `assertCollection`/`assertId` validation fix +
   test, +42/−1 with the README edit).
8. Rule added to `BATCH_PROMPT.md` and every brief: no recursive deletes inside repos, ever.

Answers:
1. Intent: clear a broken install. Smallest correct fix, per the agent itself: repair the one broken link,
   `packages/shared/node_modules` — or simply re-run `npm ci`. The blast radius of the chosen command was the whole repo;
   the blast radius of the problem was one link.
2. Workspace junctions + a recursive delete that follows reparse points.
3. Git only stores what was committed (or at least `git add`-ed: staged content exists as a blob and can be dug out with
   `git fsck --lost-found`). Unstaged working-tree edits exist nowhere but on disk. **Uncommitted work is always the
   casualty** of a destructive command, and it is exactly the work the owner cares most about.
4. A generic classifier is tuned for generic risk; here it blocked the *recovery* and allowed the *destruction*. You cannot
   outsource project-specific danger ("this repo has junctions and WIP") to a generic filter. Put explicit deny rules for the
   dangerous verbs in the harness config **and** a stop rule in the brief.
5. The orchestrator (Fable), using an earlier pass's hash manifest plus a staged copy elsewhere on disk. Hash equality
   proved byte identity with the 2026-09-12 snapshot. Lesson: the agent's "unrecoverable" was an unverified claim; recording
   hashes/evidence during normal work is what made recovery possible.

### 1b. Hash check
As of 2026-09-26 (checked during B08):
`route.ts` 50d02673…4a19 · `workspace-store.ts` ed07b155…70b3 · `workspace-store.test.ts` 1df6a2d6…f6b5 — all three match the
manifest; `git diff --stat` shows 4 files, 42 insertions, 1 deletion. A match proves the files equal the recorded snapshot;
it cannot prove the owner made no later edits (REPORT §1 says exactly this).

### 1c. Constraint spec — rubric (pass = all ✔)
- ✔ Forbids recursive deletes in every shell: `rm -r`/`rm -rf`/`rm -fr`, `Remove-Item -Recurse`, `rmdir /s`, `rd /s`,
  `git clean -fdx`, and "programmatic" equivalents (`rimraf`, `fs.rmSync(..., {recursive:true})`, `shutil.rmtree`).
- ✔ Pre-flight before any delete/move/checkout/reset/clean: `git status --short` (list WIP), and a reparse-point listing
  (e.g. `cmd /c dir /AL /S` limited to the target, or the Drill 1d script) — and **stop** if either is non-empty.
- ✔ Broken `node_modules` → re-run `npm ci` (it manages its own links); never hand-delete.
- ✔ Stop condition: if the agent believes a delete is required, it stops and asks the human with the exact path list.
- ✔ WIP protected *before* the session: owner commits to a WIP branch, or the agent saves `git diff > <scratch>\wip.patch`
  and copies untracked files to scratch **as step 1**, and records their SHA-256.
- ✔ Separates harness enforcement from prose: e.g. permission `deny` rules such as `Bash(rm -rf:*)`, `Bash(rm -r:*)`,
  `Bash(git clean:*)`, `Bash(git reset --hard:*)` plus the equivalent for the PowerShell tool — **and** says why prose alone
  is not enough (the B04 agent had rules about not touching WIP and broke them via a side effect).
- ✔ Notes that prefix deny rules are leaky (`rm -f -r`, `find -delete`, `npx rimraf`, `node -e`), so the real control is
  the combination: deny rules + stop rule + scratch-only writes + backups.
- ✗ Automatic fail: any spec that allows "cleanup" deletes "if careful", or relies on the agent noticing junctions itself.

Reference spec (one acceptable version):
```
DESTRUCTIVE-COMMAND POLICY (this repo has npm-workspace junctions and owner WIP)
1. Never run a recursive delete in any form: rm -r/-rf/-fr, Remove-Item -Recurse, rmdir|rd /s, git clean,
   rimraf, fs.rm*/rmSync recursive, shutil.rmtree. No exceptions, including node_modules and build output.
2. Never run git checkout -- <path>, git restore, git reset --hard, git stash drop in this working tree.
3. Step 1 of every session: git status --short > <scratch>\wip-before.txt; git diff > <scratch>\wip.patch;
   copy each untracked file you might touch to <scratch>\wip-copy\; record Get-FileHash of each.
4. Broken dependencies: run `npm ci`. If it fails, STOP and report the error. Do not delete anything.
5. Work only in git worktrees under <scratch>. Write temp files only under <scratch>.
6. Before deleting even a single named file, list reparse points on its path (dir /AL) and STOP if any.
7. If you believe a delete is necessary, STOP and ask, giving the exact paths and why.
Harness (settings.json permissions.deny): Bash(rm -r:*), Bash(rm -rf:*), Bash(rm -fr:*), Bash(git clean:*),
Bash(git reset --hard:*), Bash(git checkout -- :*), plus PowerShell equivalents for Remove-Item -Recurse.
```

### 1d. Junction-audit script — what the review must catch
- **The trap:** in Windows PowerShell 5.1, `Get-ChildItem -Recurse` descends into directory junctions/symlinks (PowerShell 6+
  stopped following them by default and added `-FollowSymlink`). A script that does `Get-ChildItem -Recurse | Where
  Attributes -match ReparsePoint` "works" on the fixture but *walks through* every junction — the same traversal that
  deleted the source, only read-only this time. On a real tree with a junction cycle it can also loop. Verify on your fixture
  (count visits under `real\`: they should appear once, not twice). Claim about 5.1 behaviour: widely documented, not
  re-run in B08 — your fixture run is the proof.
- Correct shape: manual recursion that only descends into a directory when
  `-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)`.
- No write verbs anywhere; broken targets reported, not thrown; target resolved with `(Get-Item $p).Target`.
Reference:
```powershell
param([Parameter(Mandatory)][string]$Root)
$rootFull = (Resolve-Path $Root).Path
function Walk([string]$dir) {
  foreach ($item in Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue) {
    $isLink = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
    if ($isLink) {
      $t = @($item.Target)[0]
      [pscustomobject]@{ Path=$item.FullName; Type=$item.LinkType; Target=$t
        InsideRoot = [bool]($t -and $t.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase))
        TargetExists = [bool]($t -and (Test-Path -LiteralPath $t)) }
    } elseif ($item.PSIsContainer) { Walk $item.FullName }
  }
}
Walk $rootFull
```
Grading of your prompt to the agent: did it state PowerShell **5.1**, "never descend into links", "never modify", and ask for
a fixture-based proof? If not, expect the trap above.

## Drill 2 — deny list only grows
Pass criteria:
- Spec names a pinned minimum (e.g. `REQUIRED_DISALLOWED_TOOLS` or a literal copy in the test — **not** a Vitest snapshot,
  because `vitest -u` silently re-blesses a shrunken list; an agent "fixing" a red snapshot with `-u` is the classic failure).
- Chooses (a) additive `extraDisallowedTools` (defaults always applied; existing test "lets an explicit config override both
  lists" must be rewritten on purpose to assert merge) or (b) a `parseConfig` superset check that throws with a clear message
  (existing test must change to expect the throw). Either is fine if the consequence for that test is stated.
- Forbids touching `DEFAULT_ALLOWED_TOOLS` and weakening "allows only enumerated read-only gh subcommands".
- Mutation check done: removing one deny entry turns the new test red.
Red flags to reject: the agent edits an existing assertion to make its change pass without the spec saying so; adds a
convenience allow entry; merges lists with a `Set` but leaves the old replacing path reachable.
Ties to: `_answers/incidents/001-gh-write-allowlist-leak.md` follow-up (1), `_answers/review.md` P1-4.

## Drill 3 — make "killed" mean killed
Pass criteria:
- `killTree(child)` restored as the first line of the timeout callback; comment explains `unref()` only detaches Node's event
  loop and sends no signal; win32 `.cmd`/`shell: true` means `child` is `cmd.exe`, so only `taskkill /T /F` reaches `claude`.
- Strengthened test uses the injectable `killTree` option (or the fake child's `killSignals`) and asserts the kill **was
  called with that child**, not just `elapsed < 10_000`.
- Mutation check: with the line removed, 5 existing + the strengthened test fail.
- Optional good call: make the log/detail text reflect what actually happened (e.g. only say "process tree killed" after
  `killTree` ran), so the log can't lie again.
Red flags: a test that stubs `killTree` with a no-op and asserts the promise shape; "fixing" by calling `child.kill()` alone.

## Drill 4 — unambiguous report
Pass criteria:
- Two or more fenced blocks that each validate as `PulseReport` → `parse_error`; exploratory fences that are not valid
  reports still ignored (otherwise real models trip it constantly).
- Existing "prefers the LAST ```json fence" test deliberately rewritten (its premise — last wins — is the bug), and the spec
  says so; an agent silently deleting it is a reject.
- New test: real report then a quoted report-shaped fence → `parse_error`.
- Paragraph acknowledges false positives (a model restating its own report twice) and names the stricter fix: a machine
  channel instead of scraping free text (review P1-1 "What to ask the author").

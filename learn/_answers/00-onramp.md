# SEALED — answers to learn/00-onramp.md (Pulse orchestrator)

Grade yourself honestly: an answer counts only if you could point at the file and line that proves it.

### 1. Allowed / denied / never asked
| Cmd | Result | Why (`packages/shared/src/config.ts`) |
|---|---|---|
| a `gh issue view 12` | auto-approved | `Bash(gh issue view:*)` in `DEFAULT_ALLOWED_TOOLS` |
| b `gh pr comment 5 …` | **denied** | `Bash(gh pr comment:*)` in `DEFAULT_DISALLOWED_TOOLS` (incident 001 is what happens when this line moves) |
| c `gh api … -X DELETE` | **denied** | `Bash(gh api:*)` is the first deny entry; the comment says `gh api` "writes via `-X/--method/-f`" |
| d `git log -5` | auto-approved | `Bash(git log:*)` |
| e `gh label create urgent` | **denied** | `Bash(gh label create:*)` |
| f `npm test` | in neither list | In `claude -p` nobody can answer a permission prompt, so an unlisted tool call is refused and the model gets a permission error back. "Not allowed" is the default; the allow list is the *whole* grant. (Exact CLI wording UNVERIFIED — no live `claude` run in B08.) |

### 2. Why two lists
Comment: *"Defense in depth: deny rules beat allow rules in Claude Code, so these write verbs stay blocked even if someone
widens allowedTools in their own pulse.config.json."* The allow list protects against the model; the deny list protects
against **the operator** (or a future PR) widening the allow list — e.g. adding `Bash(gh:*)` for convenience. It works
because in Claude Code a deny rule wins over any allow rule. (Keep this question in your head during the blind review:
*how exactly* does an operator's `pulse.config.json` combine with these defaults?)

### 3. `buildArgv`
```
["-p","--output-format","json","--max-turns","3",
 "--allowedTools","Read",
 "--disallowedTools","Bash(gh api:*)",
 "--verbose"]
```
`model: ""` is skipped by the `!== ""` guard.
(a) The prompt goes over **stdin** because it contains untrusted issue/PR text: on win32 the CLI is spawned with
`shell: true` through `cmd.exe`, so putting it in argv would mean cmd metacharacter quoting of attacker text (command
injection risk), plus the 32,767-char Windows command-line cap (see the `MAX_BODY_CHARS` comment in `action-defs.ts`), plus
visibility in process listings. The `quoteForCmdShell` doc comment states the rule: args are fixed flags, never user text.
(b) Any permission-bypass or permission-mode flag (e.g. a "skip permissions" / bypass mode flag), or an extra
`--allowedTools` grant. `extraArgs` is an unvalidated escape hatch at the end of argv; your review checklist should always
look at it.

### 4. Who decides risk
| Proposed | Row written | Why (`packages/core/src/pulse/runner.ts`) |
|---|---|---|
| `gh.issue.close` | `pending_approval`, risk `risky` | `ACTION_DEFS` says `risky` → human gate |
| `gh.issue.comment` | `executing` → then `executed`/`failed`, risk `safe` | safe, `safeAttempts` 0 < cap 1 → runs now |
| `gh.pr.comment` | `pending_approval`, risk `safe`, reason gets `SAFE_CAP_NOTE` "(auto-demoted: safe-action cap reached)" | safe but cap reached → demoted to approval |
| `gh.repo.delete` | `skipped`, risk `risky`, error recorded | unknown type fails `validateProposedAction`; unknown/invalid is "never treat as auto-executable" |

The model's `"risk":"safe"` is not even read: `ProposedActionSchema` in `packages/shared/src/report.ts` has only
`type`, `params`, `reason`, and zod strips unknown keys. Risk is looked up server-side — that is the whole design
(`action-defs.ts` header: *"whatever the model claims, the registry decides"*).

### 5. Which JSON wins
a) `{"summary":"final"}` — test "prefers the LAST ```json fence when several exist".
b) `{"summary":"x"}` — the fence holds no balanced object, so it falls back to the whole-text scan; test "falls back to a
whole-text scan when no fence contains an object".
c) `{"summary":"ok"}` — subtle: the scan starts at the `{` inside `"{"`, then the closing `"` is read as the *start* of a
string, the balance never closes, so `scanBalancedObject` retries from the next `{`. Same retry path as "recovers an inner
balanced object when the outer never closes". If you said "undefined" or `{" and then {...`, re-trace `findBalancedEnd`
with a pencil — this is the skill.

### 6. State machine
```
insertAction ─┬─> pending_approval ──decideAction──> approved ──claimAction──> executing ──finalizeAction──> executed | failed
              │                    └─decideAction──> rejected                    └─failStaleExecutingActions──> failed
              ├─> executing (safe, within cap; runner) ──finalizeAction──> executed | failed
              └─> skipped (invalid/unknown type)
```
Guarded updates: `decideAction` (`WHERE … status = 'pending_approval'`) stops a double decision / deciding an already
executed row; `claimAction` (`WHERE id = ? AND status IN (…)`) stops double execution. `finalizeAction` is *not* guarded —
note it for the blind review.

### 7. Two claimants
Both run `claimAction(db, 7, ["approved"])`. SQLite serialises the two `UPDATE`s: the first flips the row to `executing`
and gets `changes === 1` → `true` → it runs `executeAction` and `finalizeAction`, returns `"executed"`/`"failed"`. The
second's `UPDATE … WHERE status IN ('approved')` matches zero rows → `false` → `runApprovedAction` returns `"skipped"`.
A `SELECT` first would be check-then-act: both could read `approved` before either writes
([curriculum 03](../../../opusorganize/apprenticeship/curriculum/03-concurrency-races.md)). The guarded write *is* the check.

### 8. One pulse at a time
a) The daemon's cron tick (`trigger: "schedule"`, `daemon.ts`) and a manual `npm run pulse:once` (`trigger: "manual"`,
`cli.ts`); also `startup` catch-up, and a second daemon.
b) Both read "nothing running", both insert → two concurrent `claude -p` sessions on the same repo, both proposing and
executing the same safe `gh` actions (duplicate comments), double cost.
c) Self-healing: a `running` row orphaned by a crash (started before `staleBefore` = timeout + grace) is expired inside the
same transaction by the next caller, instead of wedging every future pulse until a restart.

### 9. Characterization test (reference; yours may differ)
```ts
import { describe, expect, it } from "vitest";
import { parseConfig, DEFAULT_DISALLOWED_TOOLS } from "@pulse/shared";
import { buildArgv } from "./invoke.js";

describe("config → argv (characterization)", () => {
  const cfg = parseConfig(
    { repo: { owner: "o", name: "r", path: "." }, claude: { extraArgs: ["--verbose"] } },
    "C:/tmp/pulse.config.json",
  );
  const argv = buildArgv({ ...cfg.claude, disallowedTools: cfg.claude.disallowedTools });

  it("passes every default deny rule, in order", () => {
    const denies = argv.flatMap((a, i) => (a === "--disallowedTools" ? [argv[i + 1]] : []));
    expect(denies).toEqual([...DEFAULT_DISALLOWED_TOOLS]);
  });
  it("appends extraArgs after the last deny rule", () => {
    expect(argv.indexOf("--verbose")).toBeGreaterThan(argv.lastIndexOf("--disallowedTools"));
  });
});
```
Grading: it passes on `master`; it imports the real `parseConfig` (not a hand-built object — otherwise you are testing your
fixture); it asserts order, not just membership. (`@pulse/shared`'s `src/index.ts` re-exports `config.js`, so both imports resolve.) (Test not executed
in B08: docs-only pass. UNVERIFIED.)

### 10. `node_modules/@pulse/core`
a) A **directory junction** (npm on Windows links workspace packages with junctions) pointing at `packages/core`.
b) `Get-Item node_modules\@pulse\core | Select-Object LinkType, Target` (shows `Junction` and the target), or
`cmd /c dir /AL node_modules\@pulse`. Both only read.
c) A recursive delete that does not treat a junction as a leaf walks *into* it and deletes the target's contents — the real
`packages/core` source. Git Bash's `rm -rf` did exactly that in B04. Removing a junction safely means removing the **link
only** (e.g. `cmd /c rmdir node_modules\@pulse\core` without `/s`, or `(Get-Item …).Delete()`), never recursing. Best of
all: don't delete; re-run `npm ci`, which manages its own links.

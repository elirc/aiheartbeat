# On-ramp: Pulse orchestrator warm-ups

Ten short exercises (10–15 min each). Do them **on paper first**, then check against `learn/_answers/00-onramp.md`.
None of them needs an agent; most need no running code. They are chosen so they do not spoil the blind review
(`training/review/`) or the incidents.

---

### 1. Allowed, denied, or never asked? (read `packages/shared/src/config.ts`)
The headless session runs with the default config. For each command the model might try through its `Bash` tool, say
whether it is **auto-approved**, **denied by a deny rule**, or **not in either list** — and what "not in either list" means
when there is no human to answer a permission prompt (`claude -p`).

a) `gh issue view 12` b) `gh pr comment 5 --body "lgtm"` c) `gh api repos/o/r/issues/5 -X DELETE`
d) `git log -5` e) `gh label create urgent` f) `npm test`

### 2. Why two lists?
The allow list is already "read-only subcommands only". In one or two sentences, and **quoting the comment above
`DEFAULT_DISALLOWED_TOOLS`**, explain what extra protection the deny list buys. Then say which Claude Code rule makes that
protection work (hint: which wins, allow or deny?).

### 3. Where the argv comes from (read `buildArgv` in `packages/core/src/claude/invoke.ts`)
Predict the exact array returned by:
```ts
buildArgv({ maxTurns: 3, model: "", allowedTools: ["Read"], disallowedTools: ["Bash(gh api:*)"], extraArgs: ["--verbose"] })
```
Two follow-ups: (a) why is the **prompt** not in argv? (b) `extraArgs` is pushed last and comes straight from
`pulse.config.json`. Name one kind of flag that, if an operator put it there, would silently undo the whole permission model.

### 4. The model says "safe". Who decides? (read `runner.ts` ~L315–380 and `action-defs.ts`)
The model's `PulseReport` proposes four actions, in this order, with `limits.maxSafeActionsPerPulse = 1`:
```json
[{"type":"gh.issue.close","params":{"number":3},"reason":"dup","risk":"safe"},
 {"type":"gh.issue.comment","params":{"number":4,"body":"thanks"},"reason":"ack"},
 {"type":"gh.pr.comment","params":{"number":9,"body":"ping"},"reason":"nudge"},
 {"type":"gh.repo.delete","params":{},"reason":"cleanup"}]
```
For each, give the `status` and `risk` of the row `insertAction` writes. What happened to the model's `"risk":"safe"` claim?

### 5. Which JSON wins? (read `extractJsonObject` in `packages/core/src/prompt/parse.ts`)
Predict the return value for each input (``` means a fence):
a) prose, then ```json {"summary":"draft"} ```, then prose, then ```json {"summary":"final"} ```
b) ```json not json at all ``` then the bare text `result: {"summary":"x"}`
c) `The value is "{" and then {"summary":"ok"}` (no fences)
Then find the test in `parse.test.ts` that pins each behavior.

### 6. The action state machine (read `ActionStatus` in `packages/shared/src/types.ts` and `db/actions.ts`)
Draw every status an `actions` row can have and every legal arrow between them. Label each arrow with the function that
performs it (`insertAction`, `decideAction`, `claimAction`, `finalizeAction`, `failStaleExecutingActions`). Which two
functions use a **guarded** `UPDATE … WHERE status = …` and what does each guard stop?

### 7. Two claimants (read `claimAction` and `runApprovedAction` in `packages/core/src/daemon.ts`)
The daemon's poll tick and a `pulse once` in a second terminal both see action #7 with status `approved` and both call
`runApprovedAction`. Walk through what each process does, line by line, and what each returns. Why is the check
`Number(res.changes) === 1` and not a `SELECT` first?

### 8. One pulse at a time (read `claimPulseStart` in `packages/shared/src/db/pulses.ts`)
a) Name the two real triggers in this codebase that can try to start a pulse at the same moment.
b) What would go wrong if `claimPulseStart` were `getRunningPulse()` then `createPulse()` with no transaction?
c) What does the `staleBefore` branch buy you that a plain lock would not?

### 9. Write one characterization test (BY HAND)
Pin today's behavior of the config → argv path so that a future change to it is a *visible* test diff. In a new file
`packages/core/src/claude/argv-from-config.test.ts`:
- build a config with `parseConfig(json, "C:/tmp/pulse.config.json")` from `@pulse/shared` using only the required
  `repo` fields, then call `buildArgv` with `config.claude.*`;
- assert that every `--disallowedTools` value equals `DEFAULT_DISALLOWED_TOOLS`, in order;
- assert that an `extraArgs` value in the config appears **after** the last `--disallowedTools` pair.
Run it (`npm ci` once at the root first, then `cd packages/core && npx vitest run src/claude/argv-from-config.test.ts`).
It must pass on `master` — a characterization test describes what *is*, not what should be. Keep the file only in a scratch
worktree or delete it by name afterwards (`Remove-Item <file>` — a single file, never `-Recurse`).

### 10. (Warm-up for Drill 1) What is `node_modules/@pulse/core`?
Without running `npm ci`, answer from `package.json` and `packages/*/package.json`:
a) After `npm ci`, what will `node_modules/@pulse/core` be on Windows — a copy, a symlink, or a junction — and what does it
point to?
b) Give a **read-only** PowerShell command that would show you that it is a link and where it points.
c) Why is `rm -rf node_modules` on that tree different from `rm -rf` on an ordinary folder?

# SEALED — model answers for training/interview/TECHNICAL_QUESTIONS.md

*Added in B08 (2026-09-26) to fill a gap: the original kit said "the code is the answer key", which works for a senior but
leaves a junior with no way to grade themselves. These are model answers, each anchored to a file. Your answer is good if it
cites the same mechanism in your own words; it does not need to match the wording.*

1. **Why a deny list at all?** `packages/shared/src/config.ts`, comment above `DEFAULT_DISALLOWED_TOOLS`: deny rules beat
   allow rules in Claude Code, so write verbs stay blocked *even if someone widens `allowedTools`* in `pulse.config.json`.
   The allow list constrains the model; the deny list constrains the next human (operator or PR author) who "just adds
   `Bash(gh:*)`". Strong answers add the caveat: an operator who *sets* `disallowedTools` replaces the defaults (review P1-4).

2. **Layers attacker text must pass** (issue body → real `gh` write), in order:
   (1) tool permissions — `gh` write verbs are not allowed and are explicitly denied, so the model cannot write directly
   (`config.ts`; incident 001 is this layer failing); (2) the only write channel is the JSON `proposedActions` array parsed by
   `packages/core/src/prompt/parse.ts` and schema-checked (`ProposedActionSchema`, `packages/shared/src/report.ts`);
   (3) `validateProposedAction` against the fixed `ACTION_DEFS` catalog with zod params (`action-defs.ts`, `execute.ts`) —
   unknown types become `skipped`; (4) risk from the registry: `risky` → `pending_approval`, human click in the dashboard
   (`packages/dashboard/lib/actions.ts` → guarded `decideAction`); (5) `maxSafeActionsPerPulse` caps what safe actions can do
   per pulse; (6) execution only via `executeAction` building argv itself. Weak spot to name: `extractJsonObject` takes the
   last fence (P1-1), so injected *report-shaped* text can reach layer 3 as if the model wrote it.

3. **Why risk lives in `ActionDef`.** Because the model's output is attacker-influenced. If risk were a model field, injected
   text (or a confused model) could label `gh.issue.close` "safe" and skip the human gate. The registry makes risk a property
   of the *action type*, decided by code reviewed by humans. `ProposedActionSchema` doesn't even have a `risk` key.

4. **Last-fence parsing.** Failure mode: the model quotes attacker text containing a report-shaped ```json fence *after* its own
   report; the parser attributes it to the agent (review P1-1). Fix the contract: reject messages with more than one valid
   report candidate, or better, stop scraping free text — require a single machine-readable final output channel.

5. **`claimPulseStart` without a transaction.** Check-then-act: two callers both see no running pulse and both insert → two
   concurrent `claude -p` sessions on one repo, duplicate safe actions, double cost. Real triggers: the daemon's cron tick
   (`trigger "schedule"`, `packages/core/src/daemon.ts`) and `npm run pulse:once` (`"manual"`, `packages/core/src/cli.ts`),
   plus `"startup"` catch-up or a second daemon. `BEGIN IMMEDIATE` (`withTransaction`, `db/connection.ts`) takes the write lock
   before the read, so only one caller gets `created: true`.

6. **`taskkill /T /F` vs `child.kill()`.** On win32 the `claude` CLI is a `.cmd` shim, spawned with `shell: true`
   (`invoke.ts`), so `child` is `cmd.exe`; the real `claude`/`node` process is a grandchild. `child.kill()` kills only the
   shell and orphans the worker. `taskkill /pid <pid> /T /F` kills the whole tree. (`child.unref()` kills nothing — incident 002.)

7. **Risky action path.** `runner.ts` inserts it `pending_approval` → dashboard `approveAction` → `decideAction` guarded
   `UPDATE … WHERE status = 'pending_approval'` → `approved` → daemon poll lists `approved` rows → `runApprovedAction` →
   `claimAction(db, id, ["approved"])` → `executeAction` → `finalizeAction`. The guard that matters most:
   `claimAction`'s `fromStatuses` = `["approved"]`. If it also accepted `pending_approval`, or the poll listed pending rows,
   the human step would be skipped entirely. `decideAction`'s guard stops re-deciding an already executed/rejected row.

8. **Runaway limits.** `maxTurns` (40) bounds agent loop length/cost; `timeoutMs` (15 min) bounds wall time and relies on
   `killTree`; `maxSafeActionsPerPulse` (10) bounds unattended writes per pulse (extra safe actions get demoted to approval);
   `MAX_BODY_CHARS` (25k) bounds comment size and keeps argv under Windows' 32,767 limit; `maxOpenTicketsInPrompt` /
   `maxTicketBodyChars` / `maxPlaybookChars` bound prompt size (cost and context overflow). Comfortable doubling: prompt caps
   and `maxTurns` (cost only). Push back on: `maxSafeActionsPerPulse` (more unattended writes) and `timeoutMs` without proof
   the kill path works. Missing entirely: a rolling spend budget (review P2-1).

9. **Never leave a pulse `running`.** Contract comment at the top of `packages/core/src/pulse/runner.ts`: it never throws and
   never leaves a pulse row in `running`. A stuck `running` row makes `claimPulseStart` refuse every subsequent pulse (until
   it ages past `staleBefore`) — one bad pulse would silently stop the heartbeat for everyone, which is worse than the
   original failure. In a request handler a failure affects one request; here it affects all future ones.

10. **Verifying an agent PR here.** Run the suites of the packages touched (`npx vitest run` in `packages/shared`,
    `packages/core`, `packages/dashboard`; `npm run typecheck`), first `src/config.test.ts` if tool lists changed and
    `src/claude/invoke.test.ts` if spawn/kill changed. Grep the diff for `mock`, `TODO`, `skip(`, `only(`, hardcoded
    `ok: true`, swallowed `catch {}`. Migrations: `MIGRATIONS` in `packages/shared/src/db/connection.ts` is forward-only
    (`version` + `up`, no `down`), so "reversible" means: additive change only (new nullable column/table), a new
    `version` entry rather than editing `migrateV1`, and a test that opens an existing v1 DB and migrates it. Plus a mutation
    check on any new test. See `learn/01-agentic-practice.md` checklist.

# Sealed review — Pulse orchestrator

Staff-level findings, ranked by production severity. Evidence paths are
exact; line numbers may drift a few lines if the file changes — search the
quoted symbol if a number is stale.

## How to read this against your own list

This codebase already went through one real review-and-fix pass (commit
`99927e3`, "apply 17 verified review findings"). That pass fixed the
obvious things: a `Bash(gh:*)` allowlist hole, a non-atomic pulse claim, a
one-shot recovery sweep. What's left below is what survived that pass —
mostly narrower, more structural issues. If your list is shorter than this
one, that's expected; the point of the exercise is the *categories* you
checked, not the raw count.

---

## P1 — real risk, worth a follow-up ticket

### P1-1. `extractJsonObject` trusts the LAST fenced JSON block, even inside quoted attacker text
**Evidence:** `packages/core/src/prompt/parse.ts:8-27` (`JSON_FENCE_RE`, `extractJsonObject`); the model investigates the target repo read-only via `gh issue view`/`gh pr view` (`packages/shared/src/config.ts` `DEFAULT_ALLOWED_TOOLS`), so an attacker who opens an issue controls text the model reads.

`extractJsonObject` prefers the *last* ` ```json ` fence in the model's
final message. If the model's answer quotes source material it read (a
normal, even encouraged, agent behavior — "here's what issue #42 says")
*after* its own conclusion, and issue #42's body itself contains a
fenced block formatted to look like a `PulseReport` — say, one proposing
`gh.issue.comment` with attacker-authored text, or a `ticketOps` entry
that closes a real ticket — the parser has no way to tell the model's own
report from a report-shaped quote the model reproduced from something it
read. It will parse and act on whichever fence is *last* in the text.

**Why it matters in production:** this is the parsing-layer version of
prompt injection: the attack surface isn't "the model runs an arbitrary
command" (that's separately defended — see the allow/deny lists and the
`ACTION_DEFS` registry) but "the orchestrator attributes attacker-authored
*content* to the agent's own judgment." Impact is bounded today — a
spoofed action still has to be a real `ACTION_DEFS` type, still passes
through `validateProposedAction`'s zod schema, and a `risky` type still
needs human approval — but a spoofed `safe` action (comment, add labels)
would execute with zero human step, and the audit trail would say "Pulse
decided to do this" when actually an issue author wrote the JSON.

**What to ask the author:** either require the report to be the *only*
fenced block in the message (reject the parse if more than one candidate
balances), or move to a stricter contract — a final tool call
(`--output-format json` machine field, not scraped from free text) instead
of scanning the transcript for a fence.

### P1-2. Stale-action recovery keys off `created_at`, not "when it actually started running"
**Evidence:** `packages/shared/src/db/actions.ts` `failStaleExecutingActions` (`WHERE status = 'executing' AND created_at < olderThanIso`); called from `packages/core/src/daemon.ts` `recoverStaleRows` with cutoff `now - (DEFAULT_GH_TIMEOUT_MS + STALE_PULSE_GRACE_MS)` (≈ 6 minutes); `actions` table schema in `packages/shared/src/db/connection.ts` has `created_at`, `decided_at`, `executed_at` but **no** "claimed/started executing at" column.

A `risky` action's `created_at` is stamped the moment the *pulse* proposes
it — which can be hours or days before a human approves it in the
dashboard (`packages/dashboard/lib/actions.ts` `decideAction`). The moment
`claimAction` flips it to `'executing'` (`packages/core/src/daemon.ts`
`runApprovedAction`), its `created_at` is already older than the 6-minute
staleness cutoff, so the *very next* poll tick's `recoverStaleRows()` can
mark a `gh` call that started 10 seconds ago as
`"Marked failed: action was abandoned while executing (stale recovery)"` —
while the real `gh` process is still running. `finalizeAction`'s later
write (`packages/shared/src/db/actions.ts`, no status guard) overwrites it
with the true outcome once the call finishes, so there's no double
execution and no lost side effect — but the dashboard briefly shows a
false "abandoned" failure for exactly the actions that took the longest to
get approved, which is the normal case for anything actually risky.

**Why it matters in production:** an operator who checks the Approvals
page right after approving a slow action sees a lie, and if they build any
automation or alerting on `actions.status`, this is a false-positive
generator. It also erodes trust in the one audit trail this system has for
human-approved writes.

**What to ask the author:** add a `claimed_at` (or reuse `decided_at` for
the running-cutoff comparison) and key the staleness sweep off that
instead of `created_at`.

### P1-3. `PulseReport` fields are shape-validated, never fact-checked against the investigation
**Evidence:** `packages/core/src/prompt/parse.ts` `parsePulseReport` (zod
`safeParse` only); `packages/shared/src/report.ts` `PulseReportSchema`;
nothing in `packages/core/src/pulse/runner.ts` cross-checks a `finding`'s
claim (e.g., "CI is green on PR #12") against real tool output the
`--output-format json` envelope also carries (`num_turns`, cost, etc.).

The orchestrator correctly distrusts the model for *actions* (safe/risky
classification, a fixed action catalog, zod param validation — see
`packages/shared/src/action-defs.ts`) but fully trusts it for *findings*
and ticket operations. A model that hit its turn/time budget early, or one
whose tool calls silently failed, can emit a schema-valid `PulseReport`
whose `findings`/`summary` describe an investigation that didn't actually
happen, and nothing downstream can tell the difference — the ticket store
just records it as ground truth (`applyTicketOps` in `runner.ts`).

**Why it matters in production:** this is close to structural — you can't
fully solve "does the report reflect real work" without re-running the
investigation yourself, which defeats the point. But right now there's not
even a *cheap* sanity check (e.g., flag a report with `numTurns` near 1 and
several findings as suspicious, or a report whose duration is far below
the historical average for this repo). Worth naming even though it's not a
one-PR fix.

### P1-4. Overriding `claude.disallowedTools` in `pulse.config.json` replaces the deny list instead of extending it
**Evidence:** `packages/shared/src/config.ts` `ConfigSchema` —
`disallowedTools: z.array(z.string()).default([...DEFAULT_DISALLOWED_TOOLS])`;
confirmed by `packages/shared/src/config.test.ts` `"lets an explicit config
override both lists"`, which asserts the override *replaces*
(`toEqual(["Bash(gh:*)"])`), not merges.

If an operator edits `pulse.config.json` to add one extra deny rule (a
very plausible edit — "our org also uses `gh org` commands, deny those
too"), and pastes only their new entry instead of the whole default array,
every other default deny rule silently disappears — `gh pr merge`,
`gh secret set`, `gh api`, `gh issue delete`, all of it. There's no runtime
validation after config load that re-checks the resulting list still
blocks the dangerous verbs; the only test (`config.test.ts`, "keeps allow
and deny lists disjoint") exercises the *default* export, not whatever a
real operator's JSON produced.

**Why it matters in production:** this is the exact class of bug the
codebase's own comment in `config.ts` warns about ("never the blanket
`Bash(gh:*)`... that would bypass the safe/risky approval gate") — except
reachable through configuration instead of code, which means it isn't
caught by code review at all.

**What to ask the author:** either provide `extraDisallowedTools` (appends
to the default) instead of a replacing `disallowedTools`, or validate at
config-load time that the resolved deny list is a superset of a
non-negotiable minimum.

---

## P2 — real, bounded impact or already partially mitigated

### P2-1. No rolling cost/spend budget, only a per-pulse safe-action cap
**Evidence:** `packages/shared/src/config.ts` `limits.maxSafeActionsPerPulse`
(default 10); `pulses.cost_usd` is recorded per row
(`packages/shared/src/db/pulses.ts`) but nothing sums it over a day/week or
alerts on a trend change. A playbook edit or a repo that suddenly has a lot
more open issues could quietly raise the average `cost_usd` per pulse with
no operator-visible signal short of manually querying `pulses`.

### P2-2. Dashboard has no auth; approving a risky action is a single unauthenticated form POST
**Evidence:** `packages/dashboard/lib/actions.ts` `approveAction` — no
session check, only a same-origin check in the (unrelated) workspace API
route. Consistent with the stated "local, single-user" threat model in
`README.md`, but nothing in the code enforces that assumption (no bind to
`127.0.0.1` documented as required, no warning if `next start -H 0.0.0.0`
is used). Worth a one-line doc callout, not a code fix, unless this ever
runs somewhere shared.

### P2-3. Duplicate proposed actions within one report aren't deduped
**Evidence:** `packages/core/src/pulse/runner.ts` `applyProposedActions`
loops `report.proposedActions` with no de-dup key. A report proposing the
same `gh.issue.comment` on the same issue twice posts it twice (each
consumes one slot of the per-pulse safe-action cap). Low impact (idempotent
enough — an extra comment, not data loss) but a real, observable "why did
Pulse comment twice" support question.

### P2-4. `requestPulseNow`'s "already pending" check is check-then-act
**Evidence:** `packages/dashboard/lib/actions.ts` `requestPulseNow` calls
`hasPendingPulseRequest` then `requestPulse` as two separate statements,
not one guarded transaction like `claimPulseStart`. Two people clicking
"run pulse now" in two browser tabs within the same instant could both
pass the check and insert two `pulse_requests` rows. Low stakes — the
daemon's `poll()` only ever consumes one request per tick via
`consumePulseRequest`, and a second leftover request just triggers one
extra pulse later — but it's an inconsistency worth naming next to
`claimPulseStart`, which got the atomic treatment for the exact same shape
of race.

---

## P3 — nits / hygiene

### P3-1. `killTree`'s default is now the single point of failure for "does the agent process ever actually die"
**Evidence:** `packages/core/src/claude/invoke.ts` — this isn't a defect
in the current code (it's well-tested: `invoke.test.ts` has five separate
timeout/kill scenarios), but it's worth reviewers knowing that this one
function is 100% of what stands between a hung `claude` subprocess and an
orphaned process tree. A future "cleanup" refactor here (see the seeded
incident in `training/incidents/`) has no independent backstop.

### P3-2. `MAX_BODY_CHARS` comment cites a Windows `CreateProcess` argv limit, but bodies never reach argv unquoted-length analysis at the zod-validation layer
**Evidence:** `packages/shared/src/action-defs.ts` — the 25k cap is
correct and well-reasoned, but it's enforced once, at schema level, with
no test asserting the actual built `gh` argv (`packages/core/src/actions/execute.ts`
`buildInvocation`) plus the rest of a realistic argv (`-R owner/name`,
flags) stays under 32767 chars for the worst-case owner/repo name length.
Almost certainly fine in practice; nobody has proven the headroom margin.

### P3-3. `unionboot`-style large-repo backlog isn't specifically load-tested
**Evidence:** `maxOpenTicketsInPrompt` (30) and `maxTicketBodyChars` (500)
cap prompt size, but there's no test simulating a `tickets` table with,
say, 5,000 rows to confirm `listTickets`'s query plan (indexed on
`status`, `updated_at` per the schema) stays fast as the table grows. Low
priority for a single-user local tool, but worth a note if this pattern
gets reused for a shared/team deployment.

---

## Notable strengths (recognize these, don't just hunt for bugs)

- **Defense in depth on the concurrency-critical paths.** `claimPulseStart`
  (atomic `BEGIN IMMEDIATE`, self-healing stale sweep) and `claimAction`
  (single guarded `UPDATE ... WHERE status IN (...)`, `changes === 1`
  check) are both correct, both tested with real multi-process races
  (`packages/shared/src/db/pulses.test.ts`, "three real processes claiming
  at once"), and the daemon's `poll()` even anticipates and compensates
  for the specific check-then-act race in its own manual-pulse-request
  path (`packages/core/src/daemon.ts`, "pulse request re-queued" comment).
- **The permission model puts risk classification in code, not in the
  model's hands.** `ACTION_DEFS` (`packages/shared/src/action-defs.ts`)
  decides `safe` vs `risky` server-side; the model can propose anything,
  but it can't upgrade its own request's trust level.
- **The prompt never travels over argv**, specifically to dodge the
  Windows command-line length limit (`invoke.ts`), and the deny list is
  documented as beating the allow list *by design*, not by accident.
- **Old-AI-generated smells: none found.** No fake integrations, no
  assertion-free tests, no hardcoded secrets, no missing transaction
  boundaries on the paths that need them. This is itself worth naming in
  a review — a codebase that has already had one real fix pass looks
  different from one that hasn't, and recognizing that difference (so you
  calibrate effort toward the *remaining* gaps instead of re-finding
  what's already fixed) is a staff-level skill.

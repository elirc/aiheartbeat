# Training materials — Pulse orchestrator (B04, DRILL tier)

Batch focus: **agentic engineering** — the safety and reliability of
software that runs coding agents (permission boundaries, injection,
sandboxing, human verification gates, cost/runaway limits). This project
was picked for this batch because it's a real hourly `claude -p`
orchestrator with a genuine safe/risky approval gate, and a prior review
already caught and fixed a `Bash(gh:*)` permission hole plus a stale-pulse
concurrency wedge — the seeded incidents here are variations on exactly
that theme, planted fresh on top of the current (already-fixed) code.

DRILL tier: Phase 3 (blind review + incidents) plus a small interview kit.
No ladder/, navigation/, or full agentic/ folder — this project already
has strong existing upskilling material for the *other* half of the repo
(the personal workspace feature); see "existing material" below.

## Suggested order (≈3–4 hours)

1. **`review/EXERCISE.md`** (60 min) — blind review of the agent-loop code.
   Compare with `_answers/review.md` via `review/COMPARE.md` (20 min).
2. **`incidents/001-gh-write-allowlist-leak.md`** (30–45 min) — diagnose,
   then check out `training/incidents/001-gh-write-allowlist-leak` locally
   to read the actual diff before opening the sealed answer.
3. **`incidents/002-timeout-no-kill.md`** (30–45 min) — same pattern, branch
   `training/incidents/002-timeout-no-kill`.
4. **`interview/TECHNICAL_QUESTIONS.md`** (45–60 min) — answer all 10 from
   the code, no sealed answer file (the code is the answer key).
5. **`interview/PROJECT_STORIES.md`** — fill in after 1–4, using your own
   findings, not the sealed answers verbatim.

## Working the incidents

Each incident is a real commit on its own branch, based on the same `HEAD`
this README's `training/` commit sits next to:

```
git log --oneline training/incidents/001-gh-write-allowlist-leak -3
git diff master training/incidents/001-gh-write-allowlist-leak
```

Read the incident brief first (no cause hint), form a hypothesis, *then*
look at the diff, *then* open the sealed answer in `_answers/incidents/`.
Both incidents' sealed answers cite an existing test in the repo that
already fails on the incident branch — run it yourself:

```
# incident 001
cd packages/shared && npx vitest run src/config.test.ts

# incident 002
cd packages/core && npx vitest run src/claude/invoke.test.ts
```

(`npm ci` once at the repo root first if `node_modules` isn't present.)

## Layout

- `review/EXERCISE.md`, `review/COMPARE.md`, `_answers/review.md` — Phase 3.1.
- `incidents/*.md`, `_answers/incidents/*.md` — Phase 3.2 (2 incidents, DRILL cap).
- `interview/PROJECT_STORIES.md`, `interview/TECHNICAL_QUESTIONS.md` —
  small Phase 5 interview kit (DRILL tier: no `SYSTEM_DESIGN.md`,
  `MOCK_DEFENSE.md`, or `FLASHCARDS.md` — those are LAB-tier only).

## Existing material in this repo (not written by this pass)

Two untracked, uncommitted doc trees already exist at the repo root:
`astraupskill/` (7-chapter course) and `dfableandopus/` (interview prep) —
both about the **personal workspace feature**
(`packages/dashboard/lib/workspace-store.ts` and friends: SQL
collection-name interpolation, Zod boundary validation, `BEGIN IMMEDIATE`
transactions), which is a completely different part of this repo from the
agent-loop code this batch covers. No overlap, no duplication. See the
batch report for the KEEP/MERGE/CONVERT/IGNORE verdict on those trees —
short version: **KEEP both, as-is**, they're strong and already
committed-quality despite being untracked.

`playbooks/` (triage-new-issues, stale-prs, ci-health) are real operational
runbooks the agent itself reads every pulse — not training material, but
worth reading once to understand what "safe" investigation looks like in
this system's own words.

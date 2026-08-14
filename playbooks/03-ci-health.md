# Playbook 03 — CI health

## Goal

The default branch's CI should be green. When it breaks, find out which run broke it,
roughly why, and make sure the breakage is tracked until it is fixed. Spot flaky or
slowly-degrading workflows before they erode trust in CI.

## When to act

- The most recent run of any workflow on the default branch failed.
- A workflow shows a flaky pattern: alternating pass/fail on the same commit range, or
  failures that succeed on re-run.
- Runs are getting dramatically slower or hitting timeouts.
- Skip when the latest default-branch runs are green and no open CI ticket exists —
  then just close out any stale CI tickets.

## How to investigate (READ-ONLY)

```
gh run list --branch main --limit 20 --json databaseId,workflowName,status,conclusion,headSha,createdAt,event
gh run list --workflow "<name>" --limit 20 --json databaseId,conclusion,headSha,createdAt
gh run view <run-id> --json jobs,conclusion,headSha,displayTitle
gh run view <run-id> --log-failed
```

Correlate the first failing run's `headSha` with `git log --oneline` to identify the
suspect commit, and read the failing step's log to classify the failure (compile error,
test failure, infra flake, quota). Use Read/Grep on the repo to sanity-check whether the
failing test relates to the suspect commit. Do not re-run workflows or modify anything.

## What to record

- Severity guidance:
  - `critical` — default branch CI is red right now (broken build/tests), or a release
    workflow failed.
  - `warning` — flaky workflow, intermittent infra failures, significant slowdown, or a
    required check failing only on PR branches.
  - `info` — a one-off failure already fixed by a later green run.
- **Check open tickets first.** Keep ONE Pulse ticket per distinct breakage or flaky
  workflow — reference it by PL-key and update it with new evidence (run IDs, suspect
  SHA) rather than opening a near-duplicate each pulse. Note run IDs in the ticket body
  so future pulses can tell old failures from new ones.
- When CI goes green again, close the ticket (`done`) with a comment naming the fixing
  commit or run.

## What to propose

- `gh.issue.comment` (safe) — if an existing GitHub issue tracks the breakage, post your
  findings there: first bad run, suspect commit, failing step excerpt.
- `gh.pr.comment` (safe) — if a specific open PR introduced the failure or is blocked by
  it, tell its author precisely what is failing.
- `gh.issue.create` (risky) — for a confirmed, ongoing main-branch breakage or a
  recurring flake with no tracking issue. Title like "CI: <workflow> failing on main
  since <sha7>"; body with run links, failing step, and your analysis. Needs approval.
- `gh.issue.addLabels` (safe) — add `ci` / `flaky-test` style labels to the tracking
  issue if those labels exist.

## Guardrails

- Only propose catalog action types; you cannot re-run, cancel, or fix CI yourself.
- One tracking issue per breakage — search open issues (`gh issue list --search "CI"`)
  and your own tickets before proposing `gh.issue.create`; prefer commenting on an
  existing issue or updating your existing PL ticket.
- Do not comment on the same failure twice: if a previous pulse already reported run
  N's failure (check the ticket history and the issue's comments), stay silent until
  there is a NEW failing run or new evidence.
- Never blame a person; report commits and runs, not authors.
- A single red run on a historically green workflow is `info` until it repeats — wait
  for a second data point before opening tickets or issues.

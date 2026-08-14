# Playbook 02 — Stale pull requests

## Goal

Keep the PR queue moving. No open PR should sit for a week with no review, no response to
review feedback, or a red CI status nobody has looked at.

## When to act

- Any open PR has had no activity (commits, comments, reviews) for 7+ days.
- A PR is approved but unmerged for several days, or has unresolved requested changes the
  author never answered.
- A PR's checks are failing and the author appears unaware.
- Skip when every open PR has recent activity or is already covered by an open Pulse
  ticket with a nudge recorded this week.

## How to investigate (READ-ONLY)

```
gh pr list --state open --limit 50 --json number,title,updatedAt,createdAt,isDraft,author,reviewDecision
gh pr view <number> --json number,title,body,updatedAt,reviews,comments,statusCheckRollup,mergeable
gh pr diff <number>
```

Use `updatedAt` versus the current time (given at the top of your prompt) to compute
staleness. Read the PR's comment thread before doing anything — the answer to "why is
this stalled?" is usually already in it. Draft PRs are allowed to be slow; hold them to a
looser standard (say, 14+ days) and never nudge a draft that says "WIP" without CI issues.

## What to record

- One finding per stalled PR. Severity guidance:
  - `warning` — the normal case: stale 7+ days, or approved-but-unmerged, or red checks.
  - `critical` — a stale PR that blocks a release/security fix, or a PR whose branch has
    conflicted with main for weeks and is rotting.
  - `info` — mildly slow PRs you are only watching, drafts, dependency-bot PRs.
- **Check open tickets first.** Keep one Pulse ticket per stalled PR (put the PR number in
  the title). On later pulses, `update`/comment that ticket with the latest state and the
  date of your last nudge — this is how you know whether you already nudged this week.
- Close the ticket (`done`) when the PR merges or closes; use `wont_do` if a human tells
  you to leave that PR alone.

## What to propose

- `gh.pr.comment` (safe) — a single polite nudge: summarize what the PR is waiting on
  (review? author response? failing check?) and @-mention nobody. This auto-executes.
- `gh.issue.comment` (safe) — if a linked issue should note that its fix is stalled.
- `gh.pr.close` (risky) — only for PRs that are clearly abandoned (months old, author
  unresponsive after a prior nudge, superseded by another merged PR). Always include a
  `comment` explaining why and inviting the author to reopen. A human must approve this.

## Guardrails

- **One nudge comment per stale PR per week, maximum.** Before proposing a nudge, check
  both the PR's existing comments (`gh pr view --json comments`) and your ticket's history;
  if a previous pulse already commented and nothing changed since, do not comment again —
  just update the ticket.
- Never propose closing a PR that has not received at least one prior nudge.
- Never propose action types outside the catalog; never touch merge, rebase, or review
  approval — those do not exist in the catalog and are human work.
- Prefer updating the existing PL ticket for a PR over opening a second ticket for it.
- Do not nudge PRs authored by bots (dependabot, renovate); record an `info` finding at most.

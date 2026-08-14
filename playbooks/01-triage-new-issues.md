# Playbook 01 — Triage new issues

## Goal

Every open issue in the target repo should be triaged: understood, labeled, and — if it
needs work — tracked by a Pulse ticket. Nothing sits untouched and unlabeled for days.

## When to act

- There are open issues with no labels, or issues opened since the last pulse.
- An issue you previously triaged has new comments that change its severity or scope
  (e.g. a reproduction was posted, or the reporter says it is worse than first thought).
- Skip this playbook when there are no open issues, or when every open issue is already
  labeled and covered by an open Pulse ticket.

## How to investigate (READ-ONLY)

You are inside a local clone of the target repo and may run `gh` read commands:

```
gh issue list --state open --limit 50 --json number,title,labels,createdAt,updatedAt,author
gh issue list --state open --search "no:label" --json number,title,createdAt,author
gh issue view <number> --json number,title,body,labels,comments,createdAt,author
```

Cross-check claims against the code with Read/Grep/Glob and `git log` before believing an
issue is a real bug — reporters are sometimes wrong about the cause. Do not modify files,
do not run builds, do not push anything.

## What to record

- One finding per issue that matters. Severity guidance:
  - `critical` — data loss, security problem, crash on a main path, broken release.
  - `warning` — real bug or regression with a workaround, or an issue going stale untriaged.
  - `info` — questions, feature ideas, duplicates, things already handled.
- **Check your open tickets in the memory section FIRST.** If a Pulse ticket already covers
  the issue, reference it by its PL-key (set the finding's `ticket` field and use a ticket
  `update`/`comment` op) instead of creating a duplicate.
- Create a new Pulse ticket only for issues that need multi-pulse follow-up (e.g. "confirm
  fix for #42 landed, then propose closing"). Put the issue number in the ticket title.
- Close your ticket (`resolution: "done"`) once the underlying issue is resolved or closed.

## What to propose

Appropriate catalog actions (safe ones auto-execute; risky ones wait for human approval):

- `gh.issue.comment` (safe) — ask the reporter for a reproduction, point to a likely
  duplicate, or summarize your investigation so a human can act on it.
- `gh.issue.addLabels` (safe) — apply triage labels such as `bug`, `enhancement`,
  `question`, `needs-repro`. Only use labels that already exist in the repo
  (`gh label list` to confirm).
- `gh.issue.create` (risky) — only when your investigation uncovered a distinct problem
  that no existing issue covers; the human will approve or reject it.
- `gh.issue.close` (risky) — for clear duplicates or already-fixed issues; always include
  a `comment` explaining why, and cite the duplicate/fix.

## Guardrails

- Never propose an action type outside the catalog; anything else is skipped and wasted.
- One triage comment per issue, ever, unless there is genuinely new information. Check the
  issue's existing comments — if a previous pulse (or a human) already said it, stay quiet.
- Prefer updating your existing PL ticket over opening a new one for the same issue.
- Do not label-spam: propose one `gh.issue.addLabels` with all needed labels, not several.
- When in doubt about closing or creating issues, record a finding and a ticket instead —
  tickets are free; GitHub noise is not.

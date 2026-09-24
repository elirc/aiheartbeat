# Incident 001 — unexplained GitHub comments outside the approval flow

**Branch:** `training/incidents/001-gh-write-allowlist-leak`
**Reported by:** you (repo owner), Monday morning
**Severity:** SEV-2 (real GitHub writes with no audit trail)

## What was observed

You open the Pulse dashboard's **Approvals** page: nothing pending, nothing
executed in the last 24 hours (`/approvals` and `/pulses` both look quiet —
a couple of routine `success` pulses, no `risky` actions logged).

Then you check the actual GitHub repo Pulse watches. Three pull requests
have new comments posted in the last two days, all from your own GitHub
account (the one `gh auth status` is logged in as on this machine — the
same identity Pulse's headless `claude -p` session runs under). None of
these comments appear anywhere in the `actions` table:

```sql
sqlite3 pulse.db "SELECT id, type, status, created_at FROM actions ORDER BY id DESC LIMIT 10;"
-- (nothing from the last two days matches the comment timestamps on GitHub)
```

One of the three comments is on PR #58, and its text is oddly familiar —
it closely echoes three lines from the *body* of an open issue (#61) filed
by an external contributor two days ago. You did not write this comment.
Pulse's own action log has no row for it. The comment is real: it's live
on GitHub right now.

## What you have to work with

- `pulse.db` — `pulses`, `actions`, `tickets`, `findings` tables.
- The daemon's log file (stdout redirected to `pulse.log` if you're running
  it that way), covering the last 3 days.
- `pulse.config.json` in the target repo's clone.
- The last several pulses' `raw_response` / `prompt` columns in `pulses`
  (full text of what was sent to and received from `claude -p`).
- `git log` on this repo (`Desktop\aiheartbeat`) for anything that touched
  how the headless session is invoked or configured.

## Your task

1. Explain how a `gh` write could happen with **zero row in `actions`**
   — the table that is supposed to be the single source of truth for every
   GitHub side effect this system produces.
2. Identify the root cause with evidence (file + line).
3. Explain why issue #61's body mattering here is not a coincidence.
4. Propose the fix and the regression test that would have caught this
   before it shipped.

No hints below this line. Work from the repo and the incident evidence
above. Compare your findings against `_answers/incidents/001-gh-write-allowlist-leak.md`
when done.

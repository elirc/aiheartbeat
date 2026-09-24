# Compare your review against the model review

Do this AFTER you finish `EXERCISE.md` and before opening `_answers/review.md`.

1. Open `_answers/review.md` side by side with your own list.
2. For each finding in the sealed answer, mark:
   - **HIT** — you found the same issue (same file/line or same mechanism).
   - **MISSED** — you didn't have it.
   - **DIFFERENT SEVERITY** — you found it but ranked it higher/lower.
3. For each finding you had that ISN'T in the sealed answer: decide if it's
   a real finding the model missed (good — write it up, it's a genuine extra)
   or a false positive (write down why it's actually fine here).

## Scorecard

| # | Finding (short) | You had it? | Severity match? | Notes |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| ... | | | | |

## The pattern behind what you missed

For every MISSED item, answer in one sentence: *what habit would have caught
this?* ("I don't trace what happens when a check-then-act crosses a process
boundary", "I didn't ask what the model's own output is allowed to control",
"I read the happy path and didn't check the recovery/sweep code.") Collect
these sentences — they're your actual review checklist for the next project,
more useful than the findings themselves.

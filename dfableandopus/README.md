# Interview prep: the Pulse personal workspace

This folder turns the Pulse dashboard workspace feature into hiring material. The `astraupskill/` course next door teaches how the code works; this folder is about answering for it in a room, on a screen share, and in a take-home.

## The pitch, one paragraph

Pulse is a local-first Next.js 16 dashboard whose personal workspace stores projects, tasks and job applications in SQLite through `node:sqlite`. One module, `packages/dashboard/lib/workspace-store.ts`, owns every statement: it opens the database with `PRAGMA foreign_keys = ON` (`packages/dashboard/lib/workspace-store.ts:33`), validates records with Zod after merging the incoming patch onto the stored row, and holds `BEGIN IMMEDIATE` across read, merge, validate, write and reread. The collection name is the one piece of caller input that becomes SQL text rather than a bound parameter, so `assertCollection` (`packages/dashboard/lib/workspace-store.ts:7`) proves it is an own property of the schema map before `workspace_${collection}` is assembled. The fix I can talk about is that guard plus its regression, and the versioned all-or-nothing `importWorkspace` built on the same transaction discipline.

## Which roles this maps to

TypeScript/Node backend and full-stack roles: Next.js App Router route handlers, Zod at the boundary, SQL transactions, foreign-key semantics, input-validation security. Most answers translate directly to Express + Postgres or to ASP.NET Core + EF Core by naming the equivalent layer.

## Two-week plan

| Days | Work |
|---|---|
| 1-2 | [`01-INTERVIEW-QUESTIONS.md`](01-INTERVIEW-QUESTIONS.md) screening group, out loud, beside the source |
| 3-5 | The deep-dive group, then [`03-CODE-READING-DRILL.md`](03-CODE-READING-DRILL.md) drills 1-3 |
| 6-7 | [`02-STORIES-AND-RESUME.md`](02-STORIES-AND-RESUME.md): rehearse all three STAR stories until the Result numbers are automatic |
| 8-9 | Drills 4-6, timed, no scrolling back to the store |
| 10-11 | [`04-TAKE-HOME.md`](04-TAKE-HOME.md) end to end, in 4 hours, and grade yourself against the rubric |
| 12-13 | [`05-SYSTEM-DESIGN-FOLLOWUPS.md`](05-SYSTEM-DESIGN-FOLLOWUPS.md), whiteboarding each answer from the current code outward |
| 14 | [`06-FLASHCARDS.md`](06-FLASHCARDS.md) both directions, plus the behavioural group of 01 |

## Honesty rule

The course states its limits and so do these answers. There is no authentication, no multi-user isolation, no route test for import, and no demonstrated exploit. Claiming any of those in an interview is the failure mode; naming them is the strong answer.

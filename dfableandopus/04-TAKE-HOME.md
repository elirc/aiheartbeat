# Take-home: restore a workspace from a file

Time box: 3 to 4 hours, inside `packages/dashboard` only. Do not touch `packages/core` or `packages/shared`; they are the automation side of this monorepo and share nothing with the workspace.

## Background you are given

The store at `packages/dashboard/lib/workspace-store.ts` already has `exportWorkspace` (line 132) and `importWorkspace` (line 156). Import is append-only: every row in the file is added to whatever is already there, inside one `BEGIN IMMEDIATE` (line 170) with `ROLLBACK` in the catch (line 220). Nothing exposes it over HTTP. The only user-facing export is the browser download at `packages/dashboard/components/workspace.tsx:121-127`, writing `{ exportedAt, ...workspace }` with no `version` field.

## The assignment

Ship "restore from backup": a user picks an export file and gets that workspace back, replacing what is there.

### Part A: a replace mode in the store (about half the time)

Give `importWorkspace` a mode. In `replace` mode it must empty `workspace_projects`, `workspace_tasks` and `workspace_applications` **inside the same transaction** that inserts the new rows, so a bad row at `tasks[1]` leaves the original workspace intact rather than empty. `append` stays the default, unchanged.

Order matters: tasks reference projects through `project_id REFERENCES workspace_projects(id) ON DELETE SET NULL` (`packages/dashboard/lib/workspace-store.ts:41`), and `PRAGMA foreign_keys = ON` is set at line 33. Decide and justify your delete order in a comment.

### Part B: the HTTP boundary (about half the time)

Expose restore at `POST /api/workspace/import`, a new route file beside the existing one. The existing envelope `z.object({ collection, id, data })` at `packages/dashboard/app/api/workspace/route.ts:12` has no room for a file, so define your own request schema. Requirements:

- Keep the same-origin and content-type check, copied in spirit from `packages/dashboard/app/api/workspace/route.ts:21-23`, returning 403 with the same wording.
- Reuse `WorkspaceInputError` and the status mapping style at line 35: input errors are 400 with the real message, unexpected errors 500 with a generic one. Add one code: a version mismatch returns **409**, not 400, and the body names both versions so the UI can say "this file is version 2, this app reads version 1".
- Return the full workspace on success, the same shape `readWorkspace(db)` returns, so the client can `setWorkspace(result)` exactly as `packages/dashboard/components/workspace.tsx:99` already does.
- Set a request body size limit and state what happens when it is exceeded.

### Part C: the client (optional, only if time remains)

A file input beside the Export button in the footer of `packages/dashboard/components/workspace.tsx`, reusing the `busy` and `notice` state already there. If you build it, a visible confirmation step before a replace is required.

## Acceptance criteria

1. `npx vitest run lib/workspace-store.test.ts` from `packages/dashboard` passes, and the count has grown from 12. Existing cases are not edited.
2. A new test proves that `replace` mode with an invalid row deep in the file leaves the **original** workspace byte-equal, using the whole-read-model comparison style of `packages/dashboard/lib/workspace-store.test.ts:147`, not a row count.
3. A new test proves a successful replace leaves exactly the file's rows, with remapped ids and task-to-project links intact.
4. A new test proves the connection is still usable after a failed replace, in the style of the `"Still writable"` assertion at `packages/dashboard/lib/workspace-store.test.ts:161`.
5. `append` mode behaviour is unchanged: all five existing export/import cases in the `describe("workspace export and import")` block at line 109 still pass untouched.
6. `npx tsc --noEmit` from `packages/dashboard` exits 0.
7. The version-mismatch path returns 409 and the malformed-file path returns 400, documented in the README you submit even if you cannot test the route in-process.

## What to submit

- A branch or patch touching only `packages/dashboard`.
- The new tests in `packages/dashboard/lib/workspace-store.test.ts`, plus the new route file.
- A short `NOTES.md`: delete order and why, status code table, size limit, and an explicit list of what you did not verify. Pasted output of `npx vitest run` and `npx tsc --noEmit` from `packages/dashboard`.

Do not run the daemon or `pulse:once`, and do not point anything at the repository's real `workspace.db`. Every test builds its own database with `openWorkspaceDb(":memory:")` in `beforeEach` (`packages/dashboard/lib/workspace-store.test.ts:10`).

## Grading rubric

| Criterion | Strong | Weak |
|---|---|---|
| Transaction safety | `DELETE FROM` runs after `BEGIN IMMEDIATE` and before the inserts, in the same transaction, with the existing catch/`ROLLBACK` at line 220 reused unchanged | Deletes before `BEGIN`, or opens a second transaction, or adds a catch that swallows and returns a count |
| Test design | The invalid row sits after several successful inserts, and the assertion is `toEqual` over the full `readWorkspace(db)` | Bad row at `projects[0]`, or asserts only that it threw, or asserts a row count |
| Foreign keys | Deletes tasks before projects, or explains why `ON DELETE SET NULL` makes the order safe either way, and does not disable `PRAGMA foreign_keys` | Turns foreign keys off to make the delete work |
| HTTP boundary | Version mismatch is 409 with both versions named, malformed file is 400 with the store's message, unexpected is 500 with generic text, same-origin check preserved | Everything is 400, or the raw error message leaks on the 500 path, or the origin check is dropped for a file upload |
| Backwards compatibility | `append` is the default, the five existing import tests are untouched and pass | Existing tests edited to fit the new signature |
| Honesty of the notes | Names what is untested: no route-level test exists in this package, nothing covers the browser, nothing covers two processes | Claims the endpoint is "fully tested" or "secure" |
| Code fit | Matches the module's existing shape: dense single-purpose helpers, `WorkspaceInputError` for user-fixable problems, messages written as sentences a user reads | Introduces a new error hierarchy, a service class, or a second validation library |

## Reviewer's notes

The first thing looked at is the failing-replace test, specifically which index the bad row occupies. If it is row zero, the submission has not understood the problem, however well the feature code reads.

Second is the catch block. A `DELETE FROM` followed by a throw destroys data when a rollback is missing, and the symptom does not appear at the throw site: the connection is left mid-transaction and the *next* write fails elsewhere. Reusing the existing `catch (error) { db.exec("ROLLBACK"); throw error; }` unchanged is safer than writing a cleverer one.

Third is the status table. 409 for a version mismatch is asked for because it is a conflict about format, not a malformed request, and that distinction is something a reviewer wants argued rather than assumed.

Last is the notes file. This package has no route tests today, so nobody expects the endpoint covered in-process; saying so scores above implying otherwise.

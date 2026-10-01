# Flashcards

Forty pairs. Cover the right column, answer aloud, then check. Run them in both directions once you are fluent left to right.

| Question | Answer |
|---|---|
| Three table names in the workspace | `workspace_projects`, `workspace_tasks`, `workspace_applications` (`packages/dashboard/lib/workspace-store.ts:34-49`) |
| The guard that closes the identifier boundary | `assertCollection`, `packages/dashboard/lib/workspace-store.ts:7` |
| Exact expression inside it | `Object.prototype.hasOwnProperty.call(schemas, collection)` |
| Why not `collection in schemas` | `"constructor" in schemas` is `true`; `in` sees inherited properties |
| Why `.call` rather than `schemas.hasOwnProperty(...)` | The second form is a property lookup an object parsed from JSON can override |
| Error thrown for a bad collection | `WorkspaceInputError("Unknown collection")` |
| The id guard and its rule | `assertId` (line 10): `Number.isSafeInteger(id) && id > 0` |
| Why safe integer and not just integer | Above `2 ** 53` adjacent integers are the same float, so the query addresses the wrong row |
| Three hostile strings in the regression | `__proto__`, `constructor`, `tasks; DROP TABLE workspace_projects;--` |
| Six invalid ids in the regression | `0`, `-1`, `1.5`, `NaN`, `Infinity`, `Number.MAX_SAFE_INTEGER + 1` |
| Test name for the collection regression | "rejects an unknown collection before interpolating SQL" (`packages/dashboard/lib/workspace-store.test.ts:39`) |
| Assertion style that proves nothing was written | `expect(readWorkspace(db)).toEqual(before)` over the whole read model |
| Transaction statement the store opens with | `db.exec("BEGIN IMMEDIATE")`, line 70 |
| What the catch at line 101 does | `db.exec("ROLLBACK"); throw error;` |
| Symptom of a missing `ROLLBACK` | A *later* test fails with a transaction-already-active message |
| Assertion that proves the rollback ran | `saveWorkspaceItem(db, "projects", { name: "Still writable" })` does not throw (line 161 of the test file) |
| Why guards run before `BEGIN` | An invalid identifier has no state to roll back |
| What gives PATCH semantics | `{ ...decode(existing, collection), ...input }` merged before `safeParse`, line 75 |
| Foreign key rule on tasks | `project_id INTEGER REFERENCES workspace_projects(id) ON DELETE SET NULL`, line 41 |
| What deleting a project does to its tasks | Keeps them, sets `project_id` to null; the JSON `data` still says the old id |
| Which representation wins on read | The column: `decode` applies `row.project_id` last, line 58 |
| Why an explicit project-existence `SELECT` at line 83 | Turns a raw foreign-key 500 into a 400 with "The selected project no longer exists." |
| Completion timestamp rule | `task.done ? existing?.completed_at ?? now : null`, line 86 |
| Status for `WorkspaceNotFoundError` | 404 (`packages/dashboard/app/api/workspace/route.ts:35`) |
| Status for `WorkspaceInputError` or `SyntaxError` | 400, with the real message passed through |
| Status when the origin header does not match | 403, "Only requests from this workspace are allowed." (line 21-23) |
| What a 500 returns to the user | "Your changes could not be saved. Please try again." and never the real message |
| The request envelope | `{ collection, id, data }`, `z.enum` collection, optional positive int id, `data: z.unknown()` (line 12) |
| What `.safe()` on the id adds under Zod 4 | Nothing functional; `.int()` already rejects unsafe integers. It states intent (comment at lines 7-10) |
| What every mutation response contains | The full `readWorkspace(db)` output, line 33 |
| Export file version constant | `workspaceExportVersion = 1`, `packages/dashboard/lib/workspace-store.ts:122` |
| Why the version check precedes `BEGIN` | Cheap rejections do not belong inside a write lock |
| What import does with source ids | Discards them; projects are remapped through the `projectIds` map (line 182) and tasks look theirs up at line 190 |
| What an unmappable task reference does | Throws `tasks[i] belongs to project N, which is not in this file` (line 192), rather than nulling it silently |
| Why the broken test row is `tasks[1]` | Two projects and one task are already inserted, so the rollback has real work to undo |
| Test counts to quote | 12 in `packages/dashboard/lib/workspace-store.test.ts`, 74 across 6 files in the dashboard package, `tsc --noEmit` exit 0 |
| Is import reachable over HTTP | No. No route exposes it; the `{ collection, id, data }` envelope has no room for a file |
| Does the UI export button write a version | No. `packages/dashboard/components/workspace.tsx:121-127` writes `{ exportedAt, ...workspace }` only |
| Pragmas set on open | `busy_timeout = 5000`, `journal_mode = WAL`, `foreign_keys = ON` (line 33) |
| What the tests do not establish | Multi-process behaviour, HTTP behaviour of import, browser behaviour, authentication, multi-user authorization |

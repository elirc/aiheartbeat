# Interview questions: Pulse workspace

Twenty-eight questions. Each is tagged junior or mid. Answer beside the source; every model answer cites a file path relative to the repository root.

## Screening

**S1 (junior). Describe the data model.**
Three collections, one table each: `workspace_projects`, `workspace_tasks`, `workspace_applications`, created in `packages/dashboard/lib/workspace-store.ts:34-49`. Each row is `id INTEGER PRIMARY KEY AUTOINCREMENT`, a `data TEXT` JSON document, and `created_at` / `updated_at`. Tasks add two relational columns, `project_id INTEGER REFERENCES workspace_projects(id) ON DELETE SET NULL` and `completed_at` (`packages/dashboard/lib/workspace-store.ts:41-42`). The document shapes live in `packages/dashboard/lib/workspace-model.ts`: `projectSchema` at line 11, `taskSchema` at line 18, `applicationSchema` at line 26. It is a document-in-a-relational-table hybrid: JSON for the fields nobody queries, real columns for the ones SQLite must enforce or sort by.

**S2 (junior). Walk the request path for checking off a task.**
The checkbox in `packages/dashboard/components/workspace.tsx:132` calls `mutate("tasks", { done: !task.done }, task.id)`. `mutate` at `packages/dashboard/components/workspace.tsx:89` picks the method (`DELETE` if removing, `POST` when `id` is undefined, otherwise `PATCH`) and fetches `/api/workspace` with the body `{ collection, id, data }` (line 93-95). The App Router handler is `packages/dashboard/app/api/workspace/route.ts`, where `POST`, `PATCH` and `DELETE` all point at the same `mutate` function (lines 39-41). It validates the envelope, calls `saveWorkspaceItem`, and returns the whole workspace with `NextResponse.json(readWorkspace(db))` (line 33). The client replaces its state with that response.

**S3 (junior). Which layer validates, and what exactly does it validate?**
Two layers, different jobs. The route validates the envelope: `z.enum(["projects","tasks","applications"])` for the collection and `z.number().int().positive().safe().optional()` for the id (`packages/dashboard/app/api/workspace/route.ts:11-12`). `data` is `z.unknown().optional()`, so the route deliberately does not inspect the record. The store validates the record: `schemas[collection].safeParse(...)` in `packages/dashboard/lib/workspace-store.ts:75`.

**S4 (junior). Why does the API return the whole workspace instead of the saved row?**
`packages/dashboard/app/api/workspace/route.ts:33` returns `readWorkspace(db)` after every mutation, and the client does `setWorkspace(result)` (`packages/dashboard/components/workspace.tsx:99`). Derived views stay correct with no cache reconciliation: `projectProgress` (`packages/dashboard/lib/workspace-model.ts:52`) recomputes from the task list, so a project delete turning its tasks into personal tasks needs no special-case client logic. The trade-off is payload size, fine for a single-user local workspace, wrong for multi-tenant SaaS.

**S5 (mid). What is the same-origin check and what does it not do?**
`packages/dashboard/app/api/workspace/route.ts:21-23` rejects with 403 unless the `Origin` header equals `request.nextUrl.origin` and the content type includes `application/json`. It is a CSRF measure for a browser client on localhost. It is not authentication and not authorization: anything that can send a request with the right `Origin` header, including curl, passes. That is why the store keeps its own guards rather than trusting the route.

**S6 (mid). Where is the read model assembled?**
`readWorkspace` at `packages/dashboard/lib/workspace-store.ts:60-64` selects each collection ordered by `created_at DESC, id DESC` and maps rows through `decode` (line 56). `decode` spreads the parsed JSON, then overwrites `id`, `createdAt`, `updatedAt`, and for tasks `projectId` and `completedAt` from the columns (line 57-58). Column wins over document, always.

**S7 (junior). What is `PULSE_WORKSPACE_DB` for?**
`workspaceDbPath` (`packages/dashboard/lib/workspace-store.ts:17-28`) honours that environment variable first, otherwise it walks up from `process.cwd()` looking for `packages/dashboard/package.json` and puts `workspace.db` beside it. The override is what lets a build or a test run point at a disposable file instead of the real workspace database.

## Deep dive

**D1 (mid). What bug did the worked change fix?**
`deleteWorkspaceItem` and `saveWorkspaceItem` build SQL by interpolating the collection into the table name: `DELETE FROM workspace_${collection} WHERE id = ?` (`packages/dashboard/lib/workspace-store.ts:107`). The `Collection` type is `keyof Workspace` (`packages/dashboard/lib/workspace-model.ts:43`), which constrains compiled callers and nothing else. A JavaScript caller, a cast, or a future adapter could pass any string. The fix is `assertCollection` (`packages/dashboard/lib/workspace-store.ts:7-9`), called first in both functions (lines 67 and 105), which throws `WorkspaceInputError("Unknown collection")` unless the name is an own property of the `schemas` literal at line 6.

**D2 (mid). Why `Object.prototype.hasOwnProperty.call` instead of `collection in schemas`?**
`schemas` is an ordinary object literal, so it inherits from `Object.prototype`. `"constructor" in schemas` is `true` and `schemas["__proto__"]` is truthy, so both the `in` form and a `if (!schemas[collection]) throw` form let those two strings through and then interpolate `workspace_constructor` into SQL. `.call` rather than `schemas.hasOwnProperty(...)` because the second form is itself a property lookup, and an object parsed from JSON can carry its own `hasOwnProperty`. That is why the regression at `packages/dashboard/lib/workspace-store.test.ts:39` feeds exactly `__proto__`, `constructor` and `tasks; DROP TABLE workspace_projects;--`.

**D3 (mid). Why does validation happen inside the transaction?**
`saveWorkspaceItem` starts `BEGIN IMMEDIATE` at `packages/dashboard/lib/workspace-store.ts:70`, then selects the existing row (line 72), merges `{ ...decode(existing), ...input }` and calls `safeParse` (line 75). Merge-then-validate is what gives PATCH semantics: sending only `{ notes }` keeps the stored title. If the read and validation happened before the transaction, a concurrent write could change the row between the preflight and the `UPDATE`, and the merge would be against a stale document. `assertCollection` and `assertId` run before `BEGIN` (lines 67-68) because an invalid identifier has nothing to roll back.

**D4 (mid). What breaks if you delete `db.exec("ROLLBACK")` from line 101?**
The failure moves. The test that provoked the error still sees its exception, but the connection is left inside an open transaction, so the *next* write anywhere on that connection fails with a transaction-already-active error. In the dashboard suite it surfaces as an unrelated later test failing. That is exactly why the import tests end with `expect(() => saveWorkspaceItem(db, "projects", { name: "Still writable" })).not.toThrow()` (`packages/dashboard/lib/workspace-store.test.ts:161`): a still-writable assertion is how you prove a rollback ran.

**D5 (mid). Why an explicit project-existence query when the foreign key already enforces it?**
Line 83 runs `SELECT id FROM workspace_projects WHERE id = ?` and throws `WorkspaceInputError("The selected project no longer exists.")`. The foreign key would also reject the write, but as a raw SQLite constraint error, which `packages/dashboard/app/api/workspace/route.ts:35` would classify as neither `WorkspaceNotFoundError` nor `WorkspaceInputError` and therefore map to 500 with the generic "Your changes could not be saved" text. The explicit query converts a 500 with unhelpful text into a 400 with a sentence a user can act on. Defence in depth stays: the foreign key is still declared.

**D6 (mid). Why `ON DELETE SET NULL` and not `CASCADE`?**
Product decision, stated at `packages/dashboard/lib/workspace-store.ts:41`. Deleting a project should not delete personal task history. The dialog says so to the user at `packages/dashboard/components/workspace.tsx:232` ("Its tasks will be kept as personal tasks"). The test is `packages/dashboard/lib/workspace-store.test.ts:30`, which deletes the project and asserts the task is still there with `projectId: null`, then edits it successfully.

**D7 (mid). A task's project link exists twice. How do they stay consistent?**
The JSON document holds `projectId` from `taskSchema` (`packages/dashboard/lib/workspace-model.ts:23`); the row holds `project_id`. A save writes both in one statement (line 93, with `extraUpdate` set at line 88). SQLite's `ON DELETE SET NULL` only touches the column, never the JSON, so after a project delete the document is stale. `decode` resolves that by taking the column last (`packages/dashboard/lib/workspace-store.ts:58`), which is why a test must assert on `readWorkspace(db).tasks` and not on the stored JSON.

**D8 (mid). What makes `importWorkspace` all-or-nothing, and how is that proved?**
One `BEGIN IMMEDIATE` at `packages/dashboard/lib/workspace-store.ts:170` wraps all three insert loops, with `ROLLBACK` in the catch at line 220. The proof is `packages/dashboard/lib/workspace-store.test.ts:147`, "writes nothing at all when one row deep in the file is invalid": it blanks `broken.tasks[1].title`, so two projects and one task are already inserted before the throw, then asserts `readWorkspace(db)` equals the whole pre-import snapshot. A bad row at `projects[0]` would pass even with no transaction at all.

**D9 (mid). What does `.safe()` add at `packages/dashboard/app/api/workspace/route.ts:11`?**
Nothing functional, and the code says so in the comment at `packages/dashboard/app/api/workspace/route.ts:7-10`: under Zod 4, `.int()` already rejects anything outside the safe-integer range. It is kept to state the intent at the boundary. The load-bearing check for any caller that does not come through the route is `assertId` in the store. Presenting `.safe()` as the SQL-injection fix would be wrong.

**D10 (mid). Is the export feature complete?**
The UI export is a browser-only download: `exportWorkspace` in `packages/dashboard/components/workspace.tsx:121-127` serialises `{ exportedAt, ...workspace }` into a Blob with no `version` field. The store's `exportWorkspace` (`packages/dashboard/lib/workspace-store.ts:132`) does add `version`, and `importWorkspace` is implemented and tested, but no route exposes it: the envelope at `packages/dashboard/app/api/workspace/route.ts:12` has no room for a file. Import is a library function with five tests, not a feature. Saying otherwise is the trap.

## Behavioural (STAR)

**B1 (junior). Tell me about a time you found a security weakness in code you did not write.**
*Situation:* the Pulse workspace store built table names by interpolation, `workspace_${collection}`. *Task:* decide whether the TypeScript `Collection` union was sufficient. *Action:* I traced who could supply that string at runtime: the route enum covers HTTP, but a direct store caller, a test cast, or a future adapter is not type-checked at runtime. I added `assertCollection` using own-property checking and wrote the regression at `packages/dashboard/lib/workspace-store.test.ts:39`. *Result:* twelve cases pass in `packages/dashboard/lib/workspace-store.test.ts`, seventy-four across the dashboard package, and `tsc --noEmit` exits 0. I did not claim an exploit, because none was executed; the claim is that the identifier cannot reach the template.

**B2 (mid). Describe a test you wrote that was harder to design than the fix.**
*Situation:* proving "the guard wrote nothing" is harder than proving "the guard threw". *Task:* an assertion that catches a partial write. *Action:* seed all three collections, snapshot with `const before = readWorkspace(db)`, run the hostile calls, then `expect(readWorkspace(db)).toEqual(before)` over the entire read model rather than a row count. *Result:* the same pattern carried into the import tests and covers the bug where a rollback advances `AUTOINCREMENT` into a range a narrower assertion never inspects.

**B3 (mid). Tell me about a time you deliberately broke working code.**
*Situation:* I had never watched `assertCollection` fail. *Task:* confirm the guard shape matters. *Action:* I replaced the own-property check with `collection in schemas`, ran `npx vitest run lib/workspace-store.test.ts`, and recorded which of the three hostile strings still failed. Then I tried `if (!schemas[collection]) throw` and recorded a different set. Separately I removed the `ROLLBACK` from line 101. *Result:* the rollback experiment failed in a *later* test with a transaction-already-active message, not the test that caused it. That is now how I explain leaked transaction state to other people.

**B4 (junior). A reviewer disagrees with your error message. How do you argue for it?**
I show the status mapping at `packages/dashboard/app/api/workspace/route.ts:35-36`: 404 for `WorkspaceNotFoundError`, 400 for `WorkspaceInputError` or `SyntaxError`, 500 otherwise, and 500 is deliberately the only case that hides the real message. So the argument is not about wording, it is about which class you throw. Throwing `WorkspaceInputError("The selected project no longer exists.")` at line 84 rather than letting the foreign key fail is what moves that case from a silent 500 into a 400 the user reads.

**B5 (mid). When did you decide not to build something?**
Import is reachable only from code. Wiring it to HTTP means choosing a route shape, a status code for a version mismatch, and a size limit, and doing it badly is worse than not doing it. I documented the decision and the open questions instead of shipping a half-considered endpoint, and recorded in the verification notes that "a route test does not exist because no route exposes it yet".

## Follow-ups an interviewer asks next

**F1 (mid). You said the route enum makes the store guard redundant. Convince me it is not.**
The store is a module, not an endpoint. `saveWorkspaceItem` is imported directly by the test file, and nothing stops the next feature calling it from a server action. The route's own comment at `packages/dashboard/app/api/workspace/route.ts:9-10` makes the same point about `assertId`: the store enforces it "for any caller that does not come through this route".

**F2 (mid). `BEGIN IMMEDIATE` on one SQLite connection: what does that actually buy you?**
Serialisation of read/merge/write on that connection, plus `PRAGMA busy_timeout = 5000` (`packages/dashboard/lib/workspace-store.ts:33`) so a second connection waits rather than failing instantly. It gives nothing cross-process beyond what SQLite's WAL mode provides, and the suite never exercises two processes, so I would not claim concurrent-process behaviour from these tests.

**F3 (mid). Your client does optimistic nothing. Why the `requestVersion` ref then?**
`packages/dashboard/components/workspace.tsx:55` holds a monotonic counter; `load` captures it at line 58 and applies a response only if it is still current and no mutation is in flight (line 63). `mutate` bumps the same counter at line 91. That is out-of-order response protection: the focus listener at line 71 can start a refetch that would otherwise land on top of a newer mutation result.

**F4 (mid). Where would this design break first at scale?**
Returning `readWorkspace` on every mutation (`packages/dashboard/app/api/workspace/route.ts:33`): at ten thousand tasks each checkbox click serialises the whole workspace and `JSON.parse`s three collections. Second is `getWorkspaceDb` (`packages/dashboard/lib/workspace-store.ts:53`), one cached connection, no pool.

**F5 (junior). What would you write next on this codebase?**
A `replace` mode for `importWorkspace` emptying the three tables inside the same transaction, with the test that a failing row leaves the *original* workspace rather than an empty one. `DELETE FROM` followed by a throw is the shape that destroys data when a rollback is missing, so the test is the point, not the feature.

**F6 (mid). What did your change not do?**
No authentication, no per-account isolation, no rate limiting, no proof any exploit was possible over HTTP, no browser coverage. All tests are in-process against `:memory:` or a temporary file. The honest summary: defence in depth for direct store callers.

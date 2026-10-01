# System design follow-ups

Seven "now scale it" questions. Each answer starts from what the Pulse workspace does today, cited, then names the trade-off.

## Today's shape

```
  browser
  WorkspaceView (packages/dashboard/components/workspace.tsx)
    load()  GET  /api/workspace          cache: no-store
    mutate() POST|PATCH|DELETE /api/workspace   { collection, id, data }
        |
        v
  route.ts  (app/api/workspace/route.ts)
    [21] origin === nextUrl.origin ?  no -> 403
    [12] envelope: enum collection, int positive id
    [35] NotFound -> 404 | Input|Syntax -> 400 | else -> 500
        |
        v
  workspace-store.ts   (one cached DatabaseSync, line 53)
    [7]  assertCollection   own-property allowlist
    [10] assertId           positive safe integer
    [70] BEGIN IMMEDIATE
         SELECT -> decode -> merge -> safeParse -> FK check -> UPDATE/INSERT -> reread
    [99] COMMIT        [101] catch -> ROLLBACK -> rethrow
        |
        v
  workspace.db  (SQLite, WAL, foreign_keys = ON, busy_timeout 5000)
    workspace_projects   workspace_tasks   workspace_applications
                          |  project_id REFERENCES projects ON DELETE SET NULL
                          |  index workspace_task_project
        |
        v
  route returns readWorkspace(db): all three collections, every row
```

## 1. Make it multi-tenant. What changes?

Today nothing is scoped to a user. `readWorkspace` (`packages/dashboard/lib/workspace-store.ts:60-64`) selects every row of every table, and `getWorkspaceDb` (line 53) caches one connection to one file resolved by `workspaceDbPath` (line 17). The database file *is* the tenant boundary.

Two options. Database-per-tenant keeps every query untouched: `workspaceDbPath` becomes `workspaceDbPath(userId)` and the cache at line 52 becomes a keyed map with eviction. Smaller diff, and cross-tenant reads become structurally impossible, but it cannot answer "how many projects across all users" without fan-out, and connection count grows with active users.

Shared-schema with an `owner_id` column on each table is the conventional answer, and the risk moves into every statement: the six places that build `workspace_${collection}` (lines 62, 72, 93, 95, 98, 107) each need a second predicate, and one missed `WHERE owner_id = ?` is a cross-tenant leak. I would not hand-audit that; I would move the tables behind a query builder or Postgres row-level security so the predicate is not optional. Trade-off: RLS costs a policy per table and makes some query plans worse, in exchange for making the leak impossible rather than unlikely.

## 2. Two writers hit the same task at once. What actually happens?

`saveWorkspaceItem` holds `BEGIN IMMEDIATE` (line 70) across the select at line 72, the merge and validate at line 75, and the update at line 93. Within one connection that is genuinely serialised: two edits to different fields of one task cannot lose each other, which is the whole reason the comment at line 69 exists. Across processes, `PRAGMA busy_timeout = 5000` (line 33) makes the second writer wait up to five seconds for the write lock rather than failing instantly.

What it is not: last-write-wins is still the outcome across two *sequential* transactions. If two browser tabs both load a task and both save `title`, the second commit wins silently. The honest statement is that this is a single-user local app and the tests never exercise two processes, so I would not claim concurrent-process behaviour from the suite. The fix if it mattered is an optimistic-concurrency token: send the row's `updated_at` back with the patch, add `AND updated_at = ?` to the `UPDATE` at line 93, and map zero `changes` to a 409 the way `deleteWorkspaceItem` already maps zero `changes` to a 404 at line 108. Cost: every client must round-trip the version, and the UI needs a conflict story.

## 3. One million tasks. Where does it break first?

The read path, before the database. Every mutation returns the entire workspace: `NextResponse.json(readWorkspace(db))` at `packages/dashboard/app/api/workspace/route.ts:33`. `readWorkspace` runs `SELECT *` with no `LIMIT` on all three tables (line 62) and `JSON.parse`s every `data` column in `decode` (line 57). Ticking one checkbox would serialise a million rows.

Then the client: filtering is in-memory over the full array (`packages/dashboard/components/workspace.tsx:116-118`), and `projectProgress` (`packages/dashboard/lib/workspace-model.ts:52-56`) does a full scan of the task list per project rendered.

Pagination has to be keyset, not `OFFSET`, and the current sort makes that easy: the order is already `created_at DESC, id DESC` (line 62), a unique compound key, so the cursor is the last row's `(created_at, id)` and the predicate is `WHERE (created_at, id) < (?, ?)`. Counts like `projectProgress` move to an aggregate query grouped by `project_id`, which the existing `workspace_task_project` index (line 48) already supports. The cost is that mutations can no longer return the whole world, so the client gains cache-invalidation logic it does not have today.

## 4. Add authentication. Where does it go, and what stays?

There is none today. The only access control is the origin equality check at `packages/dashboard/app/api/workspace/route.ts:21`, which is CSRF protection for a browser on localhost and nothing more: curl with the right `Origin` header passes.

Authentication belongs in middleware or at the top of `mutate`, resolving a session to a user id before the envelope is parsed, and returning 401 distinct from the existing 403. Authorization is separate and belongs in the store, because the store is an importable module, not an endpoint. That is the same argument the code already makes for `assertId` in its comment at `packages/dashboard/app/api/workspace/route.ts:9-10`: the store enforces it "for any caller that does not come through this route". Concretely, `saveWorkspaceItem(db, collection, input, id)` gains an owner argument and the `WHERE id = ?` clauses become `WHERE id = ? AND owner_id = ?`, so a wrong owner produces the existing `WorkspaceNotFoundError` 404 rather than a 403 that confirms the row exists.

## 5. Background jobs: where would they attach?

The workspace has none. It is fully synchronous: `node:sqlite` is a synchronous driver, so `saveWorkspaceItem` never awaits anything. The repository does have an automation side with its own database and its own loop, but `packages/core` and `packages/shared` share nothing with this feature, and following a call into them produces a trace that has nothing to do with CRUD.

The first genuine job need here is follow-up reminders. `needsFollowUp` (`packages/dashboard/lib/workspace-model.ts:57-60`) is computed in the browser against `today`, which the component refreshes on a 60-second interval (`packages/dashboard/components/workspace.tsx:73`). Nothing notifies a user who has the tab closed. A scheduled job that queries applications with `followUpDate <= today` and a stage outside `rejected`/`withdrawn` would need those fields as real columns, because today they live inside the JSON `data` document and are not queryable. That is the cost of the document-in-a-column model: every field a job needs to filter on has to be promoted to a column, the way `project_id` and `completed_at` already were (line 41-42).

## 6. Observability: what would you add first?

Nothing is instrumented. The only signal today is the status code, and the 500 branch at `packages/dashboard/app/api/workspace/route.ts:36` deliberately replaces the real message with "Your changes could not be saved. Please try again.", which is right for the user and means the cause is lost entirely if nothing logs it server-side.

First addition is a structured log in that catch: error class, collection, whether an id was present, and the duration, with the message logged but never returned. That single line distinguishes the three failure families the code already separates by class, `WorkspaceNotFoundError`, `WorkspaceInputError`, and everything else. Second is a timer around the `BEGIN IMMEDIATE` to `COMMIT` span (lines 70 to 99), because lock-wait time against `busy_timeout = 5000` is the metric that tells you when SQLite has stopped being the right answer. Third is a counter on rejected identifiers from `assertCollection` (line 7): in normal operation it should be zero forever, so any non-zero value is either an exploit attempt or a caller bug, and both are worth a page.

## 7. Port it to Postgres. What survives and what does not?

The schema survives nearly unchanged: `AUTOINCREMENT` becomes `GENERATED BY DEFAULT AS IDENTITY`, `data TEXT` becomes `jsonb`, and the foreign key with `ON DELETE SET NULL` (line 41) is the same clause.

The interesting loss is the identifier problem that this project is about. `workspace_${collection}` interpolation is not a SQLite quirk; no driver binds a table name as a parameter, so `assertCollection` (line 7) is exactly as necessary against Postgres. What does change is `BEGIN IMMEDIATE`, which has no Postgres equivalent: you pick an isolation level instead. Read-committed plus `SELECT ... FOR UPDATE` on the row at line 72 reproduces today's serialised read-merge-write; `SERIALIZABLE` reproduces it more strongly but makes the caller responsible for retrying serialisation failures, which nothing in this code does today. And `node:sqlite` is synchronous while every Postgres client is not, so the whole store becomes `async` and the cached connection at line 53 becomes a pool.

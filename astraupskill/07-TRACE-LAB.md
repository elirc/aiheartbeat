# Trace lab: browser to SQLite

This lab follows the real personal-workspace path. `WorkspaceView.mutate` in `packages/dashboard/components/workspace.tsx` sends `PATCH /api/workspace` with `Content-Type: application/json` and the body `{ collection: "tasks", id: 7, data: { notes: "ship" } }`. The field is `data`, not `input`. The route in `packages/dashboard/app/api/workspace/route.ts` first checks that the `Origin` matches `request.nextUrl.origin` and that the content type is JSON. It then validates the envelope with Zod, including the collection enum and positive safe integer id, and calls `saveWorkspaceItem`.

Inside `saveWorkspaceItem`, `assertCollection` proves that `tasks` is one of the own, known collection names before a table name is interpolated. The id is still a bound SQLite value. `BEGIN IMMEDIATE` starts the write transaction. The existing task row is selected and decoded, then the partial `data` object is merged with its existing fields. Zod validates the complete task. Because this is a task, the store checks that `projectId` is either null or an existing project. It prepares `UPDATE workspace_tasks SET data = ?, updated_at = ?, project_id = ?, completed_at = ? WHERE id = ?`; the JSON payload and relational columns are changed together. A reread decodes the saved row, `COMMIT` completes the transaction, and the route returns the full workspace with `NextResponse.json`.

For a hostile HTTP delete body `{ collection: "tasks;DROP", id: 7 }`, the route enum rejects the value with HTTP 400 before the store is called. A direct caller that bypasses TypeScript and casts the string still meets `assertCollection` before `BEGIN` or SQL preparation. For `Number.MAX_SAFE_INTEGER + 1`, the route's `z.number().int().positive().safe()` rejects the request; the store also rejects non-positive, fractional, non-finite, or unsafe ids. These are boundary checks, and the regression records that every collection remains readable and that a valid following write succeeds.

For `{ collection: "tasks", id: 7, data: { projectId: 999 } }`, the identifier is valid but the relationship check throws `WorkspaceInputError` inside the transaction. The catch block executes `ROLLBACK`, so the old task remains unchanged. When the project is deleted, SQLite enforces the declared foreign key and `ON DELETE SET NULL`; the task row survives with `project_id` null, and `decode` returns `projectId: null`. The UI then replaces its state with the full response and recomputes project progress from decoded tasks. The export button is a browser-only operation that serializes `{ exportedAt, ...workspace }`; it does not call the automation server actions.

Write down four observations for each trace: boundary input, validation decision, SQL side effect, and response/error. Distinguish HTTP 400 envelope rejection, a store input error with rollback, a foreign-key nulling action, and a successful response. A screenshot cannot show those relationships; the trace can.

## The store function the PATCH lands in

This is where the trace crosses into SQLite, from `packages/dashboard/lib/workspace-store.ts:66-76`. `assertCollection` and `assertId` run before `BEGIN IMMEDIATE`, and the merge of existing fields with the partial `data` object happens inside the transaction.

```ts
export function saveWorkspaceItem(db: DatabaseSync, collection: Collection, input: unknown, id?: number) {
  assertCollection(collection);
  if (id !== undefined) assertId(id);
  // Hold the lock across read/merge/write so independent field edits do not overwrite one another.
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = id === undefined ? undefined : db.prepare(`SELECT * FROM workspace_${collection} WHERE id = ?`).get(id) as Row | undefined;
    if (id !== undefined && !existing) throw new WorkspaceNotFoundError("This item no longer exists. Refresh and try again.");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new WorkspaceInputError("Invalid item");
    const parsed = schemas[collection].safeParse({ ...(existing ? decode(existing, collection) : {}), ...input });
    if (!parsed.success) throw new WorkspaceInputError(parsed.error.issues[0]?.message ?? "Invalid item");
```


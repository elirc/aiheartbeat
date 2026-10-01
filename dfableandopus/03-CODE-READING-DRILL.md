# Code reading drill

Six timed drills in the shape of a screen-share round. Read the excerpt, answer out loud, then open the `<details>`.

## Drill 1: explain this function

From `packages/dashboard/lib/workspace-store.ts:66-90`.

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
    const data = parsed.data;
    const now = new Date().toISOString();
    const values: (string | number | null)[] = [JSON.stringify(data), now];
    let extraColumns = "", extraUpdate = "", extraPlaceholders = "";
    if (collection === "tasks") {
      const task = taskSchema.parse(data);
      if (task.projectId !== null && !db.prepare("SELECT id FROM workspace_projects WHERE id = ?").get(task.projectId)) {
        throw new WorkspaceInputError("The selected project no longer exists.");
      }
```

<details><summary>Model answer</summary>

One function serves both create and update; `id === undefined` is the discriminator. The two guards run before `BEGIN IMMEDIATE` because an unknown collection or a fractional id has no state to roll back, and `assertCollection` in particular must run before `workspace_${collection}` is ever assembled.

Inside the transaction the order is read, merge, validate. The spread `{ ...decode(existing), ...input }` is what makes this a PATCH: sending `{ notes: "x" }` for an existing task keeps the stored `title`, because the decoded row supplies it and the incoming object only overrides what it names. Validation therefore runs on the merged result, not on the fragment, which is why `taskSchema`'s required `title` does not reject a notes-only edit.

`Array.isArray(input)` is there because `typeof [] === "object"`; without it, an array would spread into numeric keys and Zod would report a confusing missing-field error.

The relationship check is an explicit `SELECT` rather than relying on the declared foreign key. The foreign key would also reject the write, but as a raw constraint error, which the route's status mapping treats as 500. The explicit throw makes it a `WorkspaceInputError` with a sentence the user can act on.
</details>

## Drill 2: spot the bug

This is a modified copy. The real code is at `packages/dashboard/lib/workspace-store.ts:7-12` and `104-109`.

```ts
function assertCollection(collection: Collection): void {
  if (!(collection in schemas)) throw new WorkspaceInputError("Unknown collection");
}
function assertId(id: number): void {
  if (!Number.isInteger(id) || id <= 0) throw new WorkspaceInputError("Invalid item ID");
}

export function deleteWorkspaceItem(db: DatabaseSync, collection: Collection, id: number) {
  assertCollection(collection);
  assertId(id);
  const result = db.prepare(`DELETE FROM workspace_${collection} WHERE id = ?`).run(id);
  if (!result.changes) throw new WorkspaceNotFoundError("This item no longer exists.");
}
```

<details><summary>Answer: two mutations</summary>

**Mutation 1.** `collection in schemas` replaces `Object.prototype.hasOwnProperty.call(schemas, collection)`. `schemas` (`packages/dashboard/lib/workspace-store.ts:6`) is a plain object literal, so it inherits from `Object.prototype`. `"constructor" in schemas` and `"__proto__" in schemas` are both `true`, so those two strings sail through and `DELETE FROM workspace_constructor` is prepared. In the regression at `packages/dashboard/lib/workspace-store.test.ts:39`, `tasks; DROP TABLE workspace_projects;--` still throws, so only two of the three loop iterations fail. Watching which two fail is the point of the red-first exercise.

**Mutation 2.** `Number.isInteger` replaces `Number.isSafeInteger`. `Number.MAX_SAFE_INTEGER + 1` is an integer as far as `Number.isInteger` is concerned, so the sixth id in the loop at `packages/dashboard/lib/workspace-store.test.ts:52` no longer throws. Above `2 ** 53` the float cannot distinguish adjacent integers, so the value addresses a row the caller did not name.
</details>

## Drill 3: predict the status code

Four requests against the running dashboard. Give the HTTP status and the response body's `error`, then justify each from `packages/dashboard/app/api/workspace/route.ts`.

1. `PATCH /api/workspace` with `Content-Type: application/json`, no `Origin` header, body `{"collection":"tasks","id":1,"data":{"done":true}}`.
2. `PATCH /api/workspace` from the page, body `{"collection":"tasks;DROP","id":1,"data":{}}`.
3. `PATCH /api/workspace` from the page, body `{"collection":"tasks","id":1,"data":{"projectId":999}}` where no project 999 exists.
4. `DELETE /api/workspace` from the page, body `{"collection":"tasks","id":4242}` where no task 4242 exists.

<details><summary>Answers</summary>

1. **403**, `"Only requests from this workspace are allowed."` The check at line 21 compares `request.headers.get("origin")` with `request.nextUrl.origin`; a missing header is `null`, which is not equal, so it fails before the `try` block. Note this happens before any JSON parsing.
2. **400**, `"Invalid request"`. The envelope's `z.enum` at line 12 rejects the collection, `safeParse` fails, and line 26 throws `WorkspaceInputError("Invalid request")`. The store is never called, so `assertCollection` never sees the string on this path.
3. **400**, `"The selected project no longer exists."` The envelope is valid, so the store runs. Inside `BEGIN IMMEDIATE`, the check at `packages/dashboard/lib/workspace-store.ts:83` finds no such project and throws `WorkspaceInputError`. The catch at line 101 issues `ROLLBACK`, so the task is unchanged, and the route maps `WorkspaceInputError` to 400 at line 35, passing the real message through because the status is not 500.
4. **404**, `"This item no longer exists."` `deleteWorkspaceItem` runs the `DELETE`, `result.changes` is 0, and line 108 throws `WorkspaceNotFoundError`, which line 35 maps to 404. Note the delete has no transaction: there is a single statement and nothing to roll back.
</details>

## Drill 4: predict the state

In a `:memory:` database, run these calls in order and state the final read model.

```ts
const project = saveWorkspaceItem(db, "projects", { name: "Portfolio", status: "active" });
const task = saveWorkspaceItem(db, "tasks", { title: "Build homepage", projectId: project.id });
saveWorkspaceItem(db, "tasks", { done: true }, task.id);
saveWorkspaceItem(db, "tasks", { notes: "Deployed" }, task.id);
deleteWorkspaceItem(db, "projects", project.id);
```

<details><summary>Answer</summary>

Zero projects, one task. The task has `title: "Build homepage"` (never re-sent, preserved by the merge at `packages/dashboard/lib/workspace-store.ts:75`), `notes: "Deployed"`, `done: true`, `projectId: null`, and `completedAt` still holding the timestamp from the third call.

The `completedAt` stability comes from `task.done ? existing?.completed_at ?? now : null` at line 86: the fourth call sees `done` already true and an existing stamp, so it reuses it. The null `projectId` comes from `ON DELETE SET NULL` at line 41, and it is visible through `readWorkspace` only because `decode` at line 58 takes `row.project_id` after spreading the JSON. If you inspected the raw `data` column instead, it would still say `"projectId": 1`. Also note `priority` is `"medium"` and `dueDate` is `""`: those are schema defaults from `packages/dashboard/lib/workspace-model.ts:21-22`, applied by `safeParse`, not by SQL.
</details>

## Drill 5: review this diff

A colleague proposes this change to `packages/dashboard/lib/workspace-store.ts`. Find the defects.

```diff
 export function deleteWorkspaceItem(db: DatabaseSync, collection: Collection, id: number) {
-  assertCollection(collection);
   assertId(id);
+  if (collection === "projects") {
+    db.exec("BEGIN IMMEDIATE");
+    db.prepare("DELETE FROM workspace_tasks WHERE project_id = ?").run(id);
+  }
+  assertCollection(collection);
   const result = db.prepare(`DELETE FROM workspace_${collection} WHERE id = ?`).run(id);
   if (!result.changes) throw new WorkspaceNotFoundError("This item no longer exists.");
+  if (collection === "projects") db.exec("COMMIT");
 }
```

<details><summary>Three defects</summary>

**1. The guard moved after a statement that uses the input.** `assertCollection` now runs after the `collection === "projects"` branch. That specific comparison is harmless, but the review point stands: the guard's entire value is that it precedes every use of the identifier, and moving it invites the next edit to slip a template above it. Keep it first, as at line 105.

**2. No rollback, and an escape from the transaction.** If `result.changes` is 0 the function throws `WorkspaceNotFoundError` while `BEGIN IMMEDIATE` is open and the task deletion has already run. There is no catch and no `ROLLBACK`, so the connection is left mid-transaction. The next write on this connection fails with an unrelated message, in unrelated code. Compare `saveWorkspaceItem`'s `catch (error) { db.exec("ROLLBACK"); throw error; }` at line 101. The test that catches this is the "still writable" style assertion at `packages/dashboard/lib/workspace-store.test.ts:161`.

**3. It reverses a deliberate product decision without a test change.** The schema declares `ON DELETE SET NULL` at line 41 specifically so that deleting a project keeps its tasks as personal tasks, which is what the confirmation dialog promises at `packages/dashboard/components/workspace.tsx:232`. This diff makes deletion cascading. The existing test "keeps tasks when their project is deleted and allows subsequent edits" at `packages/dashboard/lib/workspace-store.test.ts:30` would fail, and the diff does not touch it, so the author has not run the suite.
</details>

## Drill 6: explain this test

From `packages/dashboard/lib/workspace-store.test.ts:147-155`. Why is the payload tampered with at that particular index?

```ts
it("writes nothing at all when one row deep in the file is invalid", () => {
  seed(db);
  const file = exportWorkspace(db);
  const before = readWorkspace(db);
  const broken = JSON.parse(JSON.stringify(file));
  broken.tasks[1].title = "   ";

  expect(() => importWorkspace(db, broken)).toThrow(WorkspaceInputError);
  // The two projects that precede the bad task in the file must be gone too.
  expect(readWorkspace(db)).toEqual(before);
```

<details><summary>Model answer</summary>

`importWorkspace` inserts projects first, then tasks, then applications (`packages/dashboard/lib/workspace-store.ts:174`, `186`, `205`). `seed` creates two projects and three tasks, so by the time `tasks[1]` is validated, two project rows and one task row already exist inside the open transaction. The throw at line 197 therefore has real work to undo, and only the `ROLLBACK` at line 220 makes `readWorkspace(db)` equal `before`. Had the bad row been `projects[0]`, the assertion would pass even if `BEGIN IMMEDIATE` were deleted entirely, because nothing would have been written yet.

`"   "` is chosen because `title` is `z.string().trim().min(1, "A title is required")` (`packages/dashboard/lib/workspace-model.ts:6`), so trimming turns it into an empty string and the minimum length fails. The `JSON.parse(JSON.stringify(file))` round-trip is not superstition: it is what a real file import does, and it flattens any non-JSON value an in-process object might carry.

The comparison is over the whole read model rather than a count. A count-based assertion would miss an insert-then-rollback that advanced the `AUTOINCREMENT` sequence, and would miss a changed timestamp.
</details>

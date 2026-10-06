# Solutions and review

These answers map directly to Exercises 1–5 in `05-PRACTICE.md`. Run the code in the existing `describe("personal workspace", ...)` block, where `db` is created with `openWorkspaceDb(":memory:")` in `beforeEach`; do not point it at the repository's workspace database.

## 1. CRUD state table

```ts
it("preserves task history when a project is deleted", () => {
const project = saveWorkspaceItem(db, "projects", { name: "Portfolio", status: "active" });
expect(Number.isSafeInteger(project.id) && project.id > 0).toBe(true);
const t1 = saveWorkspaceItem(db, "tasks", { title: "Build", projectId: project.id });
const t2 = saveWorkspaceItem(db, "tasks", { title: "Ship", projectId: project.id });
expect(readWorkspace(db).tasks).toEqual(expect.arrayContaining([
  expect.objectContaining({ id: t1.id, projectId: project.id, done: false, completedAt: null }),
  expect.objectContaining({ id: t2.id, projectId: project.id, done: false, completedAt: null }),
]));
saveWorkspaceItem(db, "tasks", { done: true }, t1.id);
const completedAt = readWorkspace(db).tasks.find(row => row.id === t1.id)?.completedAt;
expect(completedAt).toEqual(expect.any(String));
saveWorkspaceItem(db, "tasks", { notes: "Ready" }, t1.id);
expect(readWorkspace(db).tasks.find(row => row.id === t1.id)).toMatchObject({ done: true, completedAt, notes: "Ready", projectId: project.id });
deleteWorkspaceItem(db, "projects", project.id);
expect(readWorkspace(db).tasks).toEqual(expect.arrayContaining([
  expect.objectContaining({ id: t1.id, projectId: null, done: true, completedAt }),
  expect.objectContaining({ id: t2.id, projectId: null, done: false, completedAt: null }),
]));
});
```

The `it` callback runs after `beforeEach` has created the in-memory database. Executing these statements directly inside `describe` would access `db` before that setup. The ids are database-generated, so the test checks a positive safe integer and uses the returned id. Project deletion removes only the project. SQLite changes the task's relational `project_id` to null; `decode` uses that column to override the old `projectId` in stored JSON. Both task rows and completion metadata remain available through `readWorkspace`.

The expected sequence is concrete: after project creation there is one project and no tasks; after two task creates there is one project and two incomplete tasks; after completion only the first task has a timestamp; editing its notes retains that timestamp; deleting the project leaves zero projects and two tasks with null project ids. The assertions use generated ids and the observed timestamp, so they do not depend on a particular clock or database sequence value.

## 2. Boundary regression

Insert this test after the existing project-delete test in `packages/dashboard/lib/workspace-store.test.ts`:

```ts
it("rejects hostile collections without changing seeded data", () => {
  const project = saveWorkspaceItem(db, "projects", { name: "Seed" });
  const task = saveWorkspaceItem(db, "tasks", { title: "Keep", projectId: project.id });
  saveWorkspaceItem(db, "applications", { company: "Acme", role: "Role" });
  const before = readWorkspace(db);
  for (const collection of ["__proto__", "constructor", "tasks; DROP TABLE workspace_projects;--"]) {
    expect(() => deleteWorkspaceItem(db, collection as never, project.id)).toThrow(WorkspaceInputError);
    expect(() => saveWorkspaceItem(db, collection as never, { title: "blocked" })).toThrow(WorkspaceInputError);
  }
  expect(readWorkspace(db)).toEqual(before);
  expect(() => saveWorkspaceItem(db, "projects", { description: "valid follow-up" }, project.id)).not.toThrow();
  expect(readWorkspace(db).tasks[0]).toMatchObject({ id: task.id, projectId: project.id });
});
```

The collection is an identifier and must be allowlisted before interpolation. The id is a value and remains safely bound by `WHERE id = ?`; it needs a positive safe-integer check, not a table-name allowlist. The three strings deliberately cover prototype-property traps and a statement-like fragment. No claim is made that a live exploit was run.

## 3. Transaction rollback

```ts
it("rolls back a missing project relationship", () => {
  const project = saveWorkspaceItem(db, "projects", { name: "Real" });
  const task = saveWorkspaceItem(db, "tasks", { title: "Task", projectId: project.id });
  const before = readWorkspace(db).tasks.find(row => row.id === task.id);
  expect(() => saveWorkspaceItem(db, "tasks", { projectId: 999 }, task.id)).toThrow(WorkspaceInputError);
  expect(readWorkspace(db).tasks.find(row => row.id === task.id)).toEqual(before);
});
```

The existence query runs after `BEGIN IMMEDIATE` and before the update. The catch block rolls the transaction back, so JSON data, `project_id`, `updated_at`, and completion metadata stay together.

## 4. Import/export contract

The browser already implements export in `WorkspaceView.exportWorkspace` as `{ exportedAt, ...workspace }`. A restore API should accept a versioned object such as:

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-09-12T12:00:00.000Z",
  "projects": [
    { "id": 7, "name": "Portfolio", "status": "active", "description": "CRUD practice", "targetDate": "", "url": "" }
  ],
  "tasks": [
    { "id": 11, "title": "Write service tests", "projectId": 7, "done": false, "dueDate": "", "notes": "Include a rejection case" },
    { "id": 12, "title": "Review the response", "projectId": null, "done": false, "dueDate": "", "notes": "Independent task" }
  ],
  "applications": []
}
```

This is a proposed versioned import contract, not a claim that the current exporter adds `schemaVersion` or that an importer already exists. The example includes both a linked task and an independent task. Importing it into an empty database may preserve 7, 11 and 12 if that is the chosen contract; importing into a populated workspace needs an explicit collision policy. Do not silently overwrite an unrelated existing project numbered 7. The following type summarizes the proposed required fields; the existing exporter may include additional decoded metadata.

```ts
type ExportFile = {
  schemaVersion: 1;
  exportedAt: string;
  projects: Array<{ id: number; name: string; status: string; description: string; targetDate: string; url: string }>;
  tasks: Array<{ id: number; title: string; projectId: number | null; done: boolean; dueDate: string; notes: string }>;
  applications: Array<{ id: number; company: string; role: string; stage: string; url: string; appliedDate: string; followUpDate: string; notes: string }>;
};
```

Import must validate the top-level version, parse each record with the same Zod schemas, reject duplicate ids, reject unknown references, and verify each task's `projectId` points to an imported project or is null. It should write through a single `BEGIN IMMEDIATE` transaction, insert projects before tasks, and roll back every row if any record fails. Do not accept table names from the file or execute SQL text contained in it. Preserve exported ids only if the product promises stable links; otherwise remap ids and rewrite task references in memory before the transaction.

## 5. Snapshot review

Compare `snapshots/workspace-store.ts.txt` to the staged `packages/dashboard/lib/workspace-store.ts` line by line. The new `assertCollection` is the identifier invariant; `?` placeholders in SELECT, INSERT, UPDATE, and DELETE are the value invariant; the `projectId` existence query plus the SQLite foreign key are the relationship invariant; `BEGIN IMMEDIATE` through `COMMIT`/`ROLLBACK` is the atomicity invariant. A useful review comment is: “Guard `collection` before the template because SQLite cannot bind identifiers.” Another is: “Keep project existence validation inside the write transaction so JSON and `project_id` cannot drift.” A third is: “Assert `ON DELETE SET NULL` because deleting a project must preserve personal task history.”

The source change is intentionally narrow. Zod record validation, parameter binding, foreign keys, transactions, and same-origin checks each protect a different boundary. The route's `.safe()` makes the id policy explicit, while Zod 4 integer validation already rejects unsafe integers; it should not be presented as a new injection fix. The local store still has no account authentication, multi-user authorization, or distributed conflict resolution.

## Exercise 4, a reference implementation

`exportWorkspace` and `importWorkspace` are **not** in this repo's store — the only export that exists is the client-side download in `components/workspace.tsx` (`exportWorkspace()`, which serializes the already-fetched workspace as `{ exportedAt, ...workspace }`). Attempt Practice 4 and 4b on a branch first. What follows is the reference design to compare your attempt against; the five decisions below are where implementations genuinely differ, and each one names its cost.

### The file format is versioned

```ts
export const workspaceExportVersion = 1;

export function exportWorkspace(db: DatabaseSync, now = new Date().toISOString()): WorkspaceExport {
  return { version: workspaceExportVersion, exportedAt: now, ...readWorkspace(db) };
}
```

A file with no version is a file you can only guess at. The import refuses anything whose `version` is not exactly `1`, and says what it found and what it expected - a future version 2 reader can then decide to migrate rather than half-read a shape it does not understand. The check happens **before** `BEGIN IMMEDIATE`: there is no state to roll back when the envelope itself is wrong, and taking a write lock to reject a file is rude to any other connection.

The `now` parameter exists so the tests can pass a fixed timestamp instead of asserting against the clock.

### The whole file is one transaction

```ts
db.exec("BEGIN IMMEDIATE");
try {
  /* projects, then tasks, then applications */
  db.exec("COMMIT");
  return { projects: projects.length, tasks: tasks.length, applications: applications.length, projectIds };
} catch (error) { db.exec("ROLLBACK"); throw error; }
```

All-or-nothing was the right answer to "decide whether an import should be all-or-nothing", and the reason is a user-facing one rather than a purity argument. A partial import leaves a workspace that nobody chose: some projects present, the tasks that referenced them missing, no record of where it stopped. The user's only recovery is to find and delete the partial rows by hand, and re-running the import would duplicate the rows that did land. The test `writes nothing at all when one row deep in the file is invalid` puts the bad row in `tasks[1]` precisely so that two valid projects have already been inserted when it throws, and then asserts `readWorkspace(db)` equals the snapshot taken before.

Note the order: projects first, because tasks reference them.

### Ids are remapped, not preserved

```ts
const result = db.prepare("INSERT INTO workspace_projects (data, updated_at, created_at) VALUES (?, ?, ?)").run(...);
const sourceId = row.id;
if (Number.isSafeInteger(sourceId) && (sourceId as number) > 0) {
  projectIds.set(sourceId as number, Number(result.lastInsertRowid));
}
```

Preserving source ids is tempting and wrong. The destination has its own `AUTOINCREMENT` sequence; a source id either collides with an existing row (the insert fails, or worse, an `INSERT OR REPLACE` overwrites somebody's real project) or leaves gaps that the sequence will later reissue. So the import lets SQLite assign ids and keeps a `Map<sourceId, newId>` for the one thing that needs it: the task→project reference. The map is returned to the caller, which is what a UI would use to say "your 12 projects were imported".

A source row without a usable id is still imported; it simply cannot be referenced.

### References are remapped before validation, and a dangling one is fatal

```ts
let projectId: number | null = null;
if (row.projectId !== null && row.projectId !== undefined) {
  const mapped = projectIds.get(row.projectId as number);
  if (mapped === undefined) {
    throw new WorkspaceInputError(`tasks[${index}] belongs to project ${String(row.projectId)}, which is not in this file.`);
  }
  projectId = mapped;
}
const parsed = taskSchema.safeParse({ ...row, projectId });
```

Two decisions here. The remap happens **before** `safeParse`, so the schema validates the id this database will actually store, not the source's. And a `projectId` that is not in the file is an error, not a silent `null`. The silent version is the one that looks friendlier and is worse: the user gets an import that "succeeded" and a pile of orphaned tasks they have to re-link by hand, with no message saying which ones. Failing names the row: `tasks[3] belongs to project 12, which is not in this file.`

Per-row validation is the same `safeParse` the normal save path uses, so an import cannot smuggle in a record a form could not have produced - the error messages just carry the collection and index, since "A title is required" alone is useless when the file has 400 rows.

### Timestamps are preserved when they are usable

```ts
function importedTimestamp(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value)) ? value : fallback;
}
```

`createdAt` drives the sort order in `readWorkspace`, so discarding it would shuffle an imported workspace into import order. A garbage value falls back to now rather than failing the import, because a bad timestamp is not worth losing a file over - a decision worth disagreeing with, as long as you write down which way you went. `completedAt` follows `done`: a task marked done with no completion time gets one, and a task marked not-done has it cleared, so the invariant the save path maintains also holds for imported rows.

### What your tests should pin down

The suite your implementation should earn — add a `describe("workspace export and import")` block to `packages/dashboard/lib/workspace-store.test.ts` with these five cases, in this order:

- **round-trips … remapping ids and keeping links** - seeds a source database, imports into a second one that *already has a row*, so the destination ids cannot coincidentally equal the source ids, then asserts the imported "Portfolio" project has a different id from the source and that both of its tasks point at the new id. Also checks the unlinked task stays `null`, that `completedAt` survives for the done task and stays `null` for the other, and that a date field round-trips.
- **writes nothing at all when one row deep in the file is invalid** - the atomicity test described above, run twice (once for the throw, once to capture the message) and finishing with a successful save to prove the connection is not left in a broken transaction state.
- **refuses a file whose task points at a project the file does not contain**.
- **refuses an unknown version and anything that is not an export** - `null`, a string, an array, a number, `{}`, version 2, a file missing `tasks`/`applications`, and a file whose `projects[0]` is a number rather than an object.
- **keeps the imported timestamps and falls back to now for missing ones** - with an injected fixed `now`.

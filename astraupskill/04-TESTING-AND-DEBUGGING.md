# Testing and debugging

Use `:memory:` with `openWorkspaceDb` for deterministic tests. Seed a project and linked task, update the task to done, then edit notes and assert `completedAt` is stable. Delete the project and assert the task remains with `projectId: null`. These tests verify CRUD relationships and are independent from identifier safety.

The new regression is executable:

```ts
it("rejects an unknown collection before interpolating SQL", () => {
  expect(() => deleteWorkspaceItem(db, "tasks; DROP TABLE workspace_projects;--" as never, 1))
    .toThrow(WorkspaceInputError);
  expect(() => saveWorkspaceItem(db, "tasks;DROP" as never, { title: "Nope" }))
    .toThrow(WorkspaceInputError);
  expect(readWorkspace(db).projects).toBeDefined();
});
```

Run the focused dashboard store tests first, then the workspace suite, then root-owned typecheck and build. A failure before the assertion means the test fixture or import is wrong; a failure after the malicious call means the guard is late or the map has an unsafe inherited key. If relationship tests fail, inspect both JSON `projectId` and relational `project_id`. Do not “fix” a SQL error by removing foreign keys. Preserve the first failing payload as a regression and record exit code and report path.

Debugging at mid-level means identifying the layer: request normalization, identifier allowlist, Zod shape, foreign-key relation, transaction, or decoded read model. Each layer has a distinct assertion.

The stronger regressions seed all three collections and save the full decoded workspace as `before`. They send three hostile collection strings to both delete and save, and separately send six invalid ids to both operations. After the rejected calls, `expect(readWorkspace(db)).toEqual(before)` checks projects, tasks, applications, metadata, and relationships together. Each test then checks that a valid following save completes without throwing. The delivered rejection tests do not reread every task after that following save; the expanded exercise solution shows an additional task read-back assertion. Keep that distinction when explaining observed coverage. The test uses `as never` only at the hostile boundary to model JavaScript input. It does not disable type checking for ordinary calls.

When running this course, use the staged project's installed dependencies and the exact workspace test command defined by its package scripts. Capture the actual exit code and test count. A shell command that was rejected because a flag is unsupported is not a passing check, and an unavailable `vitest` binary is an install issue rather than evidence about the store. Keep the disposable database path separate from `C:\Users\Owner\Desktop\aiheartbeat\workspace.db`; the canonical database contains live personal data and is outside this exercise.

## Testing an import

The import tests are worth reading as a pattern, because "did it write nothing?" is harder to assert than "did it throw?".

The shape is always: seed, snapshot, act, compare.

```ts
const before = readWorkspace(db);
expect(() => importWorkspace(db, broken)).toThrow(WorkspaceInputError);
expect(readWorkspace(db)).toEqual(before);
```

`toEqual(before)` over the whole workspace is deliberately blunt. A narrower assertion - "there are still two projects" - would pass while the import quietly changed a timestamp or inserted and rolled back in a way that advanced the `AUTOINCREMENT` sequence into a range the test never looks at. Comparing the entire read model catches anything that moved.

Three details that make these tests real rather than decorative:

1. **The bad row is not the first row.** `broken.tasks[1].title = "   "` fails *after* two projects and one task have already been inserted inside the transaction. A test whose bad row is `projects[0]` would pass even with no transaction at all.
2. **The destination starts non-empty.** The round-trip test saves a "Pre-existing" project into the target before importing, so the destination's `AUTOINCREMENT` is already ahead of the source's. Without that, imported ids might coincidentally match source ids and an id-remapping bug would be invisible.
3. **The connection is used again afterwards.** `expect(() => saveWorkspaceItem(db, "projects", { name: "Still writable" })).not.toThrow()` proves the `ROLLBACK` in the catch actually ran. A missing rollback leaves the SQLite connection inside an open transaction, and the *next* write is the one that fails - in a different test, with a confusing message.

`JSON.parse(JSON.stringify(file))` is not superstition either: it is what a real import does to the file, and it turns the `Map` and `Date`-shaped values an in-process object might carry into the plain JSON an import must cope with.

# Worked change: defend the identifier boundary

The personal workspace has three table names: `workspace_projects`, `workspace_tasks`, and `workspace_applications`. Values such as task ids are bound with `?`, but SQLite parameters cannot stand in for an identifier. The collection is therefore the one value that must be converted to a table fragment. The original functions accepted a TypeScript `Collection` union and then interpolated it. TypeScript protects compiled callers, but a route payload, JavaScript consumer, test cast, or future adapter can still pass a string at runtime.

The staged store keeps the fix at that boundary. `assertCollection` uses `Object.prototype.hasOwnProperty.call(schemas, collection)` and throws `WorkspaceInputError("Unknown collection")` before `saveWorkspaceItem` begins `BEGIN IMMEDIATE` or `deleteWorkspaceItem` prepares SQL. The existing statements still use a bound id:

```ts
function assertCollection(collection: Collection): void {
  if (!Object.prototype.hasOwnProperty.call(schemas, collection)) {
    throw new WorkspaceInputError("Unknown collection");
  }
}

export function deleteWorkspaceItem(db: DatabaseSync, collection: Collection, id: number) {
  assertCollection(collection);
  assertId(id);
  const result = db.prepare(`DELETE FROM workspace_${collection} WHERE id = ?`).run(id);
  if (!result.changes) throw new WorkspaceNotFoundError("This item no longer exists.");
}
```

`assertId` adds the runtime invariant that ids are positive safe integers. The route independently parses ids with `z.number().int().positive().safe()`. The explicit route `.safe()` documents the policy, while Zod 4's integer validation already rejects unsafe integers; the course does not present it as a separate SQL-injection fix. The collection guard likewise does not claim that an exploit was executed or that all SQL injection is solved. It proves only that this dynamic identifier cannot reach the template unless it is one of the three known own properties.

The regression seeds one project, task, and application. It sends three hostile collection values (`__proto__`, `constructor`, and `tasks; DROP TABLE workspace_projects;--`) through a deliberate `as never` cast, and sends six invalid ids (zero, negative, fractional, NaN, Infinity, and above `MAX_SAFE_INTEGER`) to both save and delete. It compares the entire decoded workspace before and after each batch, then performs a valid project write and checks that the seeded task still has its original id, title, and project relationship. This test would fail before the guard because SQL preparation or execution would receive the hostile table fragment; it also proves the validation is side-effect free.

The guard does not replace Zod record schemas, bound values, foreign keys, or transactions. It also does not add authentication or multi-user authorization. Those are separate responsibilities in this local, single-user application.

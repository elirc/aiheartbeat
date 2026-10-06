# Practice

1. Map CRUD: create a project, create two tasks linked to it, complete one, edit its notes, delete the project, and list the expected rows after each operation. Include ids, `completedAt`, and `projectId`.

2. Boundary test: add the malicious collection regression using a temporary `:memory:` database. Test both delete and save, then prove `readWorkspace(db).projects` still works. Explain why the id parameter does not need the same allowlist.

3. Transaction reasoning: change a task’s project to a missing id and predict whether any row changes. Add a test that expects `WorkspaceInputError` and checks the original task remains linked to its real project.

4. Import/export: sketch a JSON export containing projects and tasks, then list the validation and relationship checks an import needs. Decide whether an import should be all-or-nothing, and write down what "partial" would look like to a user who reopens the app afterwards.

   Then build them. `exportWorkspace` and `importWorkspace` do **not** exist in this repo's store — the only export today is client-side: `exportWorkspace()` in `packages/dashboard/components/workspace.tsx` serializes what the browser already fetched. Implement the store-side pair yourself on a branch, then compare your decisions against the reference design in chapter 6 §"Exercise 4, a reference implementation": where should the version check happen, and why before the transaction? Why remap source ids instead of preserving them? What should a task whose `projectId` is not in the file do, and what would the alternative (silently null it out) cost the user?

4b. Extend your import with a `replace` mode that empties the three tables first, inside the same transaction, and write the test that proves a failing row leaves the *original* workspace intact rather than an empty one. That test is the whole exercise - `DELETE FROM` followed by a throw is exactly the shape that silently destroys data when the rollback is missing.

4c. Wire it to HTTP. The route envelope (`{ collection, id, data }`) has no room for a file. Decide on a shape - a separate `/api/workspace/import` route, or a `mode` on the existing one - and write down the status codes: what is a 400, what is a 409, what is a 500. Keep the same-origin check.

5. Review exercise: compare the exact snapshots in `astraupskill/snapshots/` with the changed store. Mark every line that protects identifiers, values, relationships, and atomicity. Write one review comment per invariant.

Work only with synthetic databases and fake payloads. Do not run daemon or automation commands.

For every exercise, record the observable value at the boundary you are testing. In Exercise 1 that means the generated ids, the ISO completion timestamp, and the null relationship after delete. In Exercise 2 distinguish a collection identifier from the bound numeric id. In Exercise 3 inspect the task after the failed update, including `updatedAt`, rather than checking only that an exception was thrown. In Exercise 4 state whether ids are preserved or remapped and how the transaction handles a bad row. In Exercise 5 cite the exact function that owns each invariant. These observations turn a CRUD walkthrough into a reproducible review: another learner should be able to run the same in-memory setup, see the same state transitions, and explain which layer produced each result. The route and browser may be discussed as source context, but no server startup is required for the store exercises.

## 6. Red first: watch the guard fail

Exercise 5 asks you to read the snapshot. This one asks you to run it.

1. `packages/dashboard/lib/workspace-store.ts` currently starts `assertCollection` with `Object.prototype.hasOwnProperty.call(schemas, collection)`. Replace that single expression with `collection in schemas`.
2. Run `npx vitest run lib/workspace-store.test.ts` from `packages/dashboard`. Predict first: of the three hostile strings in `rejects an unknown collection before interpolating SQL` (`__proto__`, `constructor`, and the `DROP TABLE` string), which does `in` still block, and which sail through the guard? (`in` walks the prototype chain, so inherited keys pass.) For each one that passes the guard, predict what blows up *next* — `schemas["__proto__"]` is `Object.prototype`, which has no `safeParse`, and the delete path interpolates `workspace___proto__` into SQL. Write down the actual failure, including the error type (it will not be `WorkspaceInputError`, which is exactly what the assertion catches).
3. Now try truthiness: `if (!schemas[collection]) throw new WorkspaceInputError("Unknown collection")`. Predict again before running. Note that `schemas.__proto__` and `schemas.constructor` are both *truthy* inherited values — so this guard fails the same strings for the same reason. The point of the pair of experiments: only `hasOwnProperty` distinguishes "a key this object declares" from "a key every object inherits", and the test's three strings were chosen to catch both wrong variants.
4. Restore `Object.prototype.hasOwnProperty.call` and confirm `Tests 7 passed (7)`.

Then do the same with the store's transaction. In `saveWorkspaceItem`, change `catch (error) { db.exec("ROLLBACK"); throw error; }` to `catch (error) { throw error; }` and run the suite. Each test opens a fresh `:memory:` database, so the leak cannot cross tests — but it does cross *statements*: in `rejects invalid inputs without writing partial changes`, the first invalid save throws after `BEGIN IMMEDIATE` and leaves the connection mid-transaction, so the **second** invalid save fails with "cannot start a transaction within a transaction" instead of `WorkspaceInputError`, and the assertion on that line reports the wrong error type. The failure points at a guard that is perfectly correct; the bug is one statement earlier. That misdirection is why the boundary tests end with a "still writable" save (`workspace-store.test.ts` lines 49 and 62) - it pins the connection's state, not just the throw.

Record, for each experiment: what you predicted, what failed, and which file and line the assertion pointed at. A guard you have never watched fail is a guard you are trusting on its appearance.

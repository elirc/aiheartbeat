# Stories and resume material

## Story 1: the identifier that was never checked

**Situation.** Every statement in `packages/dashboard/lib/workspace-store.ts` picks its table by interpolating the caller's collection name: `DELETE FROM workspace_${collection} WHERE id = ?` at line 107, the same pattern inside `saveWorkspaceItem` at lines 72, 93, 95. Ids were bound parameters; the table name was concatenation guarded only by the TypeScript `Collection` union (`packages/dashboard/lib/workspace-model.ts:43`).

**Task.** Decide whether a compile-time union is sufficient, and close the gap without breaking existing behaviour.

**Action.** HTTP requests are covered by the route's `z.enum` at `packages/dashboard/app/api/workspace/route.ts:12`, but the store is an importable module: a cast, a server action, or a future adapter reaches it untyped. I added `assertCollection` (`packages/dashboard/lib/workspace-store.ts:7-9`) using `Object.prototype.hasOwnProperty.call(schemas, collection)` rather than `in` or truthiness, because `"constructor" in schemas` is `true` and `schemas["__proto__"]` is truthy on an object literal. It runs first in both mutating functions, lines 67 and 105, before `BEGIN IMMEDIATE` and before any SQL is prepared.

**Result.** `npx vitest run lib/workspace-store.test.ts` reports 12 passed, `npx vitest run` reports 74 tests in 6 files, `npx tsc --noEmit` exits 0. The claim is narrow: the dynamic identifier cannot reach the template unless it is one of three known own properties. No exploit was demonstrated; the route already validated its envelope.

## Story 2: the assertion that had to prove nothing happened

**Situation.** The regression for story 1 had to prove more than "it threw". A guard that throws after a partial write is worse than no guard, because the error points away from the damage.

**Task.** Design an assertion catching a partial write, a stale timestamp, or a rollback that left `AUTOINCREMENT` advanced.

**Action.** The test at `packages/dashboard/lib/workspace-store.test.ts:39` seeds all three collections, snapshots with `const before = readWorkspace(db)`, sends the hostile strings through both mutating functions via an `as never` cast, then compares `expect(readWorkspace(db)).toEqual(before)`. Its sibling at line 52 does the same for six invalid ids: `0`, `-1`, `1.5`, `NaN`, `Infinity`, `MAX_SAFE_INTEGER + 1`. Both end with a valid save asserted `.not.toThrow()`.

**Result.** That comparison became the house pattern and carried into the import tests, where `packages/dashboard/lib/workspace-store.test.ts:147` puts the invalid row at `broken.tasks[1]`, so two projects and one task are already inserted before the throw. "There are still two projects" would pass with no transaction at all.

## Story 3: a library function, not a feature

**Situation.** The workspace had only a browser-side export button (`packages/dashboard/components/workspace.tsx:121-127`) writing `{ exportedAt, ...workspace }`: no version field, no way back in.

**Task.** Build a real import path: versioned format, id remapping, all-or-nothing writes.

**Action.** `exportWorkspace` at `packages/dashboard/lib/workspace-store.ts:132` stamps `version: 1`. `importWorkspace` (line 156) rejects a wrong version before the transaction (lines 161-165), then opens one `BEGIN IMMEDIATE` at line 170 around all three insert loops. Source ids are discarded: projects go in first, recorded in a `projectIds` map (line 182), and a task whose source `projectId` is not in that map throws `tasks[i] belongs to project N, which is not in this file` (line 192) instead of silently nulling the link.

**Result.** Five new tests took the store file from 7 cases to 12, including a round-trip into a non-empty destination asserting the imported project's id differs from the source id. Then I wrote down what it is not: no route exposes import, and the envelope at `packages/dashboard/app/api/workspace/route.ts:12` has no room for a file.

## Resume bullets

- Closed a dynamic SQL identifier boundary in a Next.js 16 / `node:sqlite` store, replacing compile-time-only typing with a runtime own-property allowlist; 12 store tests and 74 dashboard tests pass, `tsc --noEmit` clean.
- Wrote a regression snapshotting the whole decoded read model before and after 18 rejected calls (3 hostile collection names, 6 out-of-range ids, across save and delete), proving rejection is side-effect free.
- Implemented versioned workspace export/import with id remapping and one `BEGIN IMMEDIATE` around the whole file, tested with an invalid row deep enough that a missing rollback fails visibly.
- Converted a raw SQLite foreign-key failure into an actionable HTTP 400 via an explicit project-existence check inside the save transaction, keeping the foreign key as second-line defence.
- Documented the store's limits (no authentication, no multi-user isolation, no HTTP coverage of import) so later work started from an accurate contract.

## Sixty-second spoken summary

Pulse is a local-first Next.js dashboard whose personal workspace tracks projects, tasks and job applications in SQLite through `node:sqlite`, one module owning every statement. The collection name was the only caller input that became SQL text rather than a bound parameter, so I added a runtime allowlist checking own properties, not inherited ones: `constructor` and `__proto__` both pass a naive `in` check and would have been interpolated into a table name. Then versioned import, on the transaction discipline the save path already used: one `BEGIN IMMEDIATE` around the whole file, ids remapped, and a test whose bad row sits deep enough that a missing rollback shows up. Twelve store tests, seventy-four in the package, typecheck clean. What it is not: no auth, no multi-user isolation, import has no route yet.

## What I would do next

A `replace` mode for `importWorkspace` emptying all three tables inside the same transaction, with the test that a failing row leaves the original workspace rather than an empty one. Then import behind HTTP: a separate `/api/workspace/import` route, status codes pinned (400 malformed, 409 version mismatch, 500 only for a real write failure), same-origin check kept (`packages/dashboard/app/api/workspace/route.ts:21`).

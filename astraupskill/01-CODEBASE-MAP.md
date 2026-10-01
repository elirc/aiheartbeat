# Codebase map

The personal workspace UI in `packages/dashboard/components/workspace.tsx` calls `fetch("/api/workspace")` for reads and writes. The App Router handler at `packages/dashboard/app/api/workspace/route.ts` checks the JSON envelope, then calls `readWorkspace`, `saveWorkspaceItem`, or `deleteWorkspaceItem` in `packages/dashboard/lib/workspace-store.ts`. The automation pages use `lib/actions.ts` and `lib/data.ts`, but those are a different domain; following them would produce a false trace for this feature. Model schemas live in `workspace-model.ts`; UI display and relationship progress are derived from the decoded `Workspace` object.

The mutation graph is: request payload → collection selector → `assertCollection` → `BEGIN IMMEDIATE` → select existing row → merge input with decoded row → Zod `safeParse` → task project existence query when relevant → SQL INSERT or UPDATE → reread row → COMMIT. Delete is shorter: collection guard → parameterized id delete → changes check. `readWorkspace` selects each known collection and decodes JSON plus metadata. The database schema adds a foreign key from tasks to projects and an index for task lookups.

A task relationship is represented twice: JSON `data` contains the validated `projectId`, while the relational `project_id` column lets SQLite enforce existence and `ON DELETE SET NULL`. The store must keep these copies synchronized. The snapshot shows the original dynamic table interpolation; the new guard closes the identifier boundary before interpolation. Values such as ids remain bound parameters and are not vulnerable to this particular issue.

Exercise: draw the arrows for creating a project, creating a linked task, deleting the project, and reading the task. Include the actual `{ collection, id, data }` request envelope and mark where the route, Zod, SQLite foreign keys, and the UI progress selector each contribute an invariant.

## What is not part of this course

This repository is a monorepo, and most of it has nothing to do with the personal workspace. **`packages/core` and `packages/shared` can be skipped entirely.** They hold Pulse's automation side: the hourly agent loop, the Claude invoker, the GitHub actions, the ticket store and the shared types those use. They have their own database (`pulse.db` and friends), their own tests, and their own failure modes, and following a call from the dashboard into them will produce a trace that has nothing to do with CRUD.

Everything this course is about lives under `packages/dashboard`, and mostly in four files:

| File | Role |
|---|---|
| `packages/dashboard/components/workspace.tsx` | the UI that calls `fetch("/api/workspace")` |
| `packages/dashboard/app/api/workspace/route.ts` | the HTTP boundary: envelope shape, same-origin check, status mapping |
| `packages/dashboard/lib/workspace-model.ts` | the Zod schemas and the derived read helpers |
| `packages/dashboard/lib/workspace-store.ts` | every SQL statement, every transaction, the identifier allowlist, export and import |

Inside `packages/dashboard`, `lib/actions.ts`, `lib/data.ts`, `lib/playbooks.ts`, `lib/status.ts` and the pages that use them belong to the automation dashboard, not to the workspace. They appear in the same test run; they are not part of the lesson.

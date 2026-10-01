# Pulse workspace CRUD course

This course follows a bounded reliability fix in Pulse, a personal workspace for projects, tasks, and job applications. The dashboard writes through `packages/dashboard/lib/workspace-store.ts`, which opens SQLite with foreign keys enabled, validates records with Zod, and uses transactions for save/merge operations. The defect was at a smaller boundary: collection names are interpolated into table names, so the delete and save functions must prove that a caller supplied one of the three known collections before SQL is assembled.

Read the chapters beside the real source. The canonical pre-change store and test are preserved as noncompiling teaching snapshots in [`snapshots/workspace-store.ts.txt`](snapshots/workspace-store.ts.txt) and [`snapshots/workspace-store.test.ts.txt`](snapshots/workspace-store.test.ts.txt). The changed store adds `assertCollection`; the regression passes a malicious string through an explicit cast and proves SQLite remains readable. This is a useful junior-to-mid transition: a typed union is helpful, but runtime values still require a guard before they reach a query template.

The course uses synthetic `:memory:` databases. Never point exercises at the real workspace database. A task can reference a project, and the schema uses `ON DELETE SET NULL`, so deleting a project preserves the task while clearing its relationship. That relationship behavior belongs in separate tests from collection-name safety. Save also holds `BEGIN IMMEDIATE` across read, merge, foreign-key existence check, write, and reread, giving one coherent mutation.

Suggested sequence: map the request path, understand SQL and Zod boundaries, study the before/after patch, run focused tests, then complete the exercises and trace lab. Each solution states what to assert and why. Honest limits matter: this local store has no server authorization, account isolation, or distributed transaction coordinator.

## Prerequisites

- TypeScript and `async`/`await`; you should be comfortable reading a module of exported functions.
- Enough SQL to read `INSERT`, `UPDATE`, `DELETE` and a `WHERE` clause. You will not design a schema.
- Familiarity with the idea of a transaction is helpful but not required - `BEGIN IMMEDIATE` is explained where it is used.
- Node 22 or newer: the store uses `node:sqlite`, which is still flagged experimental and prints a warning on every run. That warning is expected and is not a failure.

You do **not** need React, Next.js or any knowledge of Pulse's automation side. See "What is not part of this course" in [`01-CODEBASE-MAP.md`](01-CODEBASE-MAP.md): `packages/core` and `packages/shared` are a different application that happens to share the repository.

Unfamiliar terms - identifier vs. value, own property, prototype pollution, PATCH semantics, id remapping - are defined in the glossary at the end of [`02-CONCEPTS.md`](02-CONCEPTS.md).

## Chapters and time

| # | File | Time |
|---|---|---|
| 1 | [`01-CODEBASE-MAP.md`](01-CODEBASE-MAP.md) — the request path, and what to skip | 15 min |
| 2 | [`02-CONCEPTS.md`](02-CONCEPTS.md) — identifiers, transactions, `__proto__`, **glossary** | 35 min |
| 3 | [`03-WORKED-CHANGE.md`](03-WORKED-CHANGE.md) — the before/after patch | 25 min |
| 4 | [`04-TESTING-AND-DEBUGGING.md`](04-TESTING-AND-DEBUGGING.md) — focused tests, and how to test an import | 35 min |
| 5 | [`05-PRACTICE.md`](05-PRACTICE.md) — five exercises, including the red-first drill | 2 h |
| 6 | [`06-SOLUTIONS-AND-REVIEW.md`](06-SOLUTIONS-AND-REVIEW.md) — answers, plus exercise 4 implemented in full | 45 min |
| 7 | [`07-TRACE-LAB.md`](07-TRACE-LAB.md) | 25 min |
| 8 | [`VERIFICATION.md`](VERIFICATION.md) | 20 min |

About four and a half hours.

## Running the tests

```bash
cd packages/dashboard
npx vitest run lib/workspace-store.test.ts   # the twelve cases this course is about
npx vitest run                               # the whole dashboard package
npx tsc --noEmit
```

No database setup, no server, no environment variables. Every test builds its own `:memory:` database, except the persistence test, which uses a uniquely named temporary directory and removes it afterwards.

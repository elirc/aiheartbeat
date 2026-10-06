# Verification and repeatable local checks

The final captured run passed **505 tests in 26 files** across all three workspaces: core had 313 tests in ten files, dashboard had 69 tests in six files, and shared had 123 tests in ten files. Type checking passed in all workspaces, and the Next.js 16.3.1 dashboard webpack build completed successfully. These are observed results from Node 22.16 and npm 10.9.2, with the executable source hashes checked again afterward.

## Reproduce with disposable data

From a fresh project copy without private environment/configuration files or existing database files, use the root workspace commands below. The tests use in-memory or temporary databases and mocked automation dependencies. The explicit absolute workspace path also keeps build-time personal-workspace initialization away from any existing workspace database.

```powershell
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
$learningFolder = Join-Path ([IO.Path]::GetTempPath()) ('pulse-learning-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $learningFolder | Out-Null
$env:PULSE_WORKSPACE_DB = Join-Path $learningFolder 'workspace.db'
npm run test --workspaces --if-present -- --maxWorkers=1 --testTimeout=30000
if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
npm run typecheck
if ($LASTEXITCODE -ne 0) { throw 'Type checking failed' }
npm run dashboard:build
if ($LASTEXITCODE -ne 0) { throw 'Dashboard build failed' }
```

The test flags are forwarded directly to each workspace's Vitest command. Calling the root `npm test` with additional flags introduces another npm script layer, so inspect forwarding before assuming a concurrency or timeout option reached the test runner. The dashboard deliberately uses webpack through its existing script and shared TypeScript module-resolution configuration. There is no need to start the daemon or execute `pulse:once` to reproduce this CRUD check.

## Read the evidence

The [full test log](evidence/tests-root-01.log) contains separate summaries for all three workspaces. Its [process record](evidence/tests-root-01.json) contains the actual command, directory, absolute disposable database override, timestamps and exit status. [Typecheck output](evidence/typecheck-root-01.log) and [build output](evidence/build-root-01.log) accompany their [typecheck](evidence/typecheck-root-01.json) and [build](evidence/build-root-01.json) process records. [Source hashes](evidence/root-final-source-hashes.json) establish which source/configuration files were frozen during the final checks.

The [normal install record](evidence/install-03.json) is backed by the [npm debug log](evidence/2026-09-12T18_22_48_316Z-debug-0.log), which ends with npm exit zero and `info ok`. npm emitted repeated invalid/damaged lockfile warnings while reifying dependencies. An earlier PowerShell wrapper interpreted stderr warnings as its own error, which is why the actual npm exit evidence matters. This delivery preserves the existing lockfile; passing checks do not mean those installation warnings were never emitted.

## What the new regression establishes

The store tests seed projects, tasks and applications, submit hostile collection values or invalid numeric ids, and compare the entire decoded workspace with its pre-call snapshot. They also verify that a valid following save returns without throwing. Existing CRUD tests cover project deletion preserving tasks, completion timestamps, schema failures and missing records. The new boundary checks run before SQL construction or writes; the old route already validated its public request envelope with Zod. The results therefore establish defense in depth for direct store callers, not a demonstrated exploit against a previously unvalidated HTTP route.

The full workspace suite gives broader regression coverage than those new cases alone, but it still uses local test fixtures and mocks. It does not prove deployed authentication, real Claude/GitHub integration, multi-user authorization or browser accessibility. The original personal database and sidecars were never read, copied or modified. The versioned import/export example in the solutions is a proposed contract; the existing UI export remains available, and a new importer was not implemented by this change. Treat each of these boundaries explicitly when proposing the next mid-level extension.

## Checking your own work against this tree

Commands run from `packages/dashboard`:

```bash
npx vitest run lib/workspace-store.test.ts
npx vitest run
npx tsc --noEmit
```

Expected for the tree as committed here: `lib/workspace-store.test.ts` has **7 cases** (count the `it(` blocks), and the dashboard package has six test files totalling 69 tests, matching the captured run at the top of this document. The store-side import/export described in chapter 6 is a *reference design*, not shipped code — if you implement it with the five-test suite chapter 6 specifies, the store file goes from 7 cases to 12 and the package from 69 to 74. Those two numbers are a cheap check that you wrote all five tests and broke none.

Limits, regardless of whether you do that work: these are in-process tests against `:memory:` and temporary-file SQLite databases. They establish the store's contract - transaction atomicity as SQLite implements it on one connection, the identifier allowlist - and they do not establish concurrent-process behaviour, HTTP behaviour (no route exposes import; exercise 4c in chapter 5 is the work of putting one there), or anything about the browser. Until somebody does that work, export/import is a design on paper plus whatever you build on your branch - and saying otherwise would be the kind of claim this course spends a chapter warning about.

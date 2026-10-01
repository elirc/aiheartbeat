# Concepts

SQL parameters protect values, but most SQLite drivers cannot bind a table name as `?`. That makes identifiers a separate risk class. `DELETE FROM workspace_${collection}` is safe only after `collection` is selected from a closed set. `assertCollection` is a runtime allowlist: it checks own properties on the schema map before any template is built. A TypeScript `Collection` union helps callers in source, while the guard protects JavaScript, stale forms, and casts.

Zod validates record values after the existing row and incoming patch are merged. This gives PATCH semantics: editing notes preserves the title and relationship. It also means validation must occur inside the transaction, because a concurrent update could change the row between a preflight check and write. `BEGIN IMMEDIATE` makes the read/merge/write sequence one serialized mutation for this SQLite connection.

Foreign keys validate relationship existence, but the explicit project query produces a friendly `WorkspaceInputError` before SQL constraint text reaches the UI. `ON DELETE SET NULL` is a product choice: deleting a project does not delete personal task history. Metadata columns are maintained alongside JSON so sorting and completion timestamps remain queryable.

There are two representations to distinguish during that delete. SQLite sets the relational `project_id` column to null; it does not rewrite the task's JSON document. The store's `decode` function spreads the JSON and then takes the authoritative relationship from `project_id`, overriding any older JSON `projectId`. A test of the public read model should therefore assert `readWorkspace(db).tasks` contains `projectId: null`. Inspecting only the stored JSON can misleadingly suggest that the relationship still exists. A later task save writes the merged decoded record back through the normal validation path.

The boundaries compose: allowlist identifiers, bind values, validate JSON shape, check relationships, transact mutation, then reread the canonical row. No single layer replaces the others. Exercise: explain why validating a collection after interpolation is too late, and why validating a task before `BEGIN IMMEDIATE` leaves a race.

The distinction matters when reading a request. `collection` chooses which SQL statement is assembled, so it is an identifier. `id`, `name`, `notes`, and `projectId` are values, so they travel through placeholders or validated JSON. `assertCollection` runs before a transaction because there is no state to roll back when the identifier is invalid. A valid task update starts `BEGIN IMMEDIATE`, reads the existing row, merges the partial form payload, validates the complete object, checks the referenced project, updates both the JSON and relational columns, rereads the row, and commits. A failed relationship check reaches the catch block and rolls back. The route's same-origin check is an HTTP boundary; it does not replace these store checks because direct callers and future adapters still need the store invariant.

Try a thought experiment: if a caller sends `tasks; DROP TABLE workspace_projects;--`, what code sees it first? An HTTP request reaches the route enum and returns 400. A direct JavaScript caller reaches `assertCollection` and gets `WorkspaceInputError`. In neither case is the string used as a table fragment. If the caller sends id `7`, the id is not concatenated; SQLite binds it as a value. If it sends an unsafe number, the route and store reject it. These boundaries compose without claiming that one layer solves every kind of authorization or injection.

## Why `__proto__` and `constructor` are on the deny list

The regression test feeds three strings to `assertCollection`: a SQL fragment, `__proto__`, and `constructor`. The SQL fragment is obvious. The other two are the interesting ones, and they are not about SQL at all.

`schemas` is an ordinary object literal:

```ts
const schemas = { projects: projectSchema, tasks: taskSchema, applications: applicationSchema };
```

Every ordinary JavaScript object inherits from `Object.prototype`, and inherited members answer to both `in` and bracket access. So the obvious two ways of writing the guard are both wrong:

```ts
if (!(collection in schemas)) throw ...        // `"constructor" in schemas` === true
const schema = schemas[collection];            // schemas["constructor"] === Object
if (!schema) throw ...                          // Object is truthy, so this passes
```

`"constructor" in schemas` is `true` because `Object.prototype.constructor` exists. `"toString" in schemas`, `"valueOf" in schemas`, `"hasOwnProperty" in schemas` — all `true`. `schemas["__proto__"]` returns the prototype object, also truthy. A guard written either of those ways lets `constructor` and `__proto__` through, and then `DELETE FROM workspace_constructor` is assembled and sent to SQLite, or `schemas[collection].safeParse` is called on something that is not a schema at all and throws an opaque `TypeError` that the route turns into a 500.

The fix is to ask about **own** properties, and to ask in a way the object itself cannot lie about:

```ts
function assertCollection(collection: Collection): void {
  if (!Object.prototype.hasOwnProperty.call(schemas, collection)) throw new WorkspaceInputError("Unknown collection");
}
```

`Object.prototype.hasOwnProperty.call(obj, key)` rather than `obj.hasOwnProperty(key)`, because the second form is itself a property lookup: an object that has its own `hasOwnProperty` (easy to produce from `JSON.parse`) would answer whatever it liked. `Object.create(null)` for the map, or a `Map`, would also work and is worth knowing as the alternative.

**Prototype pollution** is the wider family of bugs this belongs to. The attack direction is writing rather than reading: if application code ever does a recursive merge of caller-supplied JSON into an object (`deepMerge(target, JSON.parse(body))`), a key named `__proto__` can add a property to `Object.prototype` itself, which then appears on *every* object in the process — including the ones used for flags and permission checks. Nothing in this store does a recursive merge, so that direction is closed here. But the two habits are the same habit: treat a caller-supplied string as a key only after checking it against a closed set, and never let it reach the prototype chain.

Note what is *not* in the deny list: `id`. An id is bound as a SQL parameter, never concatenated, so it needs a range check (`assertId`) rather than an allowlist. Identifier versus value is the distinction that decides which kind of guard a piece of input needs.

## Glossary

| Term | Meaning here |
|---|---|
| **Identifier vs. value** | A table or column name is an identifier: it is assembled into SQL text, so it must come from a closed set. Everything else is a value and travels as a bound `?` parameter. Most injection bugs are an identifier treated like a value. |
| **Allowlist** | A closed set of accepted inputs, checked *before* the input is used. The opposite (blocking known-bad strings) fails the first time somebody invents a new bad string. |
| **Own property** | A key the object itself carries, as opposed to one inherited from its prototype. `Object.prototype.hasOwnProperty.call(obj, key)` is the reliable test. |
| **Prototype pollution** | Corrupting `Object.prototype` through a caller-supplied `__proto__` key, usually via a recursive merge, so that every object in the process gains a property. |
| **`BEGIN IMMEDIATE`** | SQLite's "take the write lock now" transaction start. The store holds it across read → merge → validate → write → reread, so two concurrent edits to different fields of one row cannot overwrite each other. |
| **All-or-nothing (atomic)** | Either every statement in the transaction commits or none does. `importWorkspace` wraps a whole file in one, so row 900 failing leaves the workspace byte-identical. |
| **PATCH semantics** | A partial update: the store merges the incoming fields onto the decoded existing row and validates the *result*, so omitting `title` keeps the stored title instead of clearing it. |
| **Two representations** | A task's project link lives twice: inside the JSON `data` document and in the relational `project_id` column. SQLite enforces the column; `decode` treats the column as authoritative. |
| **`ON DELETE SET NULL`** | The foreign-key rule that clears a task's `project_id` when its project is deleted, instead of deleting the task. A product decision, not a default. |
| **Id remapping** | On import, source ids are discarded and the destination's `AUTOINCREMENT` assigns new ones; references inside the file are rewritten through a map. Reusing source ids would collide with, or overwrite, existing rows. |
| **Versioned file format** | A `version` field in an export so a future format change is detected and refused instead of half-read. |
| **Safe integer** | A whole number JavaScript can represent exactly (`Number.isSafeInteger`). Ids are checked for it because `2 ** 53` and `2 ** 53 + 1` are the same float and would address the wrong row. |

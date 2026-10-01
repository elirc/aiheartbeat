import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applicationSchema, projectSchema, taskSchema, type Collection, type Workspace } from "./workspace-model";

const schemas = { projects: projectSchema, tasks: taskSchema, applications: applicationSchema };
function assertCollection(collection: Collection): void {
  if (!Object.prototype.hasOwnProperty.call(schemas, collection)) throw new WorkspaceInputError("Unknown collection");
}
function assertId(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) throw new WorkspaceInputError("Invalid item ID");
}
export class WorkspaceInputError extends Error {}
export class WorkspaceNotFoundError extends Error {}

// Separate from the automation database: personal planning needs no repo or daemon.
export function workspaceDbPath() {
  if (process.env.PULSE_WORKSPACE_DB) return path.resolve(process.env.PULSE_WORKSPACE_DB);
  let directory = process.cwd();
  while (true) {
    if (fs.existsSync(path.join(directory, "packages", "dashboard", "package.json"))) {
      return path.join(directory, "workspace.db");
    }
    const parent = path.dirname(directory);
    if (parent === directory) return path.resolve("workspace.db");
    directory = parent;
  }
}

export function openWorkspaceDb(filename: string): DatabaseSync {
  if (filename !== ":memory:") fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL,
      project_id INTEGER REFERENCES workspace_projects(id) ON DELETE SET NULL,
      completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workspace_task_project ON workspace_tasks(project_id);
  `);
  return db;
}
let cached: DatabaseSync | undefined;
export function getWorkspaceDb() { return cached ??= openWorkspaceDb(workspaceDbPath()); }

type Row = { id: number; data: string; created_at: string; updated_at: string; project_id?: number | null; completed_at?: string | null };
function decode(row: Row, collection: Collection) {
  return { ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(collection === "tasks" ? { projectId: row.project_id, completedAt: row.completed_at } : {}) };
}
export function readWorkspace(db: DatabaseSync): Workspace {
  return Object.fromEntries(Object.keys(schemas).map(collection => [collection,
    (db.prepare(`SELECT * FROM workspace_${collection} ORDER BY created_at DESC, id DESC`).all() as Row[])
      .map(row => decode(row, collection as Collection))])) as Workspace;
}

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
      values.push(task.projectId, task.done ? existing?.completed_at ?? now : null);
      extraColumns = ", project_id, completed_at";
      extraUpdate = ", project_id = ?, completed_at = ?";
      extraPlaceholders = ", ?, ?";
    }
    let savedId = id;
    if (id !== undefined) {
      db.prepare(`UPDATE workspace_${collection} SET data = ?, updated_at = ?${extraUpdate} WHERE id = ?`).run(...values, id);
    } else {
      const result = db.prepare(`INSERT INTO workspace_${collection} (data, updated_at${extraColumns}, created_at) VALUES (?, ?${extraPlaceholders}, ?)`).run(...values, now);
      savedId = Number(result.lastInsertRowid);
    }
    const saved = decode(db.prepare(`SELECT * FROM workspace_${collection} WHERE id = ?`).get(savedId!) as Row, collection);
    db.exec("COMMIT");
    return saved;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function deleteWorkspaceItem(db: DatabaseSync, collection: Collection, id: number) {
  assertCollection(collection);
  assertId(id);
  const result = db.prepare(`DELETE FROM workspace_${collection} WHERE id = ?`).run(id);
  if (!result.changes) throw new WorkspaceNotFoundError("This item no longer exists.");
}

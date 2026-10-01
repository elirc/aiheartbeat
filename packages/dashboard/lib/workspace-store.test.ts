import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deleteWorkspaceItem, openWorkspaceDb, readWorkspace, saveWorkspaceItem, WorkspaceInputError, WorkspaceNotFoundError } from "./workspace-store";
import { needsFollowUp, projectProgress, type Application } from "./workspace-model";

let db: DatabaseSync;
beforeEach(() => { db = openWorkspaceDb(":memory:"); });
afterEach(() => { db.close(); });

describe("personal workspace", () => {
  it("computes progress per project and preserves task completion when editing notes", () => {
    const project = saveWorkspaceItem(db, "projects", { name: "Portfolio", status: "active" });
    const other = saveWorkspaceItem(db, "projects", { name: "Second project" });
    const task = saveWorkspaceItem(db, "tasks", { title: "Build homepage", projectId: project.id });
    saveWorkspaceItem(db, "tasks", { title: "Deploy", projectId: project.id });
    saveWorkspaceItem(db, "tasks", { title: "Unrelated", projectId: other.id, done: true });
    expect(projectProgress(readWorkspace(db).tasks, project.id)).toEqual({ total: 2, done: 0, percent: 0 });
    saveWorkspaceItem(db, "tasks", { done: true }, task.id);
    const completedAt = readWorkspace(db).tasks.find(row => row.id === task.id)?.completedAt;
    saveWorkspaceItem(db, "tasks", { notes: "Deployed successfully" }, task.id);
    expect(readWorkspace(db).tasks.find(row => row.id === task.id)).toMatchObject({ done: true, completedAt, notes: "Deployed successfully" });
    expect(projectProgress(readWorkspace(db).tasks, project.id)).toEqual({ total: 2, done: 1, percent: 50 });
    saveWorkspaceItem(db, "tasks", { done: false }, task.id);
    expect(readWorkspace(db).tasks.find(row => row.id === task.id)?.completedAt).toBeNull();
  });

  it("keeps tasks when their project is deleted and allows subsequent edits", () => {
    const project = saveWorkspaceItem(db, "projects", { name: "Temporary" });
    const task = saveWorkspaceItem(db, "tasks", { title: "Keep this", projectId: project.id });
    deleteWorkspaceItem(db, "projects", project.id);
    expect(readWorkspace(db).tasks[0]).toMatchObject({ title: "Keep this", projectId: null });
    saveWorkspaceItem(db, "tasks", { done: true }, task.id);
    expect(readWorkspace(db).tasks[0]).toMatchObject({ done: true, projectId: null });
  });

  it("rejects an unknown collection before interpolating SQL", () => {
    saveWorkspaceItem(db, "projects", { name: "Keep" });
    saveWorkspaceItem(db, "tasks", { title: "Keep task" });
    saveWorkspaceItem(db, "applications", { company: "KeepCo", role: "Keep role" });
    const before = readWorkspace(db);
    for (const collection of ["__proto__", "constructor", "tasks; DROP TABLE workspace_projects;--"]) {
      expect(() => deleteWorkspaceItem(db, collection as never, 1)).toThrow(WorkspaceInputError);
      expect(() => saveWorkspaceItem(db, collection as never, { title: "Nope" })).toThrow(WorkspaceInputError);
    }
    expect(readWorkspace(db)).toEqual(before);
    expect(() => saveWorkspaceItem(db, "projects", { name: "After rejection" })).not.toThrow();
  });

  it("rejects unsafe IDs without changing a seeded workspace", () => {
    const project = saveWorkspaceItem(db, "projects", { name: "Seed" });
    saveWorkspaceItem(db, "tasks", { title: "Task", projectId: project.id });
    saveWorkspaceItem(db, "applications", { company: "Acme", role: "Role" });
    const before = readWorkspace(db);
    for (const id of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => saveWorkspaceItem(db, "tasks", { notes: "bad" }, id)).toThrow(WorkspaceInputError);
      expect(() => deleteWorkspaceItem(db, "tasks", id)).toThrow(WorkspaceInputError);
    }
    expect(readWorkspace(db)).toEqual(before);
    expect(() => saveWorkspaceItem(db, "projects", { description: "still writable" }, project.id)).not.toThrow();
  });

  it("rejects invalid inputs without writing partial changes", () => {
    for (const input of [{ title: "   " }, { title: "Task", dueDate: "2026-02-30" }, { title: "Task", projectId: 999 }, { title: "Task", done: "yes" }]) {
      expect(() => saveWorkspaceItem(db, "tasks", input)).toThrow(WorkspaceInputError);
    }
    expect(() => saveWorkspaceItem(db, "projects", { name: "Invalid link", url: "javascript:alert(1)" })).toThrow(WorkspaceInputError);
    expect(() => saveWorkspaceItem(db, "applications", { company: "Acme", role: "Developer", stage: "bogus" })).toThrow(WorkspaceInputError);
    expect(readWorkspace(db)).toEqual({ projects: [], tasks: [], applications: [] });
    expect(() => saveWorkspaceItem(db, "tasks", { title: "Gone" }, 999)).toThrow(WorkspaceNotFoundError);
    expect(() => deleteWorkspaceItem(db, "tasks", 999)).toThrow(WorkspaceNotFoundError);
  });

  it("tracks overdue follow-ups and excludes closed applications", () => {
    const app = saveWorkspaceItem(db, "applications", { company: "Acme", role: "Developer", stage: "applied", followUpDate: "2026-09-08" }) as Application;
    expect(needsFollowUp(app, "2026-09-07")).toBe(false);
    expect(needsFollowUp(app, "2026-09-08")).toBe(true);
    expect(needsFollowUp(app, "2026-09-09")).toBe(true);
    saveWorkspaceItem(db, "applications", { stage: "interview", notes: "Technical round" }, app.id);
    expect(readWorkspace(db).applications[0]).toMatchObject({ company: "Acme", role: "Developer", stage: "interview", followUpDate: "2026-09-08" });
    expect(needsFollowUp({ ...app, stage: "rejected" }, "2026-09-09")).toBe(false);
    expect(needsFollowUp({ ...app, stage: "withdrawn" }, "2026-09-09")).toBe(false);
    expect(needsFollowUp({ ...app, followUpDate: "" }, "2026-09-09")).toBe(false);
  });

  it("persists the full workspace across database restarts", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "pulse-workspace-test-"));
    const filename = path.join(directory, "workspace.db");
    let disk: DatabaseSync | undefined;
    try {
      disk = openWorkspaceDb(filename);
      const project = saveWorkspaceItem(disk, "projects", { name: "Persistent project" });
      saveWorkspaceItem(disk, "tasks", { title: "Persistent task", projectId: project.id, done: true });
      saveWorkspaceItem(disk, "applications", { company: "Acme", role: "Engineer" });
      const before = readWorkspace(disk);
      disk.close(); disk = undefined;
      disk = openWorkspaceDb(filename);
      expect(readWorkspace(disk)).toEqual(before);
    } finally {
      disk?.close();
      // Only this uniquely generated test directory is removed.
      if (path.dirname(directory) === path.resolve(tmpdir()) && path.basename(directory).startsWith("pulse-workspace-test-")) rmSync(directory, { recursive: true, force: true });
    }
  });
});

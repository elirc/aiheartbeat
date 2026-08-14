import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeTicket, createPulse, createTicket, finishPulse } from "@pulse/shared/db";
import { buildPulsePrompt } from "../prompt/build.js";
import { gatherPromptInput, readPlaybooks } from "./gather.js";
import { cleanupWorkspaces, makeWorkspace } from "./test-helpers.js";

afterEach(() => {
  cleanupWorkspaces();
});

describe("readPlaybooks", () => {
  it("reads *.md files sorted by filename, name stripped of the extension", () => {
    const ws = makeWorkspace({
      playbooks: {
        "10-late.md": "ten",
        "02-second.md": "two",
        "01-first.md": "one",
      },
    });
    expect(readPlaybooks(ws.playbooksDir)).toEqual([
      { name: "01-first", content: "one" },
      { name: "02-second", content: "two" },
      { name: "10-late", content: "ten" },
    ]);
  });

  it("ignores non-markdown files and subdirectories", () => {
    const ws = makeWorkspace({ playbooks: { "a.md": "A", "notes.txt": "ignored" } });
    fs.mkdirSync(path.join(ws.playbooksDir, "nested.md"), { recursive: true });
    expect(readPlaybooks(ws.playbooksDir).map((p) => p.name)).toEqual(["a"]);
  });

  it("treats a missing directory as zero playbooks instead of throwing", () => {
    const ws = makeWorkspace({ noPlaybooksDir: true });
    expect(fs.existsSync(ws.playbooksDir)).toBe(false);
    expect(readPlaybooks(ws.playbooksDir)).toEqual([]);
    expect(readPlaybooks(path.join(ws.dir, "definitely", "missing"))).toEqual([]);
  });

  it("accepts uppercase .MD extensions", () => {
    const ws = makeWorkspace({ playbooks: { "SHOUT.MD": "loud" } });
    expect(readPlaybooks(ws.playbooksDir)).toEqual([{ name: "SHOUT", content: "loud" }]);
  });
});

describe("gatherPromptInput", () => {
  it("assembles repo, clock, tickets and playbooks", () => {
    const ws = makeWorkspace({ playbooks: { "01-triage.md": "# Triage\n" } });
    createTicket(ws.db, { title: "Open one", priority: "high", labels: ["ci"] });
    const closed = createTicket(ws.db, { title: "Closed one" });
    closeTicket(ws.db, closed.key, "done");

    const input = gatherPromptInput(ws.db, ws.config, { now: () => "2026-08-13T10:00:00.000Z" });

    expect(input.repo).toEqual({ owner: "octo", name: "demo" });
    expect(input.nowIso).toBe("2026-08-13T10:00:00.000Z");
    expect(input.openTickets.map((t) => t.title)).toEqual(["Open one"]);
    expect(input.recentlyClosed.map((t) => t.title)).toEqual(["Closed one"]);
    expect(input.playbooks).toEqual([{ name: "01-triage", content: "# Triage\n" }]);
    expect(input.limits).toBe(ws.config.limits);
    expect(input.lastPulse).toBeUndefined();
  });

  it("includes in_progress and blocked tickets as open, excluding done/wont_do", () => {
    const ws = makeWorkspace();
    const a = createTicket(ws.db, { title: "in progress" });
    const b = createTicket(ws.db, { title: "blocked" });
    const c = createTicket(ws.db, { title: "wont do" });
    createTicket(ws.db, { title: "plain open" });
    ws.db.prepare("UPDATE tickets SET status = 'in_progress' WHERE id = ?").run(a.id);
    ws.db.prepare("UPDATE tickets SET status = 'blocked' WHERE id = ?").run(b.id);
    ws.db.prepare("UPDATE tickets SET status = 'wont_do' WHERE id = ?").run(c.id);

    const input = gatherPromptInput(ws.db, ws.config);
    expect(input.openTickets.map((t) => t.title).sort()).toEqual([
      "blocked",
      "in progress",
      "plain open",
    ]);
    expect(input.recentlyClosed.map((t) => t.title)).toEqual(["wont do"]);
  });

  it("caps open and closed tickets at the configured prompt limits", () => {
    const ws = makeWorkspace({
      config: { limits: { maxOpenTicketsInPrompt: 2, maxClosedTicketsInPrompt: 1 } },
    });
    for (let i = 0; i < 5; i++) createTicket(ws.db, { title: `open ${i}` });
    for (let i = 0; i < 3; i++) {
      const t = createTicket(ws.db, { title: `closed ${i}` });
      closeTicket(ws.db, t.key, "done");
    }
    const input = gatherPromptInput(ws.db, ws.config);
    expect(input.openTickets).toHaveLength(2);
    expect(input.recentlyClosed).toHaveLength(1);
  });

  it("skips the closed-ticket query entirely when the limit is zero", () => {
    const ws = makeWorkspace({ config: { limits: { maxClosedTicketsInPrompt: 0 } } });
    const t = createTicket(ws.db, { title: "closed" });
    closeTicket(ws.db, t.key, "done");
    expect(gatherPromptInput(ws.db, ws.config).recentlyClosed).toEqual([]);
  });

  it("reports the TRUE ticket totals, not the capped query lengths", () => {
    const ws = makeWorkspace({
      config: { limits: { maxOpenTicketsInPrompt: 2, maxClosedTicketsInPrompt: 1 } },
    });
    for (let i = 0; i < 5; i++) createTicket(ws.db, { title: `open ${i}` });
    for (let i = 0; i < 3; i++) {
      const t = createTicket(ws.db, { title: `closed ${i}` });
      closeTicket(ws.db, t.key, "done");
    }
    const input = gatherPromptInput(ws.db, ws.config);
    expect(input.openTickets).toHaveLength(2);
    expect(input.recentlyClosed).toHaveLength(1);
    expect(input.totalOpenTickets).toBe(5);
    expect(input.totalClosedTickets).toBe(3);
  });

  it("counts closed tickets even when the closed query is skipped (limit 0)", () => {
    const ws = makeWorkspace({ config: { limits: { maxClosedTicketsInPrompt: 0 } } });
    for (let i = 0; i < 4; i++) {
      const t = createTicket(ws.db, { title: `closed ${i}` });
      closeTicket(ws.db, t.key, i % 2 === 0 ? "done" : "wont_do");
    }
    const input = gatherPromptInput(ws.db, ws.config);
    expect(input.recentlyClosed).toEqual([]);
    expect(input.totalClosedTickets).toBe(4);
  });

  it("reports zero totals on an empty store", () => {
    const ws = makeWorkspace();
    const input = gatherPromptInput(ws.db, ws.config);
    expect(input.totalOpenTickets).toBe(0);
    expect(input.totalClosedTickets).toBe(0);
  });

  it("gather -> buildPulsePrompt renders the true hidden counts (45 open, cap 30)", () => {
    const ws = makeWorkspace({
      config: { limits: { maxOpenTicketsInPrompt: 30, maxClosedTicketsInPrompt: 2 } },
    });
    for (let i = 0; i < 45; i++) createTicket(ws.db, { title: `open ${i}` });
    for (let i = 0; i < 5; i++) {
      const t = createTicket(ws.db, { title: `closed ${i}` });
      closeTicket(ws.db, t.key, "done");
    }
    const prompt = buildPulsePrompt(gatherPromptInput(ws.db, ws.config));
    expect(prompt).toContain("(15 more open tickets not shown)");
    expect(prompt).toContain("(3 more closed tickets not shown)");
  });

  it("gather -> buildPulsePrompt reports hidden closed tickets when the closed cap is 0", () => {
    const ws = makeWorkspace({ config: { limits: { maxClosedTicketsInPrompt: 0 } } });
    for (let i = 0; i < 2; i++) {
      const t = createTicket(ws.db, { title: `closed ${i}` });
      closeTicket(ws.db, t.key, "done");
    }
    const prompt = buildPulsePrompt(gatherPromptInput(ws.db, ws.config));
    expect(prompt).toContain("(2 more closed tickets not shown)");
  });

  it("gather -> buildPulsePrompt emits no not-shown line when everything fits", () => {
    const ws = makeWorkspace();
    createTicket(ws.db, { title: "only open" });
    const closed = createTicket(ws.db, { title: "only closed" });
    closeTicket(ws.db, closed.key, "done");
    const prompt = buildPulsePrompt(gatherPromptInput(ws.db, ws.config));
    expect(prompt).not.toContain("not shown");
  });

  it("surfaces the last finished pulse's summary", () => {
    const ws = makeWorkspace();
    const pulse = createPulse(ws.db, "schedule", () => "2026-08-13T09:00:00.000Z");
    finishPulse(
      ws.db,
      pulse.id,
      { status: "success", summary: "all quiet" },
      () => "2026-08-13T09:05:00.000Z",
    );
    const input = gatherPromptInput(ws.db, ws.config);
    expect(input.lastPulse).toEqual({
      summary: "all quiet",
      finishedAt: "2026-08-13T09:05:00.000Z",
      status: "success",
    });
  });

  it("falls back to the error text when the last pulse has no summary", () => {
    const ws = makeWorkspace();
    const pulse = createPulse(ws.db, "manual", () => "2026-08-13T09:00:00.000Z");
    finishPulse(
      ws.db,
      pulse.id,
      { status: "timeout", error: "claude did not finish" },
      () => "2026-08-13T09:15:00.000Z",
    );
    expect(gatherPromptInput(ws.db, ws.config).lastPulse).toEqual({
      summary: "claude did not finish",
      finishedAt: "2026-08-13T09:15:00.000Z",
      status: "timeout",
    });
  });

  it("ignores a still-running pulse when picking the last pulse", () => {
    const ws = makeWorkspace();
    const done = createPulse(ws.db, "schedule", () => "2026-08-13T08:00:00.000Z");
    finishPulse(ws.db, done.id, { status: "success", summary: "older" }, () => "2026-08-13T08:01:00.000Z");
    createPulse(ws.db, "manual", () => "2026-08-13T09:00:00.000Z");
    expect(gatherPromptInput(ws.db, ws.config).lastPulse?.summary).toBe("older");
  });

  it("uses an injected playbook reader when provided", () => {
    const ws = makeWorkspace();
    const seen: string[] = [];
    const input = gatherPromptInput(ws.db, ws.config, {
      readPlaybooks: (dir) => {
        seen.push(dir);
        return [{ name: "injected", content: "x" }];
      },
    });
    expect(seen).toEqual([ws.config.playbooksPath]);
    expect(input.playbooks).toEqual([{ name: "injected", content: "x" }]);
  });
});

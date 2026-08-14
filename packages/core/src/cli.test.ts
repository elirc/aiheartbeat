import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { META_KEYS } from "@pulse/shared";
import { createPulse, finishPulse, getPulse, insertAction, setMeta } from "@pulse/shared/db";
import {
  markPulseInterrupted,
  parseArgs,
  runCli,
  withInterruptHandlers,
  type CliIo,
} from "./cli.js";
import { cleanupWorkspaces, makeWorkspace } from "./pulse/test-helpers.js";

// CLI tests drive the real command implementations (they open real temp
// databases and, for `once`, spawn the mock-claude fixture) with stdout and
// stderr captured instead of printed.

const ENV_KEYS = ["MOCK_CLAUDE_MODE", "MOCK_CLAUDE_REPORT", "INIT_CWD"] as const;
const savedEnv: Record<string, string | undefined> = {};
const tempDirs: string[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  cleanupWorkspaces();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

interface Capture extends CliIo {
  stdout: string[];
  stderr: string[];
  all: () => string;
}

function capture(): Capture {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    out: (line) => stdout.push(line),
    err: (line) => stderr.push(line),
    all: () => [...stdout, ...stderr].join("\n"),
  };
}

// ---------------------------------------------------------------------------

describe("parseArgs", () => {
  it("reads the command and defaults the trigger to manual", () => {
    expect(parseArgs(["once"])).toEqual({
      command: "once",
      configPath: undefined,
      trigger: "manual",
      error: undefined,
    });
  });

  it("accepts --config, -c and --config=", () => {
    expect(parseArgs(["status", "--config", "/tmp/a.json"]).configPath).toBe("/tmp/a.json");
    expect(parseArgs(["status", "-c", "/tmp/b.json"]).configPath).toBe("/tmp/b.json");
    expect(parseArgs(["status", "--config=/tmp/c.json"]).configPath).toBe("/tmp/c.json");
  });

  it("accepts a valid --trigger and rejects an invalid one", () => {
    expect(parseArgs(["once", "--trigger", "startup"]).trigger).toBe("startup");
    expect(parseArgs(["once", "--trigger", "nonsense"]).error).toMatch(/--trigger/);
    expect(parseArgs(["once", "--trigger"]).error).toMatch(/--trigger/);
  });

  it("maps --help / -h to the help command instead of an unknown option", () => {
    expect(parseArgs(["--help"])).toMatchObject({ command: "help", error: undefined });
    expect(parseArgs(["-h"])).toMatchObject({ command: "help", error: undefined });
    expect(parseArgs(["status", "--help"])).toMatchObject({ command: "help", error: undefined });
  });

  it("reports missing values, unknown options and stray arguments", () => {
    expect(parseArgs(["status", "--config"]).error).toMatch(/--config requires a path/);
    expect(parseArgs(["status", "--wat"]).error).toMatch(/Unknown option/);
    expect(parseArgs(["status", "extra"]).error).toMatch(/Unexpected argument/);
  });
});

describe("runCli argument handling", () => {
  it("prints usage and exits 2 with no command", async () => {
    const io = capture();
    expect(await runCli([], io)).toBe(2);
    expect(io.all()).toContain("Usage: pulse <command>");
  });

  it("prints usage and exits 0 for help", async () => {
    const io = capture();
    expect(await runCli(["help"], io)).toBe(0);
  });

  it("prints usage on stdout and exits 0 for --help and -h", async () => {
    for (const flag of ["--help", "-h"]) {
      const io = capture();
      expect(await runCli([flag], io)).toBe(0);
      expect(io.stdout.join("\n")).toContain("Usage: pulse <command>");
      expect(io.stderr).toEqual([]);
    }
  });

  it("rejects an unknown command", async () => {
    const io = capture();
    expect(await runCli(["dance"], io)).toBe(2);
    expect(io.stderr.join("\n")).toContain('Unknown command "dance"');
  });

  it("rejects a bad option before touching any config", async () => {
    const io = capture();
    expect(await runCli(["status", "--nope"], io)).toBe(2);
  });

  it("reports a missing config file as an error, not a crash", async () => {
    const io = capture();
    const missing = path.join(tempDir(), "nope.json");
    expect(await runCli(["status", "--config", missing], io)).toBe(1);
    expect(io.stderr.join("\n")).toContain("Cannot read config");
  });
});

// ---------------------------------------------------------------------------

describe("pulse init", () => {
  it("creates the config from the example and materializes the schema", async () => {
    const dir = tempDir();
    const target = path.join(dir, "pulse.config.json");
    const io = capture();

    expect(await runCli(["init", "--config", target], io)).toBe(0);
    expect(fs.existsSync(target)).toBe(true);
    expect(fs.existsSync(path.join(dir, "pulse.db"))).toBe(true);
    expect(io.stdout.join("\n")).toContain(`Created ${target}`);
    expect(io.stdout.join("\n")).toContain("Next steps:");

    // The created file is a valid config.
    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { repo: { owner: string } };
    expect(parsed.repo.owner).toBeDefined();
  });

  it("writes into INIT_CWD (where npm was invoked), not the script's cwd", async () => {
    const dir = tempDir();
    process.env.INIT_CWD = dir;
    const io = capture();

    expect(await runCli(["init"], io)).toBe(0);
    const target = path.join(dir, "pulse.config.json");
    expect(fs.existsSync(target)).toBe(true);
    expect(io.stdout.join("\n")).toContain(`Created ${target}`);
    // The old behaviour wrote into the script's cwd (the workspace dir), where
    // neither the daemon nor the dashboard would ever find it.
    expect(io.stdout.join("\n")).not.toContain(path.join(process.cwd(), "pulse.config.json"));
  });

  it("still honours an explicit --config over INIT_CWD", async () => {
    const initCwd = tempDir();
    const explicit = path.join(tempDir(), "elsewhere.config.json");
    process.env.INIT_CWD = initCwd;

    expect(await runCli(["init", "--config", explicit], capture())).toBe(0);
    expect(fs.existsSync(explicit)).toBe(true);
    expect(fs.existsSync(path.join(initCwd, "pulse.config.json"))).toBe(false);
  });

  it("says so and leaves an existing config untouched", async () => {
    const dir = tempDir();
    const target = path.join(dir, "pulse.config.json");
    await runCli(["init", "--config", target], capture());
    const before = fs.readFileSync(target, "utf8");

    const io = capture();
    expect(await runCli(["init", "--config", target], io)).toBe(0);
    expect(io.stdout.join("\n")).toContain("already exists");
    expect(fs.readFileSync(target, "utf8")).toBe(before);
  });
});

// ---------------------------------------------------------------------------

describe("pulse status", () => {
  it("reports an offline daemon and no pulses on a fresh database", async () => {
    const ws = makeWorkspace();
    const io = capture();
    expect(await runCli(["status", "--config", ws.configPath], io)).toBe(0);
    const text = io.stdout.join("\n");
    expect(text).toContain("Daemon: offline (no heartbeat recorded yet)");
    expect(text).toContain("Last pulse: none yet");
    expect(text).toContain("Open tickets: 0");
    expect(text).toContain("Pending approvals: 0");
  });

  it("reports online for a fresh heartbeat and offline for a stale one", async () => {
    const ws = makeWorkspace();
    setMeta(ws.db, META_KEYS.daemonHeartbeatAt, new Date().toISOString());
    setMeta(ws.db, META_KEYS.daemonPid, "4242");
    const online = capture();
    await runCli(["status", "--config", ws.configPath], online);
    expect(online.stdout.join("\n")).toContain("Daemon: online");
    expect(online.stdout.join("\n")).toContain("pid 4242");

    setMeta(ws.db, META_KEYS.daemonHeartbeatAt, new Date(Date.now() - 10 * 60_000).toISOString());
    const offline = capture();
    await runCli(["status", "--config", ws.configPath], offline);
    expect(offline.stdout.join("\n")).toContain("Daemon: offline");
  });

  it("summarizes the last finished pulse and the pending approval count", async () => {
    const ws = makeWorkspace();
    const pulse = createPulse(ws.db, "schedule", () => "2026-08-13T10:00:00.000Z");
    finishPulse(
      ws.db,
      pulse.id,
      { status: "success", summary: "all good\nsecond line" },
      () => "2026-08-13T10:05:00.000Z",
    );
    insertAction(ws.db, {
      pulseId: pulse.id,
      type: "gh.issue.create",
      params: { title: "x", body: "", labels: [] },
      risk: "risky",
      reason: "",
      status: "pending_approval",
    });

    const io = capture();
    await runCli(["status", "--config", ws.configPath], io);
    const text = io.stdout.join("\n");
    expect(text).toContain(`Last pulse: #${pulse.id} success (schedule)`);
    expect(text).toContain("summary: all good"); // only the first line
    expect(text).not.toContain("second line");
    expect(text).toContain("Pending approvals: 1");
  });
});

// ---------------------------------------------------------------------------

describe("pulse once", () => {
  it(
    "runs a pulse through the real invoker and prints the outcome",
    async () => {
      const ws = makeWorkspace();
      process.env.MOCK_CLAUDE_MODE = "ok";
      delete process.env.MOCK_CLAUDE_REPORT;
      const io = capture();

      const code = await runCli(["once", "--config", ws.configPath], io);

      const text = io.stdout.join("\n");
      expect(code).toBe(0);
      expect(text).toContain("Pulse #1: success");
      expect(text).toContain("Summary: Mock pulse");
      expect(text).toContain("Findings: 1");
      expect(text).toContain("Open tickets now: 1");
      expect(text).toContain("executed: 1");
    },
    30_000,
  );

  it(
    "exits 1 when the model output cannot be parsed",
    async () => {
      const ws = makeWorkspace();
      process.env.MOCK_CLAUDE_MODE = "bad-json";
      delete process.env.MOCK_CLAUDE_REPORT;
      const io = capture();

      const code = await runCli(["once", "--config", ws.configPath], io);
      expect(code).toBe(1);
      expect(io.stdout.join("\n")).toContain("Pulse #1: parse_error");
      expect(io.stdout.join("\n")).toContain("Error:");
    },
    30_000,
  );

  it("exits 1 without starting anything when a pulse is already running", async () => {
    const ws = makeWorkspace();
    createPulse(ws.db, "schedule");
    const io = capture();

    const code = await runCli(["once", "--config", ws.configPath], io);
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).toContain("already running");
  });

  it(
    "guards the in-flight run with signal handlers and removes them afterwards",
    async () => {
      const ws = makeWorkspace();
      process.env.MOCK_CLAUDE_MODE = "ok";
      delete process.env.MOCK_CLAUDE_REPORT;
      const sigint = process.listenerCount("SIGINT");
      const sigterm = process.listenerCount("SIGTERM");

      // cmdOnce runs synchronously up to the invoke, so by the time runCli
      // yields the handlers are already installed (old code installed none).
      const run = runCli(["once", "--config", ws.configPath], capture());
      expect(process.listenerCount("SIGINT")).toBe(sigint + 1);
      expect(process.listenerCount("SIGTERM")).toBe(sigterm + 1);

      expect(await run).toBe(0);
      expect(process.listenerCount("SIGINT")).toBe(sigint);
      expect(process.listenerCount("SIGTERM")).toBe(sigterm);
    },
    30_000,
  );
});

describe("interrupt handling for `once`", () => {
  it("installs SIGINT/SIGTERM handlers for the duration of the run and removes them after", async () => {
    const baseSigint = process.listenerCount("SIGINT");
    const baseSigterm = process.listenerCount("SIGTERM");
    const seen: string[] = [];

    await withInterruptHandlers(
      (signal) => seen.push(signal),
      async () => {
        expect(process.listenerCount("SIGINT")).toBe(baseSigint + 1);
        expect(process.listenerCount("SIGTERM")).toBe(baseSigterm + 1);
        // Call the installed listener directly — emitting a real SIGINT would
        // also fire the test runner's own handler.
        const installed = process.listeners("SIGINT");
        (installed[installed.length - 1] as () => void)();
        await Promise.resolve();
      },
    );

    expect(seen).toEqual(["SIGINT"]);
    expect(process.listenerCount("SIGINT")).toBe(baseSigint);
    expect(process.listenerCount("SIGTERM")).toBe(baseSigterm);
  });

  it("removes the handlers even when the run rejects", async () => {
    const baseSigint = process.listenerCount("SIGINT");
    await expect(
      withInterruptHandlers(
        () => undefined,
        () => Promise.reject(new Error("boom")),
      ),
    ).rejects.toThrow("boom");
    expect(process.listenerCount("SIGINT")).toBe(baseSigint);
  });

  it("closes out the in-flight pulse row instead of orphaning it as 'running'", () => {
    const ws = makeWorkspace();
    const pulse = createPulse(ws.db, "manual");
    const io = capture();

    markPulseInterrupted(ws.db, pulse.id, "SIGINT", io);

    const row = getPulse(ws.db, pulse.id);
    expect(row?.status).toBe("error");
    expect(row?.error).toContain("interrupted by signal");
    expect(row?.finishedAt).toBeTruthy();
  });

  it("does nothing when no pulse row was created yet", () => {
    const ws = makeWorkspace();
    const io = capture();
    expect(() => markPulseInterrupted(ws.db, undefined, "SIGTERM", io)).not.toThrow();
    expect(io.stderr).toEqual([]);
  });
});

import { EventEmitter } from "node:events";
import { execFile, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { PulseReportSchema } from "@pulse/shared";
import {
  buildArgv,
  invokeClaude,
  quoteForCmdShell,
  type InvokeOptions,
  type SpawnFn,
} from "./invoke.js";

const execFileAsync = promisify(execFile);

const MOCK_CLAUDE = fileURLToPath(new URL("../../test/fixtures/mock-claude.mjs", import.meta.url));
const MOCK_GH = fileURLToPath(new URL("../../test/fixtures/mock-gh.mjs", import.meta.url));

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-invoke-test-"));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

function baseOpts(overrides: Partial<InvokeOptions> = {}): InvokeOptions {
  return {
    command: ["node", MOCK_CLAUDE],
    maxTurns: 5,
    timeoutMs: 30_000,
    allowedTools: [],
    disallowedTools: [],
    cwd: process.cwd(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// buildArgv
// ---------------------------------------------------------------------------

describe("buildArgv", () => {
  it("builds the base flags in the exact documented order", () => {
    expect(buildArgv({ maxTurns: 40, allowedTools: [] })).toEqual([
      "-p",
      "--output-format",
      "json",
      "--max-turns",
      "40",
    ]);
  });

  it("adds --model after --max-turns when set", () => {
    expect(buildArgv({ maxTurns: 3, model: "claude-opus-4", allowedTools: [] })).toEqual([
      "-p",
      "--output-format",
      "json",
      "--max-turns",
      "3",
      "--model",
      "claude-opus-4",
    ]);
  });

  it("emits one --allowedTools flag per entry, preserving order", () => {
    expect(buildArgv({ maxTurns: 3, allowedTools: ["Read", "Bash(gh:*)", "Grep"] })).toEqual([
      "-p",
      "--output-format",
      "json",
      "--max-turns",
      "3",
      "--allowedTools",
      "Read",
      "--allowedTools",
      "Bash(gh:*)",
      "--allowedTools",
      "Grep",
    ]);
  });

  it("appends extraArgs last", () => {
    expect(
      buildArgv({
        maxTurns: 2,
        model: "sonnet",
        allowedTools: ["Read"],
        disallowedTools: [],
        extraArgs: ["--verbose", "--dangerously-skip-permissions"],
      }),
    ).toEqual([
      "-p",
      "--output-format",
      "json",
      "--max-turns",
      "2",
      "--model",
      "sonnet",
      "--allowedTools",
      "Read",
      "--verbose",
      "--dangerously-skip-permissions",
    ]);
  });

  it("emits one --disallowedTools flag per entry, after the allow rules and before extraArgs", () => {
    // Deny rules beat allow rules in Claude Code: this is the last line of
    // defense against the headless session writing with real credentials.
    expect(
      buildArgv({
        maxTurns: 3,
        allowedTools: ["Bash(gh issue view:*)"],
        disallowedTools: ["Bash(gh api:*)", "Bash(gh pr merge:*)"],
        extraArgs: ["--verbose"],
      }),
    ).toEqual([
      "-p",
      "--output-format",
      "json",
      "--max-turns",
      "3",
      "--allowedTools",
      "Bash(gh issue view:*)",
      "--disallowedTools",
      "Bash(gh api:*)",
      "--disallowedTools",
      "Bash(gh pr merge:*)",
      "--verbose",
    ]);
  });

  it("emits no --disallowedTools flag when the deny list is empty", () => {
    expect(buildArgv({ maxTurns: 1, allowedTools: [], disallowedTools: [] })).not.toContain(
      "--disallowedTools",
    );
  });

  it("omits --model when model is undefined or empty", () => {
    expect(buildArgv({ maxTurns: 1, allowedTools: [] })).not.toContain("--model");
    expect(buildArgv({ maxTurns: 1, model: "", allowedTools: [] })).not.toContain("--model");
  });
});

// ---------------------------------------------------------------------------
// quoteForCmdShell
// ---------------------------------------------------------------------------

describe("quoteForCmdShell", () => {
  it("leaves plain flags untouched", () => {
    expect(quoteForCmdShell("--output-format")).toBe("--output-format");
    expect(quoteForCmdShell("json")).toBe("json");
    expect(quoteForCmdShell("Read")).toBe("Read");
  });

  it("quotes args containing spaces", () => {
    expect(quoteForCmdShell("Bash(git log:*)")).toBe('"Bash(git log:*)"');
  });

  it("quotes args containing cmd metacharacters (parens, pipes, ampersands)", () => {
    expect(quoteForCmdShell("Bash(gh:*)")).toBe('"Bash(gh:*)"');
    expect(quoteForCmdShell("a|b")).toBe('"a|b"');
    expect(quoteForCmdShell("a&b")).toBe('"a&b"');
  });

  it("escapes embedded double quotes", () => {
    expect(quoteForCmdShell('say "hi"')).toBe('"say \\"hi\\""');
  });

  it("quotes the empty string", () => {
    expect(quoteForCmdShell("")).toBe('""');
  });
});

// ---------------------------------------------------------------------------
// invokeClaude against the real mock-claude fixture (real spawns of node)
// ---------------------------------------------------------------------------

describe("invokeClaude with mock-claude fixture", () => {
  it("ok mode: returns resultText with the fenced report plus turns/cost, prompt via stdin", async () => {
    const prompt = "investigate the repo please — unicode ✓ and a\nsecond line";
    const res = await invokeClaude(prompt, baseOpts({ env: { MOCK_CLAUDE_MODE: "ok" } }));
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.resultText).toContain("```json");
    expect(res.resultText).toContain('"summary"');
    expect(res.resultText).toContain("gh.issue.comment");
    expect(res.numTurns).toBe(3);
    expect(res.costUsd).toBeCloseTo(0.0123);
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
    const raw = res.raw as Record<string, unknown>;
    expect(raw["type"]).toBe("result");
    expect(raw["subtype"]).toBe("success");
    // The fixture echoes the received prompt length — proves stdin transport.
    expect(raw["prompt_chars"]).toBe(prompt.length);
  }, 30_000);

  it("ok mode is the default when MOCK_CLAUDE_MODE is unset", async () => {
    const res = await invokeClaude("p", baseOpts());
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.resultText).toContain("```json");
  }, 30_000);

  it("ok mode: the built-in default report is a VALID PulseReport with material for downstream tests", async () => {
    const res = await invokeClaude("p", baseOpts({ env: { MOCK_CLAUDE_MODE: "ok" } }));
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    const match = /```json\n([\s\S]*?)\n```/.exec(res.resultText);
    expect(match).not.toBeNull();
    const report = PulseReportSchema.parse(JSON.parse(match![1]!));
    expect(report.summary.length).toBeGreaterThan(0);
    expect(report.findings).toHaveLength(1);
    expect(report.ticketOps[0]).toMatchObject({ op: "create" });
    expect(report.proposedActions[0]).toMatchObject({
      type: "gh.issue.comment",
      params: { number: 1 },
    });
  }, 30_000);

  it("ok mode: MOCK_CLAUDE_REPORT overrides the built-in report", async () => {
    const dir = makeTmpDir();
    const reportPath = path.join(dir, "report.json");
    fs.writeFileSync(
      reportPath,
      JSON.stringify({ summary: "custom override report ZZZ", findings: [] }),
      "utf8",
    );
    const res = await invokeClaude(
      "p",
      baseOpts({ env: { MOCK_CLAUDE_MODE: "ok", MOCK_CLAUDE_REPORT: reportPath } }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.resultText).toContain("custom override report ZZZ");
  }, 30_000);

  it("bad-json mode: still ok:true at the invoke layer (parsing is the prompt module's job)", async () => {
    const res = await invokeClaude("p", baseOpts({ env: { MOCK_CLAUDE_MODE: "bad-json" } }));
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.resultText).toContain("plain text only");
    expect(res.resultText).not.toContain("```json");
  }, 30_000);

  it("error mode: is_error envelope -> error_result including what claude said", async () => {
    const res = await invokeClaude("p", baseOpts({ env: { MOCK_CLAUDE_MODE: "error" } }));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("error_result");
    expect(res.detail).toContain("Mock failure");
    expect(res.detail).toContain("is_error=true");
    expect(res.detail).toContain("error_during_execution");
    expect((res.raw as Record<string, unknown>)["is_error"]).toBe(true);
  }, 30_000);

  it("garbage mode: non-JSON stdout -> bad_envelope", async () => {
    const res = await invokeClaude("p", baseOpts({ env: { MOCK_CLAUDE_MODE: "garbage" } }));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("bad_envelope");
    expect(res.detail).toMatch(/not JSON/);
    expect(typeof res.raw).toBe("string");
    expect(res.raw as string).toContain("definitely not json");
  }, 30_000);

  it("exit-2 mode: nonzero_exit with exit code and stderr tail in detail", async () => {
    const res = await invokeClaude("p", baseOpts({ env: { MOCK_CLAUDE_MODE: "exit-2" } }));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("nonzero_exit");
    expect(res.detail).toContain("exit code 2");
    expect(res.detail).toContain("simulated fatal CLI error");
  }, 30_000);

  it("hang mode with timeoutMs~500: resolves timeout promptly, proving the kill worked", async () => {
    const started = Date.now();
    const res = await invokeClaude(
      "p",
      baseOpts({ timeoutMs: 500, env: { MOCK_CLAUDE_MODE: "hang" } }),
    );
    const elapsed = Date.now() - started;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    expect(res.detail).toContain("500");
    expect(res.durationMs).toBeGreaterThanOrEqual(450);
    // Not remotely the fixture's 120s sleep: the process tree was killed.
    expect(elapsed).toBeLessThan(10_000);
  }, 20_000);

  it("nonexistent command -> spawn_error (node-named executable spawns shell-free everywhere)", async () => {
    const missingNode = path.join(os.tmpdir(), "pulse-definitely-missing-dir-xyz", "node");
    const res = await invokeClaude("p", baseOpts({ command: [missingNode, "whatever.mjs"] }));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("spawn_error");
    expect(res.detail).toContain("ENOENT");
  }, 30_000);

  it("nonexistent non-node command on a shell-free platform -> spawn_error", async () => {
    const res = await invokeClaude(
      "p",
      baseOpts({ command: ["pulse-no-such-cmd-xyz"], platform: "linux" }),
    );
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("spawn_error");
  }, 30_000);

  it("empty command array -> spawn_error without throwing", async () => {
    const res = await invokeClaude("p", baseOpts({ command: [] }));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("spawn_error");
    expect(res.detail).toContain("empty");
  });
});

// ---------------------------------------------------------------------------
// invokeClaude with a fake spawner (no real processes)
// ---------------------------------------------------------------------------

class FakeStream extends EventEmitter {
  destroyed = false;
  setEncoding(_enc: string): this {
    return this;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

class FakeStdin extends EventEmitter {
  data = "";
  ended = false;
  destroyed = false;
  writeThrows = false;
  write(chunk: string): boolean {
    if (this.writeThrows) throw new Error("EPIPE: broken pipe (fake)");
    this.data += chunk;
    return true;
  }
  end(): void {
    this.ended = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

class FakeChild extends EventEmitter {
  pid: number | undefined = 4242;
  stdout = new FakeStream();
  stderr = new FakeStream();
  stdin = new FakeStdin();
  killSignals: Array<string | number | undefined> = [];
  unrefCount = 0;
  kill(signal?: string | number): boolean {
    this.killSignals.push(signal);
    return true;
  }
  unref(): void {
    this.unrefCount += 1;
  }
}

interface SpawnCall {
  file: string;
  args: string[];
  options: SpawnOptions;
}

function makeFakeSpawn(children: FakeChild[]): { spawnFn: SpawnFn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  const spawnFn = ((file: string, args: readonly string[], options: SpawnOptions) => {
    calls.push({ file, args: [...args], options });
    const child = children[Math.min(calls.length - 1, children.length - 1)];
    if (!child) throw new Error("fake spawn exhausted");
    return child as unknown as ChildProcess;
  }) as SpawnFn;
  return { spawnFn, calls };
}

const SUCCESS_ENVELOPE = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "hello from fake",
  num_turns: 7,
  total_cost_usd: 0.05,
});

describe("invokeClaude with a fake spawner", () => {
  it("writes the prompt to stdin (never argv), merges env over process.env, passes cwd", async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = makeFakeSpawn([child]);
    const promise = invokeClaude("THE PROMPT ✓", {
      command: ["node", "mock.mjs"],
      maxTurns: 2,
      timeoutMs: 5_000,
      allowedTools: ["Read"],
      disallowedTools: [],
      cwd: "C:/some/repo",
      env: { PULSE_FAKE_VAR: "yes" },
      spawnFn,
      platform: "win32",
    });

    expect(child.stdin.data).toBe("THE PROMPT ✓");
    expect(child.stdin.ended).toBe(true);
    const call = calls[0]!;
    expect(call.args).not.toContain("THE PROMPT ✓");
    expect(call.args.join(" ")).not.toContain("THE PROMPT");
    expect(call.options.cwd).toBe("C:/some/repo");
    const env = call.options.env as Record<string, string | undefined>;
    expect(env["PULSE_FAKE_VAR"]).toBe("yes");
    // merged over process.env, not replacing it
    expect(Object.keys(env).length).toBeGreaterThan(1);
    // node executable -> no shell even on win32; argv stays unquoted
    expect(call.options.shell).toBe(false);
    expect(call.args).toEqual(["mock.mjs", "-p", "--output-format", "json", "--max-turns", "2", "--allowedTools", "Read"]);

    child.stdout.emit("data", SUCCESS_ENVELOPE);
    child.emit("close", 0, null);
    const res = await promise;
    expect(res).toMatchObject({ ok: true, resultText: "hello from fake", numTurns: 7, costUsd: 0.05 });
  });

  it("passes the deny list through to the spawned argv, quoted on the win32 shell path", async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["claude"],
      maxTurns: 2,
      timeoutMs: 5_000,
      allowedTools: ["Bash(gh issue view:*)"],
      disallowedTools: ["Bash(gh api:*)", "Bash(gh pr merge:*)"],
      cwd: ".",
      spawnFn,
      platform: "win32",
    });
    const args = calls[0]!.args;
    expect(args.filter((a) => a === "--disallowedTools")).toHaveLength(2);
    expect(args).toContain('"Bash(gh api:*)"');
    expect(args).toContain('"Bash(gh pr merge:*)"');
    // deny rules follow the allow rules
    expect(args.indexOf("--disallowedTools")).toBeGreaterThan(args.indexOf("--allowedTools"));
    child.stdout.emit("data", SUCCESS_ENVELOPE);
    child.emit("close", 0, null);
    await promise;
  });

  it("win32 + non-node command: shell:true and args with spaces/metachars are quoted", async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["claude"],
      maxTurns: 4,
      timeoutMs: 5_000,
      allowedTools: ["Bash(git log:*)", "Read"],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "win32",
    });
    const call = calls[0]!;
    expect(call.options.shell).toBe(true);
    expect(call.file).toBe("claude");
    expect(call.args).toContain('"Bash(git log:*)"');
    expect(call.args).toContain("Read");
    expect(call.args).not.toContain("Bash(git log:*)");
    child.stdout.emit("data", SUCCESS_ENVELOPE);
    child.emit("close", 0, null);
    await promise;
  });

  it("non-win32 platforms never use a shell, even for non-node commands", async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["claude"],
      maxTurns: 4,
      timeoutMs: 5_000,
      allowedTools: ["Bash(git log:*)"],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "linux",
    });
    const call = calls[0]!;
    expect(call.options.shell).toBe(false);
    // no quoting when spawn passes args verbatim
    expect(call.args).toContain("Bash(git log:*)");
    child.stdout.emit("data", SUCCESS_ENVELOPE);
    child.emit("close", 0, null);
    await promise;
  });

  it("timeout on win32 kills the tree via taskkill /pid <pid> /T /F", async () => {
    const child = new FakeChild();
    const killer = new FakeChild();
    const { spawnFn, calls } = makeFakeSpawn([child, killer]);
    let t = 0;
    const nowMs = (): number => {
      const v = t;
      t += 750;
      return v;
    };
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 50,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "win32",
      nowMs,
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    expect(res.durationMs).toBe(750);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.file).toBe("taskkill");
    expect(calls[1]!.args).toEqual(["/pid", "4242", "/T", "/F"]);
    expect(killer.unrefCount).toBe(1);
    // our ends of the pipes were released so nothing can hold the event loop
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
    expect(child.stdin.destroyed).toBe(true);
    expect(child.unrefCount).toBe(1);
  });

  it("timeout elsewhere kills via child.kill(SIGKILL), no taskkill spawn", async () => {
    const child = new FakeChild();
    const { spawnFn, calls } = makeFakeSpawn([child]);
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 50,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "linux",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    expect(calls).toHaveLength(1);
    expect(child.killSignals).toContain("SIGKILL");
  });

  it("win32 timeout with no pid skips taskkill and kills the child directly", async () => {
    const child = new FakeChild();
    child.pid = undefined;
    const { spawnFn, calls } = makeFakeSpawn([child]);
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 50,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "win32",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    expect(calls).toHaveLength(1); // no taskkill without a pid to name
    expect(child.killSignals).toContain("SIGKILL");
  });

  it("win32 timeout falls back to SIGKILL when spawning taskkill throws", async () => {
    const child = new FakeChild();
    let call = 0;
    const spawnFn = ((file: string) => {
      call += 1;
      if (call === 1) return child as unknown as ChildProcess;
      throw new Error(`ENOENT: ${file} not found (fake)`);
    }) as SpawnFn;
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 50,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "win32",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    expect(child.killSignals).toContain("SIGKILL");
  });

  it("an async error from the taskkill process is handled, not thrown, and degrades to SIGKILL", async () => {
    const child = new FakeChild();
    const killer = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child, killer]);
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 50,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "win32",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    // An unhandled "error" on a ChildProcess would throw out of the event loop
    // and kill the daemon; a listener must be attached.
    expect(killer.listenerCount("error")).toBe(1);
    expect(() => killer.emit("error", new Error("ENOENT: taskkill"))).not.toThrow();
    expect(child.killSignals).toContain("SIGKILL");
  });

  it("a close event after timeout does not double-settle or change the result", async () => {
    const child = new FakeChild();
    const killer = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child, killer]);
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 50,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      platform: "win32",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("timeout");
    // the killed child now reports its death — must be ignored
    child.emit("close", null, "SIGKILL");
    expect(res.kind).toBe("timeout");
  });

  it("subtype starting with error -> error_result even when is_error is false", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.stdout.emit(
      "data",
      JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: false, result: "ran out of turns" }),
    );
    child.emit("close", 0, null);
    const res = await promise;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("error_result");
    expect(res.detail).toContain("error_max_turns");
    expect(res.detail).toContain("ran out of turns");
  });

  it("envelope without a string result field -> bad_envelope", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.stdout.emit("data", JSON.stringify({ type: "result", subtype: "success", is_error: false }));
    child.emit("close", 0, null);
    const res = await promise;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("bad_envelope");
    expect(res.detail).toContain('"result"');
  });

  it("JSON scalar / array stdout -> bad_envelope", async () => {
    for (const stdout of ["42", '["not","an","envelope"]']) {
      const child = new FakeChild();
      const { spawnFn } = makeFakeSpawn([child]);
      const promise = invokeClaude("p", {
        command: ["node", "m.mjs"],
        maxTurns: 1,
        timeoutMs: 5_000,
        allowedTools: [],
        disallowedTools: [],
        cwd: ".",
        spawnFn,
      });
      child.stdout.emit("data", stdout);
      child.emit("close", 0, null);
      const res = await promise;
      expect(res.ok).toBe(false);
      if (res.ok) throw new Error("unreachable");
      expect(res.kind).toBe("bad_envelope");
    }
  });

  it("empty stdout with exit 0 -> bad_envelope", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.emit("close", 0, null);
    const res = await promise;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("bad_envelope");
    expect(res.detail).toContain("empty");
  });

  it("stdout split across many chunks is reassembled before parsing", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    for (let i = 0; i < SUCCESS_ENVELOPE.length; i += 7) {
      child.stdout.emit("data", SUCCESS_ENVELOPE.slice(i, i + 7));
    }
    child.emit("close", 0, null);
    const res = await promise;
    expect(res).toMatchObject({ ok: true, resultText: "hello from fake" });
  });

  it("death by signal (code null) -> nonzero_exit naming the signal", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.emit("close", null, "SIGSEGV");
    const res = await promise;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("nonzero_exit");
    expect(res.detail).toContain("SIGSEGV");
  });

  it("nonzero exit includes stderr and stdout tails in the detail", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.stderr.emit("data", "fatal: credentials missing\n");
    child.stdout.emit("data", "partial output");
    child.emit("close", 3, null);
    const res = await promise;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("nonzero_exit");
    expect(res.detail).toContain("exit code 3");
    expect(res.detail).toContain("fatal: credentials missing");
    expect(res.detail).toContain("partial output");
  });

  it("a throwing stdin.write does not reject; the exit outcome wins", async () => {
    const child = new FakeChild();
    child.stdin.writeThrows = true;
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.stderr.emit("data", "boom");
    child.emit("close", 2, null);
    const res = await promise;
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("nonzero_exit");
    expect(res.detail).toContain("boom");
  });

  it("an async stdin error event does not reject either", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.stdin.emit("error", new Error("EPIPE"));
    child.stdout.emit("data", SUCCESS_ENVELOPE);
    child.emit("close", 0, null);
    const res = await promise;
    expect(res.ok).toBe(true);
  });

  it("a synchronously-throwing spawn -> spawn_error", async () => {
    const spawnFn = (() => {
      throw new Error("EPERM: operation not permitted (fake)");
    }) as unknown as SpawnFn;
    const res = await invokeClaude("p", {
      command: ["claude"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.kind).toBe("spawn_error");
    expect(res.detail).toContain("EPERM");
  });

  it("measures durationMs with the injected clock on the success path", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const times = [100, 350];
    const nowMs = (): number => times.shift() ?? 350;
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 60_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
      nowMs,
    });
    child.stdout.emit("data", SUCCESS_ENVELOPE);
    child.emit("close", 0, null);
    const res = await promise;
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.durationMs).toBe(250);
  });

  it("omits numTurns/costUsd when the envelope lacks them", async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn([child]);
    const promise = invokeClaude("p", {
      command: ["node", "m.mjs"],
      maxTurns: 1,
      timeoutMs: 5_000,
      allowedTools: [],
      disallowedTools: [],
      cwd: ".",
      spawnFn,
    });
    child.stdout.emit(
      "data",
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "bare" }),
    );
    child.emit("close", 0, null);
    const res = await promise;
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.numTurns).toBeUndefined();
    expect(res.costUsd).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// mock-gh fixture contract (spawned directly with node)
// ---------------------------------------------------------------------------

describe("mock-gh fixture", () => {
  it("logs argv as a JSON line when MOCK_GH_LOG is set and prints an issue URL", async () => {
    const dir = makeTmpDir();
    const logPath = path.join(dir, "gh.log");
    const args = ["issue", "comment", "1", "-R", "o/r", "--body", "hi there"];
    const { stdout } = await execFileAsync(process.execPath, [MOCK_GH, ...args], {
      env: { ...process.env, MOCK_GH_LOG: logPath },
    });
    expect(stdout.trim()).toBe("https://github.com/OWNER/REPO/issues/1");
    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual(args);
  }, 30_000);

  it("appends one line per invocation", async () => {
    const dir = makeTmpDir();
    const logPath = path.join(dir, "gh.log");
    const env = { ...process.env, MOCK_GH_LOG: logPath };
    await execFileAsync(process.execPath, [MOCK_GH, "first"], { env });
    await execFileAsync(process.execPath, [MOCK_GH, "second", "call"], { env });
    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toEqual([["first"], ["second", "call"]]);
  }, 30_000);

  it("MOCK_GH_FAIL=1 exits 1 with stderr text but still logs argv", async () => {
    const dir = makeTmpDir();
    const logPath = path.join(dir, "gh.log");
    let code = 0;
    let stderr = "";
    try {
      await execFileAsync(process.execPath, [MOCK_GH, "pr", "close", "9"], {
        env: { ...process.env, MOCK_GH_LOG: logPath, MOCK_GH_FAIL: "1" },
      });
    } catch (err) {
      const e = err as { code?: number; stderr?: string };
      code = e.code ?? -1;
      stderr = e.stderr ?? "";
    }
    expect(code).toBe(1);
    expect(stderr).toContain("simulated gh failure");
    expect(fs.readFileSync(logPath, "utf8").trim()).toBe(JSON.stringify(["pr", "close", "9"]));
  }, 30_000);

  it("works without MOCK_GH_LOG set", async () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv["MOCK_GH_LOG"];
    delete cleanEnv["MOCK_GH_FAIL"];
    const { stdout } = await execFileAsync(process.execPath, [MOCK_GH, "issue", "list"], {
      env: cleanEnv,
    });
    expect(stdout).toContain("https://github.com/OWNER/REPO/issues/1");
  }, 30_000);
});

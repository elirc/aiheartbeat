import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseConfig, type LoadedConfig, type PulseReport } from "@pulse/shared";
import { closeDb, openDb } from "@pulse/shared/db";
import type { GhResult, GhRunner } from "../actions/gh.js";
import type { InvokeOptions, InvokeResult, invokeClaude } from "../claude/invoke.js";

// Shared scaffolding for the runner/daemon/CLI tests: a throwaway workspace
// (config + playbooks + SQLite file) plus recording test doubles for gh and
// the claude invoker. Nothing here ever touches the real binaries.

export const MOCK_CLAUDE = fileURLToPath(
  new URL("../../test/fixtures/mock-claude.mjs", import.meta.url),
);
export const MOCK_GH = fileURLToPath(new URL("../../test/fixtures/mock-gh.mjs", import.meta.url));

export interface Workspace {
  dir: string;
  configPath: string;
  config: LoadedConfig;
  db: DatabaseSync;
  playbooksDir: string;
  cleanup: () => void;
}

type Json = Record<string, unknown>;

function isPlainObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One-level-recursive merge, enough for the nested config sections. */
function mergeDeep(base: Json, override: Json): Json {
  const out: Json = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const existing = out[key];
    out[key] = isPlainObject(existing) && isPlainObject(value) ? mergeDeep(existing, value) : value;
  }
  return out;
}

export interface WorkspaceOptions {
  /** Deep-merged over the base config JSON before parsing. */
  config?: Json;
  /** Playbook files to write (filename -> content). Default: one small file. */
  playbooks?: Record<string, string>;
  /** Skip creating the playbooks directory entirely. */
  noPlaybooksDir?: boolean;
}

const registry: Workspace[] = [];

export function makeWorkspace(options: WorkspaceOptions = {}): Workspace {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-runner-test-"));
  const playbooksDir = path.join(dir, "playbooks");
  fs.mkdirSync(path.join(dir, "target-repo"), { recursive: true });

  if (!options.noPlaybooksDir) {
    fs.mkdirSync(playbooksDir, { recursive: true });
    const files = options.playbooks ?? {
      "01-triage.md": "# Triage\n\nLook at open issues first.\n",
    };
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(playbooksDir, name), content);
    }
  }

  const base: Json = {
    repo: { owner: "octo", name: "demo", path: "./target-repo" },
    schedule: { cron: "0 * * * *", runOnStart: false, catchUp: false },
    claude: { command: ["node", MOCK_CLAUDE], maxTurns: 3, timeoutMs: 30_000, allowedTools: [] },
    gh: { command: ["node", MOCK_GH] },
    db: { path: "./pulse.db" },
    playbooksDir: "./playbooks",
  };
  const json = mergeDeep(base, options.config ?? {});
  const configPath = path.join(dir, "pulse.config.json");
  fs.writeFileSync(configPath, JSON.stringify(json, null, 2));

  const config = parseConfig(json, configPath);
  const workspace: Workspace = {
    dir,
    configPath,
    config,
    db: openDb(config.dbPath),
    playbooksDir,
    cleanup: () => {
      try {
        closeDb(workspace.db);
      } catch {
        /* already closed */
      }
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* windows file locks — best effort */
      }
    },
  };
  registry.push(workspace);
  return workspace;
}

/** Clean up every workspace made in this file (call from afterEach/afterAll). */
export function cleanupWorkspaces(): void {
  while (registry.length > 0) {
    registry.pop()?.cleanup();
  }
}

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

export interface RecordingGh {
  calls: string[][];
  gh: GhRunner;
}

/** A GhRunner that records every argv and returns a canned result. */
export function recordingGh(
  respond?: Partial<GhResult> | ((args: string[]) => Partial<GhResult>),
): RecordingGh {
  const calls: string[][] = [];
  const gh: GhRunner = async (args) => {
    calls.push([...args]);
    const partial = typeof respond === "function" ? respond(args) : (respond ?? {});
    return { stdout: "", stderr: "", code: 0, ...partial };
  };
  return { calls, gh };
}

export interface RecordingInvoke {
  prompts: string[];
  options: InvokeOptions[];
  invoke: typeof invokeClaude;
}

/** Wrap an arbitrary InvokeResult (or thrower) as a recording fake invoker. */
export function fakeInvoke(
  respond: InvokeResult | ((prompt: string) => InvokeResult | Promise<InvokeResult>),
  opts: { delayMs?: number } = {},
): RecordingInvoke {
  const prompts: string[] = [];
  const options: InvokeOptions[] = [];
  const invoke: typeof invokeClaude = async (prompt, invokeOptions) => {
    prompts.push(prompt);
    options.push(invokeOptions);
    if (opts.delayMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    }
    return typeof respond === "function" ? respond(prompt) : respond;
  };
  return { prompts, options, invoke };
}

/** A successful InvokeResult whose result text fences the given report. */
export function reportResult(
  report: PulseReport | Record<string, unknown>,
  extra: Partial<Extract<InvokeResult, { ok: true }>> = {},
): InvokeResult {
  return {
    ok: true,
    resultText: `Here you go:\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`,
    durationMs: 1234,
    numTurns: 3,
    costUsd: 0.0123,
    raw: { type: "result" },
    ...extra,
  };
}

/** Poll `predicate` until it is true (or fail after `timeoutMs`). */
export async function waitFor(
  predicate: () => boolean,
  message = "condition",
  timeoutMs = 5_000,
  stepMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`waitFor timed out waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

/** Deterministic ISO clock: advances by `stepMs` on every call. */
export function isoClockFrom(startIso: string, stepMs = 1000): () => string {
  let t = Date.parse(startIso);
  return () => {
    const value = new Date(t).toISOString();
    t += stepMs;
    return value;
  };
}

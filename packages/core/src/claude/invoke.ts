import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import path from "node:path";

// Claude Code headless invoker (claude module — see DESIGN.md).
//
// Spawns `opts.command` as headless Claude Code (`claude -p --output-format
// json ...`), writes the prompt over STDIN (never argv — Windows command lines
// are length-limited), collects stdout/stderr, and maps the outcome onto the
// InvokeResult union. Every external effect (spawn, clock, platform, process
// kill) is injectable with a production default so tests never need the real
// `claude` binary or real time.

/** Minimal spawn signature so tests can inject a fake spawner. */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface InvokeOptions {
  /** e.g. ["claude"] or ["node", ".../mock-claude.mjs"]. */
  command: string[];
  model?: string;
  maxTurns: number;
  timeoutMs: number;
  allowedTools: string[];
  /**
   * Tools the headless session may never use, whatever allowedTools says —
   * deny rules beat allow rules in Claude Code. Required so no caller can
   * silently drop the write-verb deny list.
   */
  disallowedTools: string[];
  extraArgs?: string[];
  /** Working directory for the subprocess (the target repo clone). */
  cwd: string;
  /** Extra environment variables, merged over process.env. */
  env?: Record<string, string>;

  // ---- test injection points; all have production defaults ----
  /** Spawner override. Default: node:child_process spawn. */
  spawnFn?: SpawnFn;
  /** Millisecond clock used to measure durationMs. Default: Date.now. */
  nowMs?: () => number;
  /** Platform override for shell/kill decisions. Default: process.platform. */
  platform?: NodeJS.Platform;
  /** Process-tree killer override. Default: taskkill /T /F on win32, SIGKILL elsewhere. */
  killTree?: (child: ChildProcess) => void;
}

export type InvokeResult =
  | {
      ok: true;
      resultText: string;
      durationMs: number;
      numTurns?: number;
      costUsd?: number;
      raw: unknown;
    }
  | {
      ok: false;
      kind: "spawn_error" | "timeout" | "nonzero_exit" | "bad_envelope" | "error_result";
      detail: string;
      durationMs: number;
      raw?: unknown;
    };

/**
 * Builds the fixed flag list passed to the claude CLI. The prompt is NOT part
 * of argv — it always travels over stdin.
 */
export function buildArgv(
  opts: Pick<InvokeOptions, "model" | "maxTurns" | "allowedTools" | "extraArgs"> & {
    disallowedTools?: string[];
  },
): string[] {
  const argv = ["-p", "--output-format", "json", "--max-turns", String(opts.maxTurns)];
  if (opts.model !== undefined && opts.model !== "") {
    argv.push("--model", opts.model);
  }
  for (const tool of opts.allowedTools) {
    argv.push("--allowedTools", tool);
  }
  // Deny rules come after the allow rules and before extraArgs; in Claude Code
  // a deny rule wins over any allow rule, so this is the last line of defense
  // against the headless session performing a write with real credentials.
  for (const tool of opts.disallowedTools ?? []) {
    argv.push("--disallowedTools", tool);
  }
  if (opts.extraArgs) {
    argv.push(...opts.extraArgs);
  }
  return argv;
}

/** True when the executable is node itself (then no cmd.exe shim is needed). */
function isNodeExecutable(exe: string): boolean {
  const base = path.basename(exe).toLowerCase();
  return base === "node" || base === "node.exe";
}

/**
 * Quotes a single argument for a win32 `shell: true` spawn (cmd.exe). Node
 * joins file+args with spaces verbatim in that mode, so anything containing
 * whitespace or cmd metacharacters must be wrapped in double quotes. Args here
 * are fixed flags and tool patterns (e.g. `Bash(git log:*)`), never
 * user-controlled text — the prompt goes over stdin.
 */
export function quoteForCmdShell(arg: string): string {
  if (arg === "") return '""';
  if (!/[\s"^&|<>()!]/.test(arg)) return arg;
  return '"' + arg.replace(/"/g, '\\"') + '"';
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Last `max` characters, trimmed — for stderr/stdout excerpts in details. */
function tail(text: string, max = 2000): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `…${trimmed.slice(-max)}`;
}

/**
 * Interprets the collected stdout of a zero-exit claude process as the
 * headless JSON envelope
 * `{type:"result", subtype, is_error, result, num_turns, total_cost_usd, ...}`.
 */
function interpretEnvelope(stdout: string, durationMs: number): InvokeResult {
  const text = stdout.trim();
  if (text === "") {
    return {
      ok: false,
      kind: "bad_envelope",
      detail: "stdout was empty (expected a JSON result envelope)",
      durationMs,
      raw: stdout,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      kind: "bad_envelope",
      detail: `stdout is not JSON (${errMessage(err)}); stdout tail: ${tail(text, 400)}`,
      durationMs,
      raw: stdout,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      kind: "bad_envelope",
      detail: `stdout JSON is ${Array.isArray(parsed) ? "an array" : typeof parsed}, expected a result envelope object`,
      durationMs,
      raw: parsed,
    };
  }
  const envelope = parsed as Record<string, unknown>;
  const subtype = typeof envelope["subtype"] === "string" ? envelope["subtype"] : undefined;
  const subtypeSignalsError = subtype !== undefined && subtype.toLowerCase().startsWith("error");
  if (envelope["is_error"] === true || subtypeSignalsError) {
    const result = envelope["result"];
    const said = typeof result === "string" ? result : JSON.stringify(result ?? null);
    return {
      ok: false,
      kind: "error_result",
      detail:
        `claude reported an error (is_error=${String(envelope["is_error"] === true)}, ` +
        `subtype=${subtype ?? "<none>"}): ${tail(said, 1000)}`,
      durationMs,
      raw: parsed,
    };
  }
  if (typeof envelope["result"] !== "string") {
    return {
      ok: false,
      kind: "bad_envelope",
      detail: `envelope has no string "result" field (keys: ${Object.keys(envelope).join(", ") || "<none>"})`,
      durationMs,
      raw: parsed,
    };
  }
  const numTurns = typeof envelope["num_turns"] === "number" ? envelope["num_turns"] : undefined;
  const costUsd =
    typeof envelope["total_cost_usd"] === "number" ? envelope["total_cost_usd"] : undefined;
  return {
    ok: true,
    resultText: envelope["result"],
    durationMs,
    ...(numTurns !== undefined ? { numTurns } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    raw: parsed,
  };
}

export function invokeClaude(prompt: string, opts: InvokeOptions): Promise<InvokeResult> {
  const spawnFn: SpawnFn = opts.spawnFn ?? (nodeSpawn as SpawnFn);
  const now = opts.nowMs ?? Date.now;
  const platform = opts.platform ?? process.platform;
  const start = now();
  const dur = (): number => Math.max(0, now() - start);

  const [exe, ...leading] = opts.command;
  if (exe === undefined || exe === "") {
    return Promise.resolve({
      ok: false,
      kind: "spawn_error",
      detail: "opts.command is empty — nothing to spawn",
      durationMs: dur(),
    });
  }

  // win32: the claude CLI is a .cmd shim, which needs cmd.exe (shell: true) —
  // but never for node itself (used by tests/fixtures). When shell-spawning,
  // Node joins args verbatim, so quote anything containing spaces/metachars.
  const useShell = platform === "win32" && !isNodeExecutable(exe);
  const rawArgs = [...leading, ...buildArgv(opts)];
  const file = useShell ? quoteForCmdShell(exe) : exe;
  const args = useShell ? rawArgs.map(quoteForCmdShell) : rawArgs;

  const spawnOptions: SpawnOptions = {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    shell: useShell,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  };

  const killTree =
    opts.killTree ??
    ((child: ChildProcess): void => {
      const directKill = (): void => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      };
      // On win32 a shell-spawned .cmd shim has grandchildren; only taskkill /T
      // reaches them. Without a pid there is no tree to name, so fall straight
      // back to the direct kill.
      if (platform !== "win32" || child.pid === undefined) {
        directKill();
        return;
      }
      let killer: ChildProcess;
      try {
        killer = spawnFn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        directKill();
        return;
      }
      // A spawn failure here arrives asynchronously; an unhandled "error" event
      // on a ChildProcess would throw out of the event loop and take the daemon
      // down, so always listen and degrade to the direct kill.
      killer.on("error", directKill);
      killer.unref();
    });

  let child: ChildProcess;
  try {
    child = spawnFn(file, args, spawnOptions);
  } catch (err) {
    return Promise.resolve({
      ok: false,
      kind: "spawn_error",
      detail: `spawn threw: ${errMessage(err)}`,
      durationMs: dur(),
    });
  }

  return new Promise<InvokeResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let stdout = "";
    let stderr = "";

    const settle = (result: InvokeResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      // Release our ends of the stdio pipes and drop the process handle so a
      // stubborn child can never keep the event loop (or a test run) alive.
      // (child.kill() is invoked by the runtime's own subprocess GC once we
      // drop the last reference below, so an explicit killTree() call here
      // was redundant with the unref() a few lines down.)
      try {
        child.stdout?.destroy();
      } catch {
        /* ignore */
      }
      try {
        child.stderr?.destroy();
      } catch {
        /* ignore */
      }
      try {
        child.stdin?.destroy();
      } catch {
        /* ignore */
      }
      try {
        child.unref();
      } catch {
        /* ignore */
      }
      settle({
        ok: false,
        kind: "timeout",
        detail: `claude did not finish within ${opts.timeoutMs}ms; process tree killed`,
        durationMs: dur(),
      });
    }, opts.timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      settle({
        ok: false,
        kind: "spawn_error",
        detail: `spawn failed: ${errMessage(err)}`,
        durationMs: dur(),
      });
    });

    // "close" (not "exit") so the stdio streams are fully flushed first.
    child.on("close", (code, signal) => {
      if (settled) return;
      const durationMs = dur();
      if (code !== 0) {
        const parts = [
          code === null ? `killed by signal ${signal ?? "unknown"}` : `exit code ${code}`,
        ];
        if (stderr.trim() !== "") parts.push(`stderr tail: ${tail(stderr)}`);
        if (stdout.trim() !== "") parts.push(`stdout tail: ${tail(stdout, 500)}`);
        settle({ ok: false, kind: "nonzero_exit", detail: parts.join("; "), durationMs });
        return;
      }
      settle(interpretEnvelope(stdout, durationMs));
    });

    // The prompt ALWAYS travels over stdin — argv would hit Windows
    // command-line length limits. Swallow EPIPE-style errors: a child that
    // dies before reading stdin produces a better diagnostic via its exit.
    child.stdin?.on("error", () => {
      /* surfaced via exit code instead */
    });
    try {
      child.stdin?.write(prompt);
      child.stdin?.end();
    } catch {
      /* surfaced via exit code instead */
    }
  });
}

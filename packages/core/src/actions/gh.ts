import { execFile, type ExecFileException } from "node:child_process";

// gh runner — the single choke point through which every GitHub side effect
// flows. execFile semantics with an args ARRAY, never a shell string: nothing
// the model proposes is ever interpolated into a command line. gh.exe and
// node.exe are real executables, so shell-less spawning works on win32 too.

export interface GhResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type GhRunner = (args: string[]) => Promise<GhResult>;

/** Default per-invocation timeout for gh calls. */
export const DEFAULT_GH_TIMEOUT_MS = 60_000;

const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * Build a GhRunner from a command prefix, e.g. ["gh"] in production or
 * ["node", "test/fixtures/mock-gh.mjs"] in tests. The runner appends the
 * per-call args to the prefix and spawns WITHOUT a shell.
 *
 * - exit 0            → resolves { stdout, stderr, code: 0 }
 * - non-zero exit     → RESOLVES with that code (callers decide what failure means)
 * - timeout expiry    → child is killed; resolves with code -1 and a note in stderr
 * - spawn failure     → rejects (ENOENT/EACCES: binary missing/not runnable)
 */
export function makeGhRunner(command: string[], opts?: { timeoutMs?: number }): GhRunner {
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.some((part) => typeof part !== "string" || part.length === 0)
  ) {
    throw new Error(
      'makeGhRunner: command must be a non-empty array of strings, e.g. ["gh"] or ["node", "mock-gh.mjs"]',
    );
  }
  const exe = command[0] as string;
  const leadingArgs = command.slice(1);
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_GH_TIMEOUT_MS;

  return (args: string[]) =>
    new Promise<GhResult>((resolve, reject) => {
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;

      const child = execFile(
        exe,
        [...leadingArgs, ...args],
        {
          shell: false,
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: MAX_BUFFER_BYTES,
        },
        (err: ExecFileException | null, stdout: string, stderr: string) => {
          if (timer !== undefined) clearTimeout(timer);

          if (timedOut) {
            const note = `gh runner: killed after timeout of ${timeoutMs}ms`;
            resolve({
              stdout,
              stderr: stderr.length > 0 ? `${stderr}\n${note}` : note,
              code: -1,
            });
            return;
          }
          if (!err) {
            resolve({ stdout, stderr, code: 0 });
            return;
          }
          // Process ran but exited non-zero: resolve with the exit code.
          if (typeof err.code === "number") {
            resolve({ stdout, stderr, code: err.code });
            return;
          }
          // Killed by a signal we did not send (no numeric exit code).
          if (err.signal) {
            const note = `gh runner: process killed by signal ${String(err.signal)}`;
            resolve({
              stdout,
              stderr: stderr.length > 0 ? `${stderr}\n${note}` : note,
              code: -1,
            });
            return;
          }
          // Spawn failure (ENOENT, EACCES, ...) or other pre-exec error: throw.
          reject(err);
        },
      );

      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, timeoutMs);
    });
}

import { describe, expect, it } from "vitest";
import { DEFAULT_GH_TIMEOUT_MS, makeGhRunner, type GhRunner } from "./gh.js";

// These tests spawn real `node -e` one-liners (never a real gh) to prove the
// runner's execFile semantics: argv fidelity without a shell, exit-code
// resolution, spawn-failure rejection, and timeout kill behavior.

const NODE = process.execPath;

/**
 * Spawning node costs ~1s on a loaded Windows box; vitest's 5s default is tight
 * when several test files run in parallel, so every spawning test gets headroom.
 */
const SPAWN_TIMEOUT = 20_000;

/**
 * Runner whose child echoes its received argv (after -e script) as JSON on stdout.
 * NOTE: the first per-call arg must NOT start with "-" — with `-e` there is no
 * script file, so node keeps parsing leading dashed args as ITS OWN options
 * (`node -e ... --body x` exits 9, "bad option"). Real gh argv always starts
 * with a subcommand, so this constraint never bites production callers.
 */
function makeEchoRunner(opts?: { timeoutMs?: number }, extraLeading: string[] = []): GhRunner {
  return makeGhRunner(
    [NODE, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", ...extraLeading],
    opts,
  );
}

describe("makeGhRunner argument validation", () => {
  it("throws synchronously on an empty command array", () => {
    expect(() => makeGhRunner([])).toThrow(/non-empty array/);
  });

  it("throws synchronously on a command containing empty strings", () => {
    expect(() => makeGhRunner([NODE, ""])).toThrow(/non-empty array/);
  });
});

describe("makeGhRunner success path", () => {
  it(
    "resolves with code 0 and captured stdout",
    async () => {
      const run = makeGhRunner([NODE, "-e", "console.log('hi from child')"]);
      const res = await run([]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("hi from child");
      expect(res.stderr).toBe("");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "passes per-call args verbatim after the command prefix",
    async () => {
      const run = makeEchoRunner();
      const args = ["issue", "comment", "12", "-R", "octo/demo", "--body", "hello world"];
      const res = await run(args);
      expect(res.code).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual(args);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "keeps leading args from the command prefix ahead of per-call args",
    async () => {
      const run = makeEchoRunner(undefined, ["lead1", "lead2"]);
      const res = await run(["tail1"]);
      expect(JSON.parse(res.stdout)).toEqual(["lead1", "lead2", "tail1"]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "does not mangle shell metacharacters, quotes, or multiline bodies (no shell)",
    async () => {
      const run = makeEchoRunner();
      const nasty = [
        "a b  c",
        'he said "hi there"',
        "%PATH%",
        "$HOME and $(whoami)",
        "semi;colon && pipe | redirect > out",
        "back\\slash and trailing\\",
        "body line one\nbody line two",
        "", // empty arg must survive too
      ];
      const res = await run(nasty);
      expect(res.code).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual(nasty);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "captures stdout and stderr independently",
    async () => {
      const run = makeGhRunner([
        NODE,
        "-e",
        "process.stdout.write('to-out'); process.stderr.write('to-err');",
      ]);
      const res = await run([]);
      expect(res.code).toBe(0);
      expect(res.stdout).toBe("to-out");
      expect(res.stderr).toBe("to-err");
    },
    SPAWN_TIMEOUT,
  );
});

describe("makeGhRunner reuse and isolation", () => {
  it(
    "does not mutate the caller's args array",
    async () => {
      const run = makeEchoRunner();
      const args = ["issue", "comment", "1"];
      const snapshot = [...args];
      await run(args);
      expect(args).toEqual(snapshot);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "is reusable: a second call does not inherit the first call's args",
    async () => {
      const run = makeEchoRunner();
      const first = await run(["one"]);
      const second = await run(["two"]);
      expect(JSON.parse(first.stdout)).toEqual(["one"]);
      expect(JSON.parse(second.stdout)).toEqual(["two"]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "handles concurrent invocations without cross-talk",
    async () => {
      const run = makeEchoRunner();
      const results = await Promise.all([run(["a"]), run(["b"])]);
      expect(results.map((r) => JSON.parse(r.stdout))).toEqual([["a"], ["b"]]);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "passes a large multi-KB argument through intact (no shell, no truncation)",
    async () => {
      const run = makeEchoRunner();
      const big = "y".repeat(8_000);
      const res = await run(["issue", "comment", "--body", big]);
      expect(res.code).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual(["issue", "comment", "--body", big]);
    },
    SPAWN_TIMEOUT,
  );
});

describe("makeGhRunner non-zero exit", () => {
  it(
    "RESOLVES (not rejects) with the exit code and stderr",
    async () => {
      const run = makeGhRunner([
        NODE,
        "-e",
        "console.error('boom: not found'); process.exitCode = 3;",
      ]);
      const res = await run([]);
      expect(res.code).toBe(3);
      expect(res.stderr).toContain("boom: not found");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "still captures stdout produced before a failing exit",
    async () => {
      const run = makeGhRunner([
        NODE,
        "-e",
        "console.log('partial output'); console.error('then failed'); process.exitCode = 1;",
      ]);
      const res = await run([]);
      expect(res.code).toBe(1);
      expect(res.stdout).toContain("partial output");
      expect(res.stderr).toContain("then failed");
    },
    SPAWN_TIMEOUT,
  );
});

describe("makeGhRunner spawn failure", () => {
  it(
    "rejects when the binary does not exist (ENOENT)",
    async () => {
      const run = makeGhRunner(["pulse-test-no-such-binary-xyz"]);
      await expect(run(["--version"])).rejects.toThrow(/ENOENT/);
    },
    SPAWN_TIMEOUT,
  );
});

describe("makeGhRunner timeout", () => {
  it(
    "kills a hung process, resolves with code -1 and a timeout note in stderr",
    async () => {
      const run = makeGhRunner([NODE, "-e", "setTimeout(() => {}, 120000)"], { timeoutMs: 300 });
      const started = Date.now();
      const res = await run([]);
      const elapsed = Date.now() - started;
      expect(res.code).toBe(-1);
      expect(res.stderr).toMatch(/timeout of 300ms/);
      expect(elapsed).toBeLessThan(15_000); // killed promptly, nowhere near 120s
    },
    SPAWN_TIMEOUT,
  );

  it(
    "preserves output produced before the timeout and appends the note to stderr",
    async () => {
      const run = makeGhRunner(
        [
          NODE,
          "-e",
          "console.log('got this far'); console.error('warn line'); setTimeout(() => {}, 120000)",
        ],
        { timeoutMs: 3_000 }, // generous: child node must boot + flush before the kill
      );
      const res = await run([]);
      expect(res.code).toBe(-1);
      expect(res.stdout).toContain("got this far");
      expect(res.stderr).toContain("warn line");
      expect(res.stderr).toMatch(/timeout of 3000ms/);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "does not time out fast commands (default 60s timeout applies)",
    async () => {
      expect(DEFAULT_GH_TIMEOUT_MS).toBe(60_000);
      const run = makeGhRunner([NODE, "-e", "console.log('quick')"]); // no opts → default timeout
      const res = await run([]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("quick");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "leaves no pending timer that could keep the process alive after a fast success",
    async () => {
      // A leaked 60s timer would make vitest hang at teardown; a clean run proves
      // the runner clears its timer on the normal completion path.
      const run = makeGhRunner([NODE, "-e", "console.log('done')"], { timeoutMs: 60_000 });
      const res = await run([]);
      expect(res.code).toBe(0);
    },
    SPAWN_TIMEOUT,
  );
});

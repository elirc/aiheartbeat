// Mock of the GitHub `gh` CLI for tests and scripts/smoke.mjs.
//
// - When env MOCK_GH_LOG is set, appends JSON.stringify(process.argv.slice(2))
//   plus a newline to that file, so tests can assert exactly which gh
//   invocations happened (and in what order).
// - Prints a plausible success (an issue URL) to stdout and exits 0.
// - MOCK_GH_FAIL=1 -> exits 1 with text on stderr (the argv is still logged,
//   so failure tests can assert the attempt was made).

import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);

const logPath = process.env.MOCK_GH_LOG;
if (logPath) {
  appendFileSync(logPath, JSON.stringify(args) + "\n");
}

if (process.env.MOCK_GH_FAIL === "1") {
  process.stderr.write("mock-gh: simulated gh failure (MOCK_GH_FAIL=1)\n");
  process.exitCode = 1;
} else {
  process.stdout.write("https://github.com/OWNER/REPO/issues/1\n");
}

import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  CONFIG_FILENAME,
  DAEMON_STALE_MS,
  META_KEYS,
  OPEN_TICKET_STATUSES,
  loadConfig,
  type LoadedConfig,
  type PulseTrigger,
} from "@pulse/shared";
import {
  closeDb,
  countActions,
  countTickets,
  finishPulse,
  getLastFinishedPulse,
  getMeta,
  getPulse,
  listActions,
  listFindings,
  openDb,
} from "@pulse/shared/db";
import { makeGhRunner } from "./actions/gh.js";
import { invokeClaude } from "./claude/invoke.js";
import { startDaemon } from "./daemon.js";
import { runPulse, type RunnerDeps } from "./pulse/runner.js";

// pulse CLI: start | once | status | init  (+ --config <path>)
// Run as `tsx src/cli.ts <command>` (see the root package.json scripts).

const EXAMPLE_FILENAME = "pulse.config.example.json";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

const defaultIo: CliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

export interface ParsedArgs {
  command: string | undefined;
  configPath: string | undefined;
  trigger: PulseTrigger;
  error: string | undefined;
}

const TRIGGERS: readonly string[] = ["manual", "schedule", "startup"];

/** `--help` / `-h` are normalized to this word command by parseArgs. */
const HELP_COMMAND = "help";

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: undefined,
    configPath: undefined,
    trigger: "manual",
    error: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--config" || arg === "-c") {
      const value = argv[++i];
      if (value === undefined) return { ...parsed, error: "--config requires a path" };
      parsed.configPath = value;
    } else if (arg.startsWith("--config=")) {
      parsed.configPath = arg.slice("--config=".length);
    } else if (arg === "--trigger") {
      const value = argv[++i];
      if (value === undefined || !TRIGGERS.includes(value)) {
        return { ...parsed, error: `--trigger must be one of ${TRIGGERS.join(" | ")}` };
      }
      parsed.trigger = value as PulseTrigger;
    } else if (arg === "--help" || arg === "-h") {
      // Must precede the generic dash branch, or `pulse --help` would be an
      // "Unknown option" (exit 2) instead of the usage text (exit 0).
      return { ...parsed, command: HELP_COMMAND };
    } else if (arg.startsWith("-")) {
      return { ...parsed, error: `Unknown option "${arg}"` };
    } else if (parsed.command === undefined) {
      parsed.command = arg;
    } else {
      return { ...parsed, error: `Unexpected argument "${arg}"` };
    }
  }
  return parsed;
}

const USAGE = [
  "pulse — local agentic loop orchestrator",
  "",
  "Usage: pulse <command> [--config <path>]",
  "",
  "Commands:",
  "  init      create pulse.config.json (from the example) and the SQLite schema",
  "  once      run a single pulse now and print the outcome",
  "  start     run the daemon (cron schedule + manual requests + approvals)",
  "  status    show daemon heartbeat, last pulse, open tickets, pending approvals",
  "  help      print this usage (same as --help / -h)",
  "",
  "Options:",
  "  --config <path>   path to pulse.config.json (default: PULSE_CONFIG, else",
  "                    the nearest pulse.config.json searching upward from cwd)",
  "  --trigger <t>     `once` only: manual | schedule | startup (default manual)",
  "  -h, --help        print this usage and exit 0",
].join("\n");

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Entry point. Returns the process exit code; never throws for user errors. */
export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const args = parseArgs(argv);
  if (args.error) {
    io.err(args.error);
    io.err("");
    io.err(USAGE);
    return 2;
  }
  if (args.command === undefined || args.command === HELP_COMMAND) {
    io.out(USAGE);
    return args.command === undefined ? 2 : 0;
  }

  try {
    switch (args.command) {
      case "init":
        return cmdInit(args.configPath, io);
      case "once":
        return await cmdOnce(args.configPath, args.trigger, io);
      case "status":
        return cmdStatus(args.configPath, io);
      case "start":
        return await cmdStart(args.configPath, io);
      default:
        io.err(`Unknown command "${args.command}".`);
        io.err("");
        io.err(USAGE);
        return 2;
    }
  } catch (err) {
    io.err(`pulse ${args.command}: ${errMessage(err)}`);
    return 1;
  }
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

function findExampleConfig(targetDir: string): string | undefined {
  const candidates = [path.join(targetDir, EXAMPLE_FILENAME), path.join(REPO_ROOT, EXAMPLE_FILENAME)];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

/**
 * Where an un-flagged `init` should write the config. npm sets INIT_CWD to the
 * directory the user actually invoked `npm run` from, which — if the script is
 * ever routed through a workspace wrapper — is the only place both the daemon
 * and the dashboard (which search upward from their own cwd) can find it.
 */
function initTargetDir(): string {
  const initCwd = process.env.INIT_CWD;
  return initCwd !== undefined && initCwd.length > 0 ? initCwd : process.cwd();
}

export function cmdInit(configPath: string | undefined, io: CliIo): number {
  const target = configPath
    ? path.resolve(configPath)
    : path.join(initTargetDir(), CONFIG_FILENAME);

  if (fs.existsSync(target)) {
    io.out(`Config already exists at ${target} — left untouched.`);
  } else {
    const example = findExampleConfig(path.dirname(target));
    if (!example) {
      io.err(`Cannot find ${EXAMPLE_FILENAME} (looked in ${path.dirname(target)} and ${REPO_ROOT}).`);
      return 1;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(example, target);
    io.out(`Created ${target} from ${example}.`);
  }

  const config = loadConfig(target);
  const db = openDb(config.dbPath);
  closeDb(db);
  io.out(`Database ready at ${config.dbPath} (schema created if it was missing).`);
  io.out("");
  io.out("Next steps:");
  io.out(`  1. Edit ${target}: set repo.owner / repo.name and repo.path (a local clone).`);
  io.out(`  2. Put your playbooks in ${config.playbooksPath}.`);
  io.out("  3. Run a single pulse:   npm run pulse:once");
  io.out("  4. Start the daemon:     npm run daemon");
  io.out("  5. Open the dashboard:   npm run dashboard   (http://localhost:4700)");
  return 0;
}

// ---------------------------------------------------------------------------
// once
// ---------------------------------------------------------------------------

function productionDeps(config: LoadedConfig): { invoke: typeof invokeClaude; gh: ReturnType<typeof makeGhRunner> } {
  return { invoke: invokeClaude, gh: makeGhRunner(config.ghCommand) };
}

/**
 * Best-effort close-out of an in-flight pulse row when a signal kills `once`.
 * Without it, Ctrl+C leaves status 'running' forever and every later pulse
 * (daemon included) skips itself on the overlap guard.
 */
export function markPulseInterrupted(
  db: DatabaseSync,
  pulseId: number | undefined,
  signal: string,
  io: CliIo,
): void {
  if (pulseId === undefined) return;
  try {
    finishPulse(db, pulseId, { status: "error", error: `interrupted by signal (${signal})` });
  } catch (err) {
    io.err(`Could not mark pulse #${pulseId} interrupted: ${errMessage(err)}`);
  }
}

/**
 * Runs `run` with SIGINT/SIGTERM handlers installed, removing them again as
 * soon as it settles so a long-lived embedder never inherits our handlers.
 */
export async function withInterruptHandlers<T>(
  onSignal: (signal: string) => void,
  run: () => Promise<T>,
): Promise<T> {
  const onSigint = (): void => onSignal("SIGINT");
  const onSigterm = (): void => onSignal("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  try {
    return await run();
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }
}

export async function cmdOnce(
  configPath: string | undefined,
  trigger: PulseTrigger,
  io: CliIo,
): Promise<number> {
  const config = loadConfig(configPath);
  const db = openDb(config.dbPath);
  let pulseId: number | undefined;
  const deps: RunnerDeps = {
    ...productionDeps(config),
    // The runner hands us the row id the moment it claims the run, so a signal
    // arriving mid-pulse knows which row to close out.
    onPulseCreated: (id) => {
      pulseId = id;
    },
  };
  let interrupted = false;
  const onSignal = (signal: string): void => {
    if (interrupted) return;
    interrupted = true;
    io.err(`Received ${signal} — closing out the in-flight pulse…`);
    markPulseInterrupted(db, pulseId, signal, io);
    try {
      closeDb(db);
    } catch {
      /* already closed or gone; nothing useful to do while exiting */
    }
    process.exit(signal === "SIGINT" ? 130 : 143);
  };

  try {
    io.out(`Running a ${trigger} pulse against ${config.repo.owner}/${config.repo.name}…`);
    const result = await withInterruptHandlers(onSignal, () => runPulse(db, config, trigger, deps));

    if (result.status === "running") {
      io.err(`Skipped: pulse #${result.pulseId} is already running (is the daemon up?).`);
      return 1;
    }

    const pulseRow = getPulse(db, result.pulseId);
    const findings = listFindings(db, { pulseId: result.pulseId, limit: 1000 });
    const actions = listActions(db, { pulseId: result.pulseId, limit: 1000 });
    const byStatus = new Map<string, number>();
    for (const action of actions) byStatus.set(action.status, (byStatus.get(action.status) ?? 0) + 1);

    io.out("");
    io.out(`Pulse #${result.pulseId}: ${result.status}`);
    if (pulseRow) {
      if (pulseRow.summary) io.out(`Summary: ${pulseRow.summary}`);
      if (pulseRow.error) io.out(`Error: ${pulseRow.error}`);
      if (pulseRow.durationMs !== null) io.out(`Duration: ${pulseRow.durationMs} ms`);
    }
    io.out(`Findings: ${findings.length}`);
    io.out(`Open tickets now: ${countTickets(db, [...OPEN_TICKET_STATUSES])}`);
    io.out(
      `Actions: ${actions.length}` +
        (actions.length > 0
          ? ` (${[...byStatus.entries()].map(([status, n]) => `${status}: ${n}`).join(", ")})`
          : ""),
    );
    const pending = byStatus.get("pending_approval") ?? 0;
    if (pending > 0) {
      io.out(`${pending} action(s) await approval — review them in the dashboard.`);
    }
    return result.status === "success" ? 0 : 1;
  } finally {
    closeDb(db);
  }
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

export function cmdStatus(configPath: string | undefined, io: CliIo): number {
  const config = loadConfig(configPath);
  const db = openDb(config.dbPath);
  try {
    io.out(`Repo:   ${config.repo.owner}/${config.repo.name} (${config.repoPath})`);
    io.out(`Config: ${config.configPath}`);
    io.out(`DB:     ${config.dbPath}`);
    io.out("");

    const heartbeat = getMeta(db, META_KEYS.daemonHeartbeatAt);
    const pid = getMeta(db, META_KEYS.daemonPid);
    if (!heartbeat) {
      io.out("Daemon: offline (no heartbeat recorded yet)");
    } else {
      const ageMs = Date.now() - Date.parse(heartbeat);
      const online = Number.isFinite(ageMs) && ageMs < DAEMON_STALE_MS;
      io.out(
        `Daemon: ${online ? "online" : "offline"} ` +
          `(last heartbeat ${heartbeat}${Number.isFinite(ageMs) ? `, ${Math.round(ageMs / 1000)}s ago` : ""}` +
          `${pid ? `, pid ${pid}` : ""})`,
      );
    }

    const last = getLastFinishedPulse(db);
    if (!last) {
      io.out("Last pulse: none yet");
    } else {
      io.out(`Last pulse: #${last.id} ${last.status} (${last.trigger}) finished ${last.finishedAt ?? "?"}`);
      if (last.summary) io.out(`  summary: ${firstLine(last.summary)}`);
      if (last.error) io.out(`  error: ${firstLine(last.error)}`);
    }

    io.out(`Open tickets: ${countTickets(db, [...OPEN_TICKET_STATUSES])}`);
    io.out(`Pending approvals: ${countActions(db, ["pending_approval"])}`);
    return 0;
  } finally {
    closeDb(db);
  }
}

function firstLine(text: string, max = 160): string {
  const line = text.split("\n")[0] ?? "";
  return line.length <= max ? line : `${line.slice(0, max)}…`;
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

export async function cmdStart(configPath: string | undefined, io: CliIo): Promise<number> {
  const config = loadConfig(configPath);
  const db = openDb(config.dbPath);
  const daemon = startDaemon(db, config, {
    ...productionDeps(config),
    log: (message) => io.out(`[pulse] ${message}`),
  });

  io.out(`Pulse daemon started (pid ${process.pid}).`);
  io.out(`  repo:     ${config.repo.owner}/${config.repo.name}`);
  io.out(`  schedule: ${config.schedule.cron}`);
  io.out(`  db:       ${config.dbPath}`);
  io.out("Press Ctrl+C to stop.");

  // Signals are wired here, never inside startDaemon, so embedders keep control.
  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (signal: string): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      io.out(`Received ${signal}, shutting down…`);
      daemon
        .stop()
        .catch((err: unknown) => io.err(`stop failed: ${errMessage(err)}`))
        .finally(() => {
          process.off("SIGINT", onSigint);
          process.off("SIGTERM", onSigterm);
          resolve();
        });
    };
    const onSigint = (): void => shutdown("SIGINT");
    const onSigterm = (): void => shutdown("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
  });

  closeDb(db);
  io.out("Daemon stopped.");
  return 0;
}

// ---------------------------------------------------------------------------
// bin entry
// ---------------------------------------------------------------------------

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(`pulse: ${errMessage(err)}`);
      process.exitCode = 1;
    });
}

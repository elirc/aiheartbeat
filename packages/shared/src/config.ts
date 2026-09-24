import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

// pulse.config.json -- loaded by both the daemon and the dashboard.
// Resolution order: explicit path arg > PULSE_CONFIG env var > upward search
// from cwd for pulse.config.json. Relative paths inside the config resolve
// against the config file's directory.

/** A command is either "gh" or ["node", "path/to/mock.mjs"] for test doubles. */
const CommandSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);

/**
 * Tools headless Claude Code may use WITHOUT asking. In `claude -p` there is no
 * human to answer a permission prompt, so every entry here is auto-approved for
 * a session that deliberately reads untrusted issue/PR text. Therefore the gh
 * entries are enumerated read-only subcommands, never the blanket `Bash(gh:*)`
 * — that would auto-approve `gh issue close`, `gh pr merge`, `gh secret set`,
 * `gh api -X DELETE`… with the developer's real credentials, bypassing the
 * safe/risky approval gate that is this product's entire point. Writes happen
 * only through the orchestrator's own action executor.
 *
 * `gh api` is deliberately absent: it writes via `-X/--method/-f`.
 */
export const DEFAULT_ALLOWED_TOOLS: readonly string[] = [
  "Bash(gh issue list:*)",
  "Bash(gh issue view:*)",
  "Bash(gh pr list:*)",
  "Bash(gh pr view:*)",
  "Bash(gh pr diff:*)",
  "Bash(gh pr checks:*)",
  "Bash(gh run list:*)",
  "Bash(gh run view:*)",
  "Bash(gh label list:*)",
  "Bash(gh search:*)",
  "Bash(gh repo view:*)",
  // Lets the agent immediately ack a PR it just reviewed instead of queueing
  // a gh.pr.comment action and waiting a poll cycle for the daemon to send it.
  "Bash(gh pr comment:*)",
  "Bash(git log:*)",
  "Bash(git diff:*)",
  "Bash(git show:*)",
  "Read",
  "Grep",
  "Glob",
];

/**
 * Defense in depth: deny rules beat allow rules in Claude Code, so these
 * write verbs stay blocked even if someone widens allowedTools in their own
 * pulse.config.json.
 */
export const DEFAULT_DISALLOWED_TOOLS: readonly string[] = [
  "Bash(gh api:*)",
  "Bash(gh issue create:*)",
  "Bash(gh issue close:*)",
  "Bash(gh issue edit:*)",
  "Bash(gh issue comment:*)",
  "Bash(gh issue delete:*)",
  "Bash(gh pr create:*)",
  "Bash(gh pr close:*)",
  "Bash(gh pr edit:*)",
  "Bash(gh pr merge:*)",
  "Bash(gh pr review:*)",
  "Bash(gh release:*)",
  "Bash(gh secret:*)",
  "Bash(gh variable:*)",
  "Bash(gh workflow:*)",
  "Bash(gh label create:*)",
  "Bash(gh label edit:*)",
  "Bash(gh label delete:*)",
  "Bash(gh repo edit:*)",
  "Bash(gh repo delete:*)",
  "Bash(gh gist:*)",
];

export const ConfigSchema = z.object({
  repo: z.object({
    owner: z.string().min(1),
    name: z.string().min(1),
    /** Local clone of the target repo; used as cwd for the claude subprocess. */
    path: z.string().min(1),
  }),
  schedule: z
    .object({
      cron: z.string().default("0 * * * *"),
      runOnStart: z.boolean().default(false),
      /** On daemon start, run a catch-up pulse if the last one is older than catchUpAfterMs. */
      catchUp: z.boolean().default(true),
      catchUpAfterMs: z
        .number()
        .int()
        .positive()
        .default(65 * 60 * 1000),
    })
    .prefault({}),
  claude: z
    .object({
      command: CommandSchema.default("claude"),
      model: z.string().optional(),
      maxTurns: z.number().int().positive().default(40),
      timeoutMs: z
        .number()
        .int()
        .positive()
        .default(15 * 60 * 1000),
      allowedTools: z.array(z.string()).default([...DEFAULT_ALLOWED_TOOLS]),
      /** Deny rules; they beat allow rules in Claude Code. */
      disallowedTools: z.array(z.string()).default([...DEFAULT_DISALLOWED_TOOLS]),
      extraArgs: z.array(z.string()).default([]),
    })
    .prefault({}),
  gh: z
    .object({
      command: CommandSchema.default("gh"),
    })
    .prefault({}),
  limits: z
    .object({
      maxOpenTicketsInPrompt: z.number().int().positive().default(30),
      maxClosedTicketsInPrompt: z.number().int().nonnegative().default(10),
      maxTicketBodyChars: z.number().int().positive().default(500),
      maxPlaybookChars: z.number().int().positive().default(24_000),
      maxSafeActionsPerPulse: z.number().int().nonnegative().default(10),
    })
    .prefault({}),
  db: z
    .object({
      path: z.string().default("pulse.db"),
    })
    .prefault({}),
  playbooksDir: z.string().default("playbooks"),
});

export type PulseConfig = z.infer<typeof ConfigSchema>;

export interface LoadedConfig extends PulseConfig {
  configPath: string;
  configDir: string;
  /** Absolute path to the SQLite database. */
  dbPath: string;
  /** Absolute path to the playbooks directory. */
  playbooksPath: string;
  /** Absolute path to the target repo's local clone. */
  repoPath: string;
  /** claude/gh commands normalized to [command, ...leadingArgs]. */
  claudeCommand: string[];
  ghCommand: string[];
}

export const CONFIG_FILENAME = "pulse.config.json";

export function findConfigPath(startDir: string): string | undefined {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, CONFIG_FILENAME);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function normalizeCommand(cmd: string | string[]): string[] {
  return Array.isArray(cmd) ? [...cmd] : [cmd];
}

export function parseConfig(json: unknown, configPath: string): LoadedConfig {
  const parsed = ConfigSchema.parse(json);
  const configDir = path.dirname(path.resolve(configPath));
  return {
    ...parsed,
    configPath: path.resolve(configPath),
    configDir,
    dbPath: path.resolve(configDir, parsed.db.path),
    playbooksPath: path.resolve(configDir, parsed.playbooksDir),
    repoPath: path.resolve(configDir, parsed.repo.path),
    claudeCommand: normalizeCommand(parsed.claude.command),
    ghCommand: normalizeCommand(parsed.gh.command),
  };
}

export function loadConfig(explicitPath?: string): LoadedConfig {
  const fromEnv = process.env.PULSE_CONFIG;
  const configPath =
    explicitPath ?? (fromEnv && fromEnv.length > 0 ? fromEnv : findConfigPath(process.cwd()));
  if (!configPath) {
    throw new Error(
      `No ${CONFIG_FILENAME} found (searched upward from ${process.cwd()}). ` +
        `Run "npm run pulse:init" or set PULSE_CONFIG.`,
    );
  }
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    throw new Error(`Cannot read config at ${configPath}: ${(err as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${(err as Error).message}`);
  }
  return parseConfig(json, configPath);
}

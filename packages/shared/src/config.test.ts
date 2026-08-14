import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALLOWED_TOOLS,
  DEFAULT_DISALLOWED_TOOLS,
  parseConfig,
  type LoadedConfig,
} from "./config.js";

// The defaults tested here are a SAFETY boundary, not a style preference:
// `claude -p` runs headless, so every allowedTools entry is auto-approved with
// no human in the loop, inside a session that deliberately reads untrusted
// issue/PR text from the internet.

const CONFIG_PATH = path.join(path.sep, "tmp", "pulse-config-test", "pulse.config.json");

function load(overrides: Record<string, unknown> = {}): LoadedConfig {
  return parseConfig(
    {
      repo: { owner: "octo", name: "demo", path: "./clone" },
      ...overrides,
    },
    CONFIG_PATH,
  );
}

/**
 * The only `gh` subcommands that may ever be auto-approved. `gh api` is
 * deliberately absent: it performs writes via `-X/--method/-f`.
 */
const READ_ONLY_GH_SUBCOMMANDS = new Set([
  "issue list",
  "issue view",
  "pr list",
  "pr view",
  "pr diff",
  "pr checks",
  "run list",
  "run view",
  "label list",
  "search",
  "repo view",
]);

/** "Bash(gh pr view:*)" -> "pr view"; non-gh entries -> undefined. */
function ghSubcommandOf(entry: string): string | undefined {
  const match = /^Bash\(gh(?::|\s+([^:)]*))?[:)]/.exec(entry);
  if (!/^Bash\(gh[\s:)]/.test(entry)) return undefined;
  return (match?.[1] ?? "").trim();
}

describe("config: claude tool defaults (headless auto-approval boundary)", () => {
  it("never auto-approves the blanket Bash(gh:*)", () => {
    const cfg = load();
    // A blanket gh allow rule auto-approves `gh issue close`, `gh pr merge`,
    // `gh secret set`, `gh api -X DELETE`... bypassing the approval gate.
    expect(cfg.claude.allowedTools).not.toContain("Bash(gh:*)");
    expect(cfg.claude.allowedTools.some((t) => ghSubcommandOf(t) === "")).toBe(false);
  });

  it("allows only enumerated read-only gh subcommands", () => {
    const cfg = load();
    const ghEntries = cfg.claude.allowedTools.filter((t) => ghSubcommandOf(t) !== undefined);
    expect(ghEntries.length).toBeGreaterThan(0);
    for (const entry of ghEntries) {
      expect(READ_ONLY_GH_SUBCOMMANDS.has(ghSubcommandOf(entry)!), `unsafe allow rule: ${entry}`).toBe(
        true,
      );
    }
  });

  it("never allows gh api (it writes via -X/--method/-f)", () => {
    const cfg = load();
    expect(cfg.claude.allowedTools.some((t) => /^Bash\(gh api/.test(t))).toBe(false);
  });

  it("still allows the read-only git and file inspection tools", () => {
    const cfg = load();
    for (const tool of ["Bash(git log:*)", "Bash(git diff:*)", "Bash(git show:*)", "Read", "Grep", "Glob"]) {
      expect(cfg.claude.allowedTools).toContain(tool);
    }
    // No write-capable git verbs sneak in.
    for (const entry of cfg.claude.allowedTools) {
      expect(entry).not.toMatch(/^Bash\(git (push|commit|checkout|reset|rebase|merge)/);
    }
  });

  it("defaults disallowedTools to a non-empty write-verb deny list", () => {
    const cfg = load();
    expect(cfg.claude.disallowedTools.length).toBeGreaterThan(0);
    expect(cfg.claude.disallowedTools).toContain("Bash(gh api:*)");
    for (const denied of [
      "Bash(gh issue close:*)",
      "Bash(gh issue comment:*)",
      "Bash(gh pr merge:*)",
      "Bash(gh pr close:*)",
      "Bash(gh secret:*)",
      "Bash(gh workflow:*)",
      "Bash(gh repo delete:*)",
    ]) {
      expect(cfg.claude.disallowedTools).toContain(denied);
    }
  });

  it("keeps allow and deny lists disjoint", () => {
    const cfg = load();
    const denied = new Set(cfg.claude.disallowedTools);
    for (const allowed of cfg.claude.allowedTools) {
      expect(denied.has(allowed), `${allowed} is both allowed and denied`).toBe(false);
    }
  });

  it("exposes the same defaults as the exported constants", () => {
    const cfg = load();
    expect(cfg.claude.allowedTools).toEqual([...DEFAULT_ALLOWED_TOOLS]);
    expect(cfg.claude.disallowedTools).toEqual([...DEFAULT_DISALLOWED_TOOLS]);
  });

  it("lets an explicit config override both lists", () => {
    const cfg = load({ claude: { allowedTools: ["Read"], disallowedTools: ["Bash(gh:*)"] } });
    expect(cfg.claude.allowedTools).toEqual(["Read"]);
    expect(cfg.claude.disallowedTools).toEqual(["Bash(gh:*)"]);
  });
});

describe("config: other defaults still hold", () => {
  it("keeps the documented scheduling, limit and path defaults", () => {
    const cfg = load();
    expect(cfg.schedule.cron).toBe("0 * * * *");
    expect(cfg.claude.maxTurns).toBe(40);
    expect(cfg.claude.extraArgs).toEqual([]);
    expect(cfg.limits.maxOpenTicketsInPrompt).toBe(30);
    expect(cfg.claudeCommand).toEqual(["claude"]);
    expect(cfg.ghCommand).toEqual(["gh"]);
  });
});

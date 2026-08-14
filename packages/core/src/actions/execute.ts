import { ACTION_DEFS, getActionDef, type ActionDef } from "@pulse/shared";
import type { z } from "zod";
import type { GhResult, GhRunner } from "./gh.js";

// Validation + dispatch for proposed actions. The registry in @pulse/shared
// (ACTION_DEFS) is the whitelist and the risk authority; this module turns a
// validated (type, params) pair into the exact gh argv and runs it through the
// injected GhRunner. Every invocation targets the configured repo explicitly
// via ["-R", "owner/name"] — never whatever repo the cwd happens to be.

export interface ActionContext {
  gh: GhRunner;
  repo: { owner: string; name: string };
}

const STDERR_TAIL_CHARS = 2_000;

/** Keep the tail of noisy output — the end of gh's stderr carries the actual error. */
function tailOf(text: string, max = STDERR_TAIL_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `…${trimmed.slice(trimmed.length - max)}`;
}

function describeZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map((seg) => String(seg)).join(".");
      return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/**
 * Check a proposed action against the registry: unknown type or schema failure
 * returns { ok:false } with a readable message; success returns the def plus
 * the PARSED params (schema defaults applied, unknown keys stripped).
 */
export function validateProposedAction(
  type: string,
  params: unknown,
):
  | { ok: true; def: ActionDef; params: Record<string, unknown> }
  | { ok: false; error: string } {
  const def = getActionDef(type);
  if (!def) {
    const known = ACTION_DEFS.map((d) => d.type).join(", ");
    return { ok: false, error: `Unknown action type "${type}". Known types: ${known}` };
  }
  const parsed = def.params.safeParse(params);
  if (!parsed.success) {
    return { ok: false, error: `Invalid params for ${type}: ${describeZodError(parsed.error)}` };
  }
  return { ok: true, def, params: parsed.data as Record<string, unknown> };
}

// Typed views of the parsed params (shapes guaranteed by the zod schemas in
// ACTION_DEFS — executeAction re-parses before casting, defense in depth).
interface NumberBodyParams {
  number: number;
  body: string;
}
interface AddLabelsParams {
  number: number;
  labels: string[];
}
interface IssueCreateParams {
  title: string;
  body: string;
  labels: string[];
}
interface IssueCloseParams {
  number: number;
  reason: "completed" | "not_planned";
  comment?: string;
}
interface PrCloseParams {
  number: number;
  comment?: string;
}

interface BuiltInvocation {
  argv: string[];
  /** Short confirmation used as the result when gh prints nothing. */
  confirm: string;
}

function buildInvocation(
  type: string,
  params: Record<string, unknown>,
  repo: string,
): BuiltInvocation | undefined {
  switch (type) {
    case "gh.issue.comment": {
      const p = params as unknown as NumberBodyParams;
      return {
        argv: ["issue", "comment", String(p.number), "-R", repo, "--body", p.body],
        confirm: `Commented on issue #${p.number} in ${repo}`,
      };
    }
    case "gh.issue.addLabels": {
      const p = params as unknown as AddLabelsParams;
      return {
        argv: ["issue", "edit", String(p.number), "-R", repo, "--add-label", p.labels.join(",")],
        confirm: `Added label(s) ${p.labels.join(", ")} to issue #${p.number} in ${repo}`,
      };
    }
    case "gh.pr.comment": {
      const p = params as unknown as NumberBodyParams;
      return {
        argv: ["pr", "comment", String(p.number), "-R", repo, "--body", p.body],
        confirm: `Commented on PR #${p.number} in ${repo}`,
      };
    }
    case "gh.issue.create": {
      const p = params as unknown as IssueCreateParams;
      const argv = ["issue", "create", "-R", repo, "--title", p.title, "--body", p.body];
      for (const label of p.labels) argv.push("--label", label);
      return { argv, confirm: `Created issue "${p.title}" in ${repo}` };
    }
    case "gh.issue.close": {
      const p = params as unknown as IssueCloseParams;
      const reason = p.reason === "not_planned" ? "not planned" : "completed";
      const argv = ["issue", "close", String(p.number), "-R", repo];
      if (p.comment !== undefined) argv.push("--comment", p.comment);
      argv.push("--reason", reason);
      return { argv, confirm: `Closed issue #${p.number} in ${repo} (${reason})` };
    }
    case "gh.pr.close": {
      const p = params as unknown as PrCloseParams;
      const argv = ["pr", "close", String(p.number), "-R", repo];
      if (p.comment !== undefined) argv.push("--comment", p.comment);
      return { argv, confirm: `Closed PR #${p.number} in ${repo}` };
    }
    default:
      return undefined;
  }
}

/**
 * Execute a validated action through the injected gh runner. Never throws for
 * expected failure modes: unknown type, invalid params, spawn failure, and
 * non-zero gh exits all come back as { ok:false, error } so the caller can
 * record the action as 'failed' instead of crashing the pulse loop.
 */
export async function executeAction(
  type: string,
  params: Record<string, unknown>,
  ctx: ActionContext,
): Promise<{ ok: true; result: string } | { ok: false; error: string }> {
  // Defense in depth: validateProposedAction should have run already, but the
  // executor re-checks so a bad row in the actions table can never crash us.
  const def = getActionDef(type);
  if (!def) {
    const known = ACTION_DEFS.map((d) => d.type).join(", ");
    return {
      ok: false,
      error: `Unknown action type "${type}" at execute time. Known types: ${known}`,
    };
  }
  const parsed = def.params.safeParse(params);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid params for ${type} at execute time: ${describeZodError(parsed.error)}`,
    };
  }

  const repo = `${ctx.repo.owner}/${ctx.repo.name}`;
  const built = buildInvocation(type, parsed.data as Record<string, unknown>, repo);
  if (!built) {
    // Registry knows the type but no executor exists — a wiring bug, reported, not thrown.
    return { ok: false, error: `No executor implemented for action type "${type}"` };
  }

  let res: GhResult;
  try {
    res = await ctx.gh(built.argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `gh invocation failed to start: ${message}` };
  }

  if (res.code !== 0) {
    const stderrTail = tailOf(res.stderr);
    const detail =
      stderrTail.length > 0 ? stderrTail : tailOf(res.stdout) || "(no output on stderr/stdout)";
    return { ok: false, error: `gh exited with code ${res.code}: ${detail}` };
  }

  const out = res.stdout.trim();
  return { ok: true, result: out.length > 0 ? out : built.confirm };
}

import type { DatabaseSync } from "node:sqlite";
import {
  nowIso,
  type LoadedConfig,
  type PulseStatus,
  type PulseTrigger,
  type TicketOp,
} from "@pulse/shared";
import {
  closeTicket,
  commentTicket,
  createPulse,
  createTicket,
  finalizeAction,
  finishPulse,
  getRunningPulse,
  insertAction,
  insertFinding,
  setPulsePrompt,
  updateTicket,
} from "@pulse/shared/db";
import type { InvokeResult, invokeClaude } from "../claude/invoke.js";
import type { GhRunner } from "../actions/gh.js";
import { executeAction, validateProposedAction, type ActionContext } from "../actions/execute.js";
import { buildPulsePrompt } from "../prompt/build.js";
import { parsePulseReport } from "../prompt/parse.js";
import { gatherPromptInput } from "./gather.js";

// The pulse runner: one heartbeat, end to end (DESIGN.md "runner module").
//
// Contract of this function: it NEVER throws and NEVER leaves a pulse row in
// status 'running'. Every failure — bad model output, gh errors, unexpected
// exceptions — lands in the pulses/actions rows where the dashboard can show
// it, because the daemon must survive one bad pulse.

export interface RunnerDeps {
  invoke: typeof invokeClaude;
  gh: GhRunner;
  /** Clock override (ISO 8601 UTC) for tests. */
  now?: () => string;
}

export interface RunPulseResult {
  pulseId: number;
  status: PulseStatus;
}

/** Appended to a safe action's reason when the per-pulse safe cap demotes it. */
export const SAFE_CAP_NOTE = "(auto-demoted: safe-action cap reached)";

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  return String(err);
}

/**
 * Best-effort textual form of whatever the invoker returned, so a failed pulse
 * still shows what (if anything) came back from the CLI.
 */
function rawOf(result: InvokeResult): string | undefined {
  if (result.ok) return result.resultText;
  if (result.raw === undefined) return undefined;
  if (typeof result.raw === "string") return result.raw;
  try {
    return JSON.stringify(result.raw);
  } catch {
    return undefined;
  }
}

export async function runPulse(
  db: DatabaseSync,
  config: LoadedConfig,
  trigger: PulseTrigger,
  deps: RunnerDeps,
): Promise<RunPulseResult> {
  const now = deps.now ?? nowIso;

  // (1) Overlap guard. The daemon also holds an in-process mutex, but the DB
  // is the source of truth (dashboard + daemon + `pulse once` share it).
  const running = getRunningPulse(db);
  if (running) return { pulseId: running.id, status: "running" };

  // (2) Claim the run.
  const pulse = createPulse(db, trigger, now);
  let rawResponse: string | undefined;

  try {
    // (3) Gather state, (4) build + persist the prompt.
    const promptInput = gatherPromptInput(db, config, { now });
    const prompt = buildPulsePrompt(promptInput);
    setPulsePrompt(db, pulse.id, prompt);

    // (5) Invoke Claude Code headlessly.
    const invocation = await deps.invoke(prompt, {
      command: config.claudeCommand,
      model: config.claude.model,
      maxTurns: config.claude.maxTurns,
      timeoutMs: config.claude.timeoutMs,
      allowedTools: config.claude.allowedTools,
      extraArgs: config.claude.extraArgs,
      cwd: config.repoPath,
    });
    rawResponse = rawOf(invocation);

    if (!invocation.ok) {
      const status: PulseStatus = invocation.kind === "timeout" ? "timeout" : "error";
      finishPulse(
        db,
        pulse.id,
        {
          status,
          error: `${invocation.kind}: ${invocation.detail}`,
          durationMs: invocation.durationMs,
          rawResponse,
        },
        now,
      );
      return { pulseId: pulse.id, status };
    }

    // (6) Parse the PulseReport out of the final message.
    const parsed = parsePulseReport(invocation.resultText);
    if (!parsed.ok) {
      finishPulse(
        db,
        pulse.id,
        {
          status: "parse_error",
          error: parsed.error,
          rawResponse,
          numTurns: invocation.numTurns,
          durationMs: invocation.durationMs,
          costUsd: invocation.costUsd,
        },
        now,
      );
      return { pulseId: pulse.id, status: "parse_error" };
    }
    const report = parsed.report;

    // (7) Persist findings.
    for (const finding of report.findings) {
      insertFinding(db, pulse.id, {
        title: finding.title,
        detail: finding.detail,
        severity: finding.severity,
        playbook: finding.playbook,
        ticketKey: finding.ticket,
      });
    }

    // (8) Apply ticket operations, in order.
    applyTicketOps(db, pulse.id, report.ticketOps, now);

    // (9) Classify + run proposed actions.
    await applyProposedActions(db, config, pulse.id, report.proposedActions, deps, now);

    // (10) Done.
    finishPulse(
      db,
      pulse.id,
      {
        status: "success",
        summary: report.summary,
        rawResponse,
        numTurns: invocation.numTurns,
        durationMs: invocation.durationMs,
        costUsd: invocation.costUsd,
      },
      now,
    );
    return { pulseId: pulse.id, status: "success" };
  } catch (err) {
    // Anything unexpected (disk full, a store throwing, a broken dep) still
    // closes the pulse row — 'running' forever would wedge every later pulse.
    try {
      finishPulse(
        db,
        pulse.id,
        { status: "error", error: `unexpected error: ${errMessage(err)}`, rawResponse },
        now,
      );
    } catch {
      /* the DB itself is gone; nothing more we can do here */
    }
    return { pulseId: pulse.id, status: "error" };
  }
}

// ---------------------------------------------------------------------------
// (8) ticket operations
// ---------------------------------------------------------------------------

function applyTicketOps(
  db: DatabaseSync,
  pulseId: number,
  ops: TicketOp[],
  now: () => string,
): void {
  for (const op of ops) {
    try {
      applyTicketOp(db, pulseId, op, now);
    } catch (err) {
      // A single malformed op must not abort the remaining ops or the pulse.
      insertFinding(db, pulseId, {
        title: `Ticket operation "${op.op}" failed`,
        detail: errMessage(err),
        severity: "warning",
      });
    }
  }
}

function applyTicketOp(
  db: DatabaseSync,
  pulseId: number,
  op: TicketOp,
  now: () => string,
): void {
  if (op.op === "create") {
    createTicket(
      db,
      { title: op.title, body: op.body, priority: op.priority, labels: op.labels },
      pulseId,
      now,
    );
    return;
  }

  if (op.op === "update") {
    const updated = updateTicket(
      db,
      op.key,
      { title: op.title, body: op.body, priority: op.priority, status: op.status },
      pulseId,
      now,
    );
    if (!updated) {
      unknownTicketFinding(db, pulseId, op.key, "update");
      return;
    }
    if (op.comment !== undefined && op.comment.length > 0) {
      commentTicket(db, op.key, op.comment, pulseId, now);
    }
    return;
  }

  const closed = closeTicket(db, op.key, op.resolution, op.comment, pulseId, now);
  if (!closed) unknownTicketFinding(db, pulseId, op.key, "close");
}

function unknownTicketFinding(
  db: DatabaseSync,
  pulseId: number,
  key: string,
  opName: string,
): void {
  insertFinding(db, pulseId, {
    title: `Ticket operation referenced unknown ticket ${key}`,
    detail:
      `The report asked to ${opName} ticket ${key}, but no such ticket exists. ` +
      "The operation was skipped; the rest of the pulse continued.",
    severity: "warning",
    ticketKey: key,
  });
}

// ---------------------------------------------------------------------------
// (9) proposed actions
// ---------------------------------------------------------------------------

async function applyProposedActions(
  db: DatabaseSync,
  config: LoadedConfig,
  pulseId: number,
  proposed: { type: string; params: Record<string, unknown>; reason: string }[],
  deps: RunnerDeps,
  now: () => string,
): Promise<void> {
  const ctx: ActionContext = {
    gh: deps.gh,
    repo: { owner: config.repo.owner, name: config.repo.name },
  };
  const cap = config.limits.maxSafeActionsPerPulse;
  let safeAttempts = 0;

  for (const action of proposed) {
    // Whatever the model claims, the registry decides validity and risk.
    const validated = validateProposedAction(action.type, action.params);
    if (!validated.ok) {
      const row = insertAction(
        db,
        {
          pulseId,
          type: action.type,
          params: isRecord(action.params) ? action.params : {},
          risk: "risky", // unknown/invalid: never treat as auto-executable
          reason: action.reason,
          status: "skipped",
        },
        now,
      );
      recordActionError(db, row.id, validated.error);
      continue;
    }

    const risky = validated.def.risk === "risky";
    const capped = !risky && safeAttempts >= cap;

    if (risky || capped) {
      insertAction(
        db,
        {
          pulseId,
          type: action.type,
          params: validated.params,
          risk: validated.def.risk,
          reason: capped ? appendNote(action.reason, SAFE_CAP_NOTE) : action.reason,
          status: "pending_approval",
        },
        now,
      );
      continue;
    }

    // Safe and within the per-pulse budget: execute now. The row goes in as
    // 'executing' so a crash mid-gh leaves an audit trail the daemon's
    // failStaleExecutingActions can clean up on restart.
    safeAttempts += 1;
    const row = insertAction(
      db,
      {
        pulseId,
        type: action.type,
        params: validated.params,
        risk: "safe",
        reason: action.reason,
        status: "executing",
      },
      now,
    );
    try {
      const outcome = await executeAction(action.type, validated.params, ctx);
      finalizeAction(
        db,
        row.id,
        outcome.ok
          ? { status: "executed", result: outcome.result }
          : { status: "failed", error: outcome.error },
        now,
      );
    } catch (err) {
      // executeAction is contracted not to throw, but a broken GhRunner could.
      finalizeAction(
        db,
        row.id,
        { status: "failed", error: `action executor threw: ${errMessage(err)}` },
        now,
      );
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function appendNote(reason: string, note: string): string {
  return reason.trim().length > 0 ? `${reason} ${note}` : note;
}

/**
 * The store's insertAction takes no `error` (see DESIGN.md's store API), but a
 * 'skipped' row is useless without the reason it was rejected, so the runner
 * stamps that one column itself.
 */
function recordActionError(db: DatabaseSync, id: number, error: string): void {
  db.prepare("UPDATE actions SET error = ? WHERE id = ?").run(error, id);
}

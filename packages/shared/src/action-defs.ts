import { z } from "zod";
import type { ActionRisk } from "./types.js";

// The whitelist of proposed-action types the orchestrator will ever run.
// Risk classification lives HERE, not in the model output: whatever the model
// claims, the registry decides safe (auto-execute) vs risky (human approval).
// Executors for these live in @pulse/core (they need the gh runner).

export interface ActionDef {
  type: string;
  risk: ActionRisk;
  title: string;
  description: string;
  params: z.ZodTypeAny;
}

// Body cap. Windows CreateProcess limits an entire command line to 32767
// characters, and bodies travel to `gh` as an argv entry (`--body <text>`), so
// anything larger could never be spawned on this platform. 25k leaves headroom
// for the rest of the argv (exe path, -R owner/name, flags). Oversized model
// output is recorded as a validation-skipped action instead of failing at spawn.
export const MAX_BODY_CHARS = 25_000;

const issueNumber = z.number().int().positive();
const commentBody = z.string().min(1).max(MAX_BODY_CHARS);
const label = z.string().min(1).max(50);

export const ACTION_DEFS: readonly ActionDef[] = [
  {
    type: "gh.issue.comment",
    risk: "safe",
    title: "Comment on issue",
    description: "Post a comment on an existing GitHub issue.",
    params: z.object({ number: issueNumber, body: commentBody }),
  },
  {
    type: "gh.issue.addLabels",
    risk: "safe",
    title: "Add labels to issue",
    description: "Add one or more labels to an existing GitHub issue.",
    params: z.object({ number: issueNumber, labels: z.array(label).min(1).max(10) }),
  },
  {
    type: "gh.pr.comment",
    risk: "safe",
    title: "Comment on pull request",
    description: "Post a comment on an existing pull request.",
    params: z.object({ number: issueNumber, body: commentBody }),
  },
  {
    type: "gh.issue.create",
    risk: "risky",
    title: "Create issue",
    description: "Open a new GitHub issue in the target repo.",
    params: z.object({
      title: z.string().min(1).max(250),
      body: z.string().max(MAX_BODY_CHARS).default(""),
      labels: z.array(label).max(10).default([]),
    }),
  },
  {
    type: "gh.issue.close",
    risk: "risky",
    title: "Close issue",
    description: "Close an existing GitHub issue, optionally with a final comment.",
    params: z.object({
      number: issueNumber,
      reason: z.enum(["completed", "not_planned"]).default("completed"),
      comment: commentBody.optional(),
    }),
  },
  {
    type: "gh.pr.close",
    risk: "risky",
    title: "Close pull request",
    description: "Close an existing pull request without merging, optionally with a comment.",
    params: z.object({ number: issueNumber, comment: commentBody.optional() }),
  },
];

export const ACTION_DEF_MAP: ReadonlyMap<string, ActionDef> = new Map(
  ACTION_DEFS.map((d) => [d.type, d]),
);

export function getActionDef(type: string): ActionDef | undefined {
  return ACTION_DEF_MAP.get(type);
}

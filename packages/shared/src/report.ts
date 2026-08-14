import { z } from "zod";

// PulseReport is the structured JSON Claude Code must return at the end of a
// headless pulse. The orchestrator extracts it from the final message, parses
// it with this schema, then applies ticket ops and classifies proposed actions.

export const PULSE_REPORT_SPEC_VERSION = 1;

export const SeveritySchema = z.enum(["info", "warning", "critical"]);
export const TicketKeySchema = z.string().regex(/^PL-\d+$/, "ticket keys look like PL-12");

export const ReportFindingSchema = z.object({
  title: z.string().min(1).max(300),
  detail: z.string().max(10_000).default(""),
  severity: SeveritySchema.default("info"),
  playbook: z.string().max(200).optional(),
  ticket: TicketKeySchema.optional(),
});

export const TicketOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("create"),
    title: z.string().min(1).max(300),
    body: z.string().max(20_000).default(""),
    priority: z.enum(["low", "medium", "high", "critical"]).default("medium"),
    labels: z.array(z.string().min(1).max(50)).max(10).default([]),
  }),
  z.object({
    op: z.literal("update"),
    key: TicketKeySchema,
    title: z.string().min(1).max(300).optional(),
    body: z.string().max(20_000).optional(),
    priority: z.enum(["low", "medium", "high", "critical"]).optional(),
    status: z.enum(["open", "in_progress", "blocked"]).optional(),
    comment: z.string().max(10_000).optional(),
  }),
  z.object({
    op: z.literal("close"),
    key: TicketKeySchema,
    resolution: z.enum(["done", "wont_do"]).default("done"),
    comment: z.string().max(10_000).optional(),
  }),
]);

export const ProposedActionSchema = z.object({
  type: z.string().min(1).max(100),
  params: z.record(z.string(), z.unknown()),
  reason: z.string().max(4_000).default(""),
});

export const PulseReportSchema = z.object({
  summary: z.string().min(1).max(8_000),
  findings: z.array(ReportFindingSchema).max(100).default([]),
  ticketOps: z.array(TicketOpSchema).max(100).default([]),
  proposedActions: z.array(ProposedActionSchema).max(50).default([]),
});

export type ReportFinding = z.infer<typeof ReportFindingSchema>;
export type TicketOp = z.infer<typeof TicketOpSchema>;
export type ProposedAction = z.infer<typeof ProposedActionSchema>;
export type PulseReport = z.infer<typeof PulseReportSchema>;

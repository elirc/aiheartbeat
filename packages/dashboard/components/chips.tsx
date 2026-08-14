// One place for every status -> colour mapping in the dashboard, so a
// "failed" action, an "error" pulse and a "critical" finding always read the
// same. Class strings are literal (never composed at runtime) so Tailwind's
// scanner keeps them.

import type {
  ActionRisk,
  ActionStatus,
  FindingSeverity,
  PulseStatus,
  PulseTrigger,
  TicketEventKind,
  TicketPriority,
  TicketStatus,
} from "@pulse/shared";
import { humanize } from "@/lib/format";

export type Tone = "emerald" | "sky" | "amber" | "red" | "indigo" | "zinc" | "violet" | "orange";

const TONE_CLASS: Record<Tone, string> = {
  emerald: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/30",
  sky: "bg-sky-500/10 text-sky-300 ring-sky-500/30",
  amber: "bg-amber-500/10 text-amber-300 ring-amber-500/30",
  red: "bg-red-500/10 text-red-300 ring-red-500/30",
  indigo: "bg-indigo-500/10 text-indigo-300 ring-indigo-500/30",
  zinc: "bg-zinc-500/10 text-zinc-300 ring-zinc-500/30",
  violet: "bg-violet-500/10 text-violet-300 ring-violet-500/30",
  orange: "bg-orange-500/10 text-orange-300 ring-orange-500/30",
};

const DOT_CLASS: Record<Tone, string> = {
  emerald: "bg-emerald-400",
  sky: "bg-sky-400",
  amber: "bg-amber-400",
  red: "bg-red-400",
  indigo: "bg-indigo-400",
  zinc: "bg-zinc-400",
  violet: "bg-violet-400",
  orange: "bg-orange-400",
};

export function Chip({
  tone,
  children,
  title,
  dot = false,
  pulsing = false,
}: {
  tone: Tone;
  children: React.ReactNode;
  title?: string;
  dot?: boolean;
  pulsing?: boolean;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${TONE_CLASS[tone]}`}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${DOT_CLASS[tone]} ${pulsing ? "animate-pulse" : ""}`}
        />
      ) : null}
      {children}
    </span>
  );
}

interface Look {
  tone: Tone;
  label: string;
}

const PULSE_STATUS: Record<PulseStatus, Look> = {
  running: { tone: "sky", label: "Running" },
  success: { tone: "emerald", label: "Success" },
  error: { tone: "red", label: "Error" },
  timeout: { tone: "orange", label: "Timeout" },
  parse_error: { tone: "violet", label: "Parse error" },
};

const TICKET_STATUS: Record<TicketStatus, Look> = {
  open: { tone: "sky", label: "Open" },
  in_progress: { tone: "indigo", label: "In progress" },
  blocked: { tone: "amber", label: "Blocked" },
  done: { tone: "emerald", label: "Done" },
  wont_do: { tone: "zinc", label: "Won't do" },
};

const PRIORITY: Record<TicketPriority, Look> = {
  low: { tone: "zinc", label: "Low" },
  medium: { tone: "sky", label: "Medium" },
  high: { tone: "amber", label: "High" },
  critical: { tone: "red", label: "Critical" },
};

const ACTION_STATUS: Record<ActionStatus, Look> = {
  pending_approval: { tone: "amber", label: "Pending approval" },
  approved: { tone: "sky", label: "Approved" },
  rejected: { tone: "zinc", label: "Rejected" },
  executing: { tone: "indigo", label: "Executing" },
  executed: { tone: "emerald", label: "Executed" },
  failed: { tone: "red", label: "Failed" },
  skipped: { tone: "violet", label: "Skipped" },
};

const SEVERITY: Record<FindingSeverity, Look> = {
  info: { tone: "sky", label: "Info" },
  warning: { tone: "amber", label: "Warning" },
  critical: { tone: "red", label: "Critical" },
};

const RISK: Record<ActionRisk, Look> = {
  safe: { tone: "emerald", label: "Safe" },
  risky: { tone: "amber", label: "Risky" },
};

const TRIGGER: Record<PulseTrigger, Look> = {
  schedule: { tone: "zinc", label: "Schedule" },
  manual: { tone: "sky", label: "Manual" },
  startup: { tone: "violet", label: "Startup" },
};

const EVENT_KIND: Record<TicketEventKind, Look> = {
  created: { tone: "sky", label: "Created" },
  updated: { tone: "indigo", label: "Updated" },
  status_changed: { tone: "amber", label: "Status changed" },
  commented: { tone: "zinc", label: "Commented" },
  closed: { tone: "emerald", label: "Closed" },
};

function look<K extends string>(map: Record<K, Look>, value: string): Look {
  return (map as Record<string, Look | undefined>)[value] ?? { tone: "zinc", label: humanize(value) };
}

export function PulseStatusChip({ status }: { status: PulseStatus }) {
  const { tone, label } = look(PULSE_STATUS, status);
  return (
    <Chip tone={tone} dot pulsing={status === "running"}>
      {label}
    </Chip>
  );
}

export function TicketStatusChip({ status }: { status: TicketStatus }) {
  const { tone, label } = look(TICKET_STATUS, status);
  return <Chip tone={tone}>{label}</Chip>;
}

export function PriorityChip({ priority }: { priority: TicketPriority }) {
  const { tone, label } = look(PRIORITY, priority);
  return (
    <Chip tone={tone} title={`Priority: ${label}`}>
      {label}
    </Chip>
  );
}

export function ActionStatusChip({ status }: { status: ActionStatus }) {
  const { tone, label } = look(ACTION_STATUS, status);
  return (
    <Chip tone={tone} dot pulsing={status === "executing"}>
      {label}
    </Chip>
  );
}

export function SeverityChip({ severity }: { severity: FindingSeverity }) {
  const { tone, label } = look(SEVERITY, severity);
  return <Chip tone={tone}>{label}</Chip>;
}

export function RiskChip({ risk }: { risk: ActionRisk }) {
  const { tone, label } = look(RISK, risk);
  return <Chip tone={tone}>{label}</Chip>;
}

export function TriggerChip({ trigger }: { trigger: PulseTrigger }) {
  const { tone, label } = look(TRIGGER, trigger);
  return <Chip tone={tone}>{label}</Chip>;
}

export function EventKindChip({ kind }: { kind: TicketEventKind }) {
  const { tone, label } = look(EVENT_KIND, kind);
  return <Chip tone={tone}>{label}</Chip>;
}

export function LabelChip({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center rounded-md bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300 ring-1 ring-zinc-700 ring-inset">
      {label}
    </span>
  );
}

export function CountPill({ count, tone = "zinc" }: { count: number; tone?: Tone }) {
  return (
    <span
      className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ring-1 ring-inset ${TONE_CLASS[tone]}`}
    >
      {count}
    </span>
  );
}

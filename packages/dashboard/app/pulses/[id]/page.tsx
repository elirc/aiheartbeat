import Link from "next/link";
import { notFound } from "next/navigation";
import { ACTION_DEF_MAP } from "@pulse/shared";
import { getPulse, listActions, listFindings } from "@pulse/shared/db";
import {
  ActionStatusChip,
  EventKindChip,
  PulseStatusChip,
  RiskChip,
  SeverityChip,
  TriggerChip,
} from "@/components/chips";
import { SetupNotice } from "@/components/setup-notice";
import {
  Card,
  CodeBlock,
  EmptyState,
  ErrorBox,
  Meta,
  Mono,
  PageHeader,
  ProseText,
  TimeText,
} from "@/components/ui";
import { getPulseContext } from "@/lib/data";
import { formatCost, formatDuration, humanize, prettyJson } from "@/lib/format";
import { listTicketEventsByPulse } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function PulseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const pulseId = Number(id);

  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { db } = result.ctx;

  if (!Number.isInteger(pulseId) || pulseId <= 0) notFound();
  const pulse = getPulse(db, pulseId);
  if (!pulse) notFound();

  const now = Date.now();
  const findings = listFindings(db, { pulseId, limit: 200 });
  const actions = listActions(db, { pulseId, limit: 200 });
  const events = listTicketEventsByPulse(db, pulseId);
  const elapsedMs =
    pulse.status === "running" ? now - Date.parse(pulse.startedAt) : pulse.durationMs;

  return (
    <>
      <PageHeader
        title={`Pulse #${pulse.id}`}
        description={
          pulse.status === "running"
            ? "This pulse is still in flight — the daemon updates the row when it finishes."
            : "A single heartbeat: what the agent looked at, wrote down, and proposed."
        }
        actions={
          <Link href="/pulses" className="text-xs text-sky-400 hover:text-sky-300">
            ← All pulses
          </Link>
        }
      />

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <PulseStatusChip status={pulse.status} />
        <TriggerChip trigger={pulse.trigger} />
      </div>

      <div className="space-y-6">
        <Card title="Summary">
          <Meta
            items={[
              { label: "Started", value: <TimeText iso={pulse.startedAt} nowMs={now} /> },
              {
                label: "Finished",
                value: pulse.finishedAt ? <TimeText iso={pulse.finishedAt} nowMs={now} /> : "—",
              },
              { label: "Duration", value: formatDuration(elapsedMs) },
              { label: "Turns", value: pulse.numTurns ?? "—" },
              { label: "Cost", value: formatCost(pulse.costUsd) },
              { label: "Findings", value: findings.length },
              { label: "Actions", value: actions.length },
              { label: "Ticket events", value: events.length },
            ]}
          />
          <div className="mt-4">
            {pulse.summary ? (
              <ProseText text={pulse.summary} />
            ) : (
              <p className="text-sm text-zinc-500">No summary was recorded for this pulse.</p>
            )}
          </div>
          {pulse.error ? (
            <div className="mt-4">
              <ErrorBox title={`${humanize(pulse.status)} detail`} detail={pulse.error} />
            </div>
          ) : null}
        </Card>

        <Card title="Findings" subtitle={`${findings.length} recorded`}>
          {findings.length === 0 ? (
            <EmptyState title="No findings" hint="The agent did not flag anything in this pulse." />
          ) : (
            <ul className="space-y-3">
              {findings.map((finding) => (
                <li key={finding.id} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityChip severity={finding.severity} />
                    <span className="text-sm font-medium text-zinc-100">{finding.title}</span>
                  </div>
                  {finding.detail ? <ProseText className="mt-2" text={finding.detail} /> : null}
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                    {finding.playbook ? <Mono>playbook: {finding.playbook}</Mono> : null}
                    {finding.ticketKey ? (
                      <Link
                        href={`/tickets/${encodeURIComponent(finding.ticketKey)}`}
                        className="font-mono text-sky-400 hover:text-sky-300"
                      >
                        {finding.ticketKey}
                      </Link>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Ticket activity" subtitle="Ticket memory written by this pulse">
          {events.length === 0 ? (
            <EmptyState title="No ticket changes" hint="This pulse created, updated or closed no tickets." />
          ) : (
            <ul className="divide-y divide-zinc-800">
              {events.map((event) => (
                <li key={event.id} className="flex flex-wrap items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                  <EventKindChip kind={event.kind} />
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/tickets/${encodeURIComponent(event.ticketKey)}`}
                      className="font-mono text-[13px] text-sky-400 hover:text-sky-300"
                    >
                      {event.ticketKey}
                    </Link>
                    <span className="ml-2 text-sm text-zinc-300">{event.ticketTitle}</span>
                    {event.detail ? (
                      <p className="mt-0.5 text-xs whitespace-pre-wrap text-zinc-500">{event.detail}</p>
                    ) : null}
                  </div>
                  <TimeText iso={event.createdAt} nowMs={now} className="text-xs text-zinc-500" />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Proposed actions" subtitle={`${actions.length} proposed`}>
          {actions.length === 0 ? (
            <EmptyState title="No actions" hint="The agent proposed nothing to execute in this pulse." />
          ) : (
            <ul className="space-y-3">
              {actions.map((action) => {
                const def = ACTION_DEF_MAP.get(action.type);
                return (
                  <li
                    key={action.id}
                    id={`action-${action.id}`}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-100">
                        {def?.title ?? humanize(action.type)}
                      </span>
                      <ActionStatusChip status={action.status} />
                      <RiskChip risk={action.risk} />
                      <Mono className="text-zinc-500">{action.type}</Mono>
                    </div>
                    {action.reason ? (
                      <p className="mt-2 text-sm text-zinc-400">{action.reason}</p>
                    ) : null}
                    <details className="mt-2">
                      <summary className="text-xs text-zinc-500 hover:text-zinc-300">Parameters</summary>
                      <CodeBlock className="mt-2" maxHeight="max-h-64" text={prettyJson(action.params)} />
                    </details>
                    {action.result ? (
                      <div className="mt-2 rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-2">
                        <p className="text-xs font-semibold tracking-wide text-emerald-300 uppercase">Result</p>
                        <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs whitespace-pre-wrap text-emerald-200">
                          {action.result}
                        </pre>
                      </div>
                    ) : null}
                    {action.error ? (
                      <div className="mt-2">
                        <ErrorBox title="Error" detail={action.error} />
                      </div>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                      <span>
                        proposed <TimeText iso={action.createdAt} nowMs={now} />
                      </span>
                      {action.decidedAt ? (
                        <span>
                          decided <TimeText iso={action.decidedAt} nowMs={now} />
                        </span>
                      ) : null}
                      {action.executedAt ? (
                        <span>
                          executed <TimeText iso={action.executedAt} nowMs={now} />
                        </span>
                      ) : null}
                      {action.status === "pending_approval" ? (
                        <Link href="/approvals" className="text-sky-400 hover:text-sky-300">
                          decide →
                        </Link>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Raw exchange" subtitle="Exactly what was sent to and returned by Claude Code">
          <details>
            <summary className="text-sm text-zinc-400 hover:text-zinc-200">
              Prompt {pulse.prompt ? `(${pulse.prompt.length.toLocaleString("en-US")} chars)` : "(not recorded)"}
            </summary>
            <CodeBlock className="mt-3" text={pulse.prompt ?? "No prompt was stored for this pulse."} />
          </details>
          <details className="mt-3">
            <summary className="text-sm text-zinc-400 hover:text-zinc-200">
              Raw response{" "}
              {pulse.rawResponse ? `(${pulse.rawResponse.length.toLocaleString("en-US")} chars)` : "(not recorded)"}
            </summary>
            <CodeBlock
              className="mt-3"
              text={pulse.rawResponse ?? "No raw response was stored for this pulse."}
            />
          </details>
        </Card>
      </div>
    </>
  );
}

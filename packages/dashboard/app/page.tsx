import Link from "next/link";
import { ACTION_DEF_MAP, META_KEYS, OPEN_TICKET_STATUSES } from "@pulse/shared";
import {
  countActions,
  countTickets,
  getLastFinishedPulse,
  getMeta,
  getRunningPulse,
  hasPendingPulseRequest,
  listActions,
  listFindings,
} from "@pulse/shared/db";
import { ActionStatusChip, PulseStatusChip, SeverityChip, TriggerChip } from "@/components/chips";
import { NoticeBanner } from "@/components/notice";
import { SetupNotice } from "@/components/setup-notice";
import {
  Card,
  EmptyState,
  ErrorBox,
  Meta,
  Mono,
  PageHeader,
  ProseText,
  Stat,
  TimeText,
  buttonPrimary,
} from "@/components/ui";
import { requestPulseNow } from "@/lib/actions";
import { getPulseContext } from "@/lib/data";
import { excerpt, formatAbsolute, formatDuration, humanize } from "@/lib/format";
import { computeDaemonStatus } from "@/lib/status";

export const dynamic = "force-dynamic";

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const notice = Array.isArray(params.notice) ? params.notice[0] : params.notice;

  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { db, config } = result.ctx;

  const now = Date.now();
  const running = getRunningPulse(db);
  const lastFinished = getLastFinishedPulse(db);
  const current = running ?? lastFinished;
  const openTickets = countTickets(db, [...OPEN_TICKET_STATUSES]);
  const pendingApprovals = countActions(db, ["pending_approval"]);
  const pendingQueue = listActions(db, { statuses: ["pending_approval"], limit: 5 });
  const recentFindings = listFindings(db, { limit: 50 });
  const criticalFindings = recentFindings.filter((f) => f.severity === "critical").length;
  const warningFindings = recentFindings.filter((f) => f.severity === "warning").length;
  const pulseQueued = hasPendingPulseRequest(db);
  const daemon = computeDaemonStatus(getMeta(db, META_KEYS.daemonHeartbeatAt), now);
  const daemonPid = getMeta(db, META_KEYS.daemonPid);
  const daemonStartedAt = getMeta(db, META_KEYS.daemonStartedAt);

  return (
    <>
      <PageHeader
        title="Overview"
        description={`Watching ${config.repo.owner}/${config.repo.name} — every pulse investigates read-only and proposes work.`}
        actions={
          <form action={requestPulseNow}>
            <button type="submit" className={buttonPrimary}>
              Run pulse now
            </button>
          </form>
        }
      />

      <NoticeBanner code={notice} />

      {pulseQueued ? (
        <div className="mb-5 rounded-lg border border-sky-900/60 bg-sky-950/30 px-4 py-3 text-sm text-sky-200">
          A manual pulse is queued. The daemon consumes requests on its poll loop (~10s) — it will
          start as soon as no other pulse is running.
        </div>
      ) : null}

      {daemon.state !== "online" ? (
        <div className="mb-5 rounded-lg border border-amber-900/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-200">
          {daemon.state === "never"
            ? "The daemon has never checked in. Start it with npm run daemon — nothing (pulses, approved actions) executes without it."
            : `The daemon has not checked in since ${formatAbsolute(daemon.heartbeatAt)}. Approved actions and queued pulses will not run until it is back.`}
        </div>
      ) : null}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Open tickets" value={openTickets} href="/tickets" hint="open · in progress · blocked" />
        <Stat
          label="Pending approvals"
          value={pendingApprovals}
          href="/approvals"
          hint={pendingApprovals > 0 ? "waiting on you" : "nothing to decide"}
        />
        <Stat
          label="Recent findings"
          value={recentFindings.length}
          href={current ? `/pulses/${current.id}` : "/pulses"}
          hint={`${criticalFindings} critical · ${warningFindings} warning`}
        />
        <Stat
          label="Daemon"
          value={
            daemon.state === "online" ? "Online" : daemon.state === "offline" ? "Offline" : "Never run"
          }
          hint={
            daemonPid
              ? `pid ${daemonPid}${daemonStartedAt ? ` · up since ${formatAbsolute(daemonStartedAt)}` : ""}`
              : "no pid recorded"
          }
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title={running ? "Pulse in flight" : "Last pulse"}
          actions={
            current ? (
              <Link href={`/pulses/${current.id}`} className="text-xs text-sky-400 hover:text-sky-300">
                View details →
              </Link>
            ) : null
          }
        >
          {current ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Mono className="text-zinc-500">#{current.id}</Mono>
                <PulseStatusChip status={current.status} />
                <TriggerChip trigger={current.trigger} />
              </div>
              <Meta
                items={[
                  {
                    label: "Started",
                    value: <TimeText iso={current.startedAt} nowMs={now} />,
                  },
                  {
                    label: current.status === "running" ? "Running for" : "Duration",
                    value:
                      current.status === "running"
                        ? formatDuration(now - Date.parse(current.startedAt))
                        : formatDuration(current.durationMs),
                  },
                  { label: "Turns", value: current.numTurns ?? "—" },
                ]}
              />
              {current.summary ? (
                <ProseText text={current.summary} />
              ) : (
                <p className="text-sm text-zinc-500">
                  {current.status === "running" ? "No summary yet — the pulse is still working." : "No summary recorded."}
                </p>
              )}
              {current.error ? <ErrorBox title="Pulse error" detail={current.error} /> : null}
            </div>
          ) : (
            <EmptyState
              title="No pulses yet"
              hint="Start the daemon (npm run daemon) or press “Run pulse now” to queue the first one."
            />
          )}
        </Card>

        <Card
          title="Awaiting approval"
          subtitle="Risky actions never run until you approve them"
          actions={
            <Link href="/approvals" className="text-xs text-sky-400 hover:text-sky-300">
              All approvals →
            </Link>
          }
        >
          {pendingQueue.length === 0 ? (
            <EmptyState title="Nothing waiting" hint="Safe actions execute automatically; risky ones land here." />
          ) : (
            <ul className="space-y-3">
              {pendingQueue.map((action) => {
                const def = ACTION_DEF_MAP.get(action.type);
                return (
                  <li key={action.id} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-100">
                        {def?.title ?? humanize(action.type)}
                      </span>
                      <ActionStatusChip status={action.status} />
                    </div>
                    <Mono className="mt-1 block text-zinc-500">{action.type}</Mono>
                    {action.reason ? (
                      <p className="mt-1 text-xs text-zinc-400">{excerpt(action.reason, 160)}</p>
                    ) : null}
                    <div className="mt-2 flex items-center gap-3 text-xs text-zinc-500">
                      <TimeText iso={action.createdAt} nowMs={now} />
                      <Link href={`/pulses/${action.pulseId}`} className="text-sky-400 hover:text-sky-300">
                        pulse #{action.pulseId}
                      </Link>
                      <Link href="/approvals" className="text-sky-400 hover:text-sky-300">
                        decide →
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Recent findings" className="lg:col-span-2">
          {recentFindings.length === 0 ? (
            <EmptyState title="No findings recorded yet" hint="Findings are what the agent noticed during a pulse." />
          ) : (
            <ul className="divide-y divide-zinc-800">
              {recentFindings.slice(0, 8).map((finding) => (
                <li key={finding.id} className="flex flex-wrap items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                  <SeverityChip severity={finding.severity} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-zinc-200">{finding.title}</p>
                    {finding.detail ? (
                      <p className="mt-0.5 text-xs text-zinc-500">{excerpt(finding.detail, 180)}</p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    {finding.ticketKey ? (
                      <Link
                        href={`/tickets/${encodeURIComponent(finding.ticketKey)}`}
                        className="font-mono text-sky-400 hover:text-sky-300"
                      >
                        {finding.ticketKey}
                      </Link>
                    ) : null}
                    <Link href={`/pulses/${finding.pulseId}`} className="font-mono text-zinc-500 hover:text-zinc-300">
                      #{finding.pulseId}
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

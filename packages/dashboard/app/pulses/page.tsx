import Link from "next/link";
import { listPulses } from "@pulse/shared/db";
import { PulseStatusChip, TriggerChip } from "@/components/chips";
import { SetupNotice } from "@/components/setup-notice";
import { Card, EmptyState, Mono, PageHeader, TimeText, buttonGhost } from "@/components/ui";
import { getPulseContext } from "@/lib/data";
import { excerpt, formatDuration } from "@/lib/format";
import { resolvePage } from "@/lib/status";
import { tallyByPulse } from "@/lib/queries";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

export default async function PulsesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = resolvePage(params.page);

  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { db } = result.ctx;

  const now = Date.now();
  // Fetch one extra row to know whether a next page exists (no COUNT needed).
  const rows = listPulses(db, { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE });
  const pulses = rows.slice(0, PAGE_SIZE);
  const hasNext = rows.length > PAGE_SIZE;
  const tallies = tallyByPulse(db, pulses.map((p) => p.id));

  return (
    <>
      <PageHeader
        title="Pulses"
        description="Every heartbeat: what triggered it, how it ended, and what it produced."
      />

      <Card>
        {pulses.length === 0 ? (
          <EmptyState
            title={page === 1 ? "No pulses recorded yet" : "Nothing on this page"}
            hint={
              page === 1 ? (
                "The daemon runs one per hour by default; you can also queue one from the overview."
              ) : (
                <Link href="/pulses" className="text-sky-400 hover:text-sky-300">
                  Back to the first page
                </Link>
              )
            }
          />
        ) : (
          <div className="-mx-4 overflow-x-auto">
            <table className="w-full min-w-[56rem] text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-800 text-xs tracking-wide text-zinc-500 uppercase">
                  <th className="px-4 py-2 font-medium">Pulse</th>
                  <th className="px-4 py-2 font-medium">Trigger</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Started</th>
                  <th className="px-4 py-2 font-medium">Duration</th>
                  <th className="px-4 py-2 font-medium">Summary</th>
                  <th className="px-4 py-2 text-right font-medium">F / A</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {pulses.map((pulse) => (
                  <tr key={pulse.id} className="transition-colors hover:bg-zinc-900/50">
                    <td className="px-4 py-3 align-top">
                      <Link href={`/pulses/${pulse.id}`} className="font-mono text-[13px] text-sky-400 hover:text-sky-300">
                        #{pulse.id}
                      </Link>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <TriggerChip trigger={pulse.trigger} />
                    </td>
                    <td className="px-4 py-3 align-top">
                      <PulseStatusChip status={pulse.status} />
                    </td>
                    <td className="px-4 py-3 align-top text-zinc-400">
                      <TimeText iso={pulse.startedAt} nowMs={now} />
                    </td>
                    <td className="px-4 py-3 align-top text-zinc-400 tabular-nums">
                      {pulse.status === "running"
                        ? formatDuration(now - Date.parse(pulse.startedAt))
                        : formatDuration(pulse.durationMs)}
                    </td>
                    <td className="max-w-md px-4 py-3 align-top text-zinc-300">
                      {pulse.summary ? (
                        excerpt(pulse.summary, 160)
                      ) : pulse.error ? (
                        <span className="text-red-300">{excerpt(pulse.error, 120)}</span>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right align-top">
                      <Mono className="text-zinc-400">
                        {tallies.findings.get(pulse.id) ?? 0} / {tallies.actions.get(pulse.id) ?? 0}
                      </Mono>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {page > 1 || hasNext ? (
        <div className="mt-4 flex items-center justify-between">
          {page > 1 ? (
            <Link href={page === 2 ? "/pulses" : `/pulses?page=${page - 1}`} className={buttonGhost}>
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="text-xs text-zinc-500">Page {page}</span>
          {hasNext ? (
            <Link href={`/pulses?page=${page + 1}`} className={buttonGhost}>
              Older →
            </Link>
          ) : (
            <span />
          )}
        </div>
      ) : null}
    </>
  );
}

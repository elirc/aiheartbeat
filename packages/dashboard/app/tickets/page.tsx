import Link from "next/link";
import { TICKET_PRIORITIES } from "@pulse/shared";
import { countTickets, listTickets } from "@pulse/shared/db";
import { LabelChip, PriorityChip, TicketStatusChip } from "@/components/chips";
import { NoticeBanner } from "@/components/notice";
import { SetupNotice } from "@/components/setup-notice";
import {
  Card,
  EmptyState,
  Mono,
  PageHeader,
  TimeText,
  buttonGhost,
  buttonPrimary,
  inputClass,
} from "@/components/ui";
import { createTicketAction } from "@/lib/actions";
import { getPulseContext } from "@/lib/data";
import { excerpt, humanize } from "@/lib/format";
import { TICKET_FILTERS, firstParam, resolvePage, resolveTicketFilter } from "@/lib/status";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

function tabHref(key: string, page = 1): string {
  const parts: string[] = [];
  if (key !== "active") parts.push(`status=${key}`);
  if (page > 1) parts.push(`page=${page}`);
  return parts.length > 0 ? `/tickets?${parts.join("&")}` : "/tickets";
}

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filter = resolveTicketFilter(params.status);
  const page = resolvePage(params.page);
  const notice = firstParam(params.notice);

  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { db } = result.ctx;

  const now = Date.now();
  const counts = new Map<string, number>(
    TICKET_FILTERS.map((f) => [f.key, countTickets(db, f.statuses ? [...f.statuses] : undefined)]),
  );
  const rows = listTickets(db, {
    statuses: filter.statuses ? [...filter.statuses] : undefined,
    limit: PAGE_SIZE + 1,
    offset: (page - 1) * PAGE_SIZE,
  });
  const tickets = rows.slice(0, PAGE_SIZE);
  const hasNext = rows.length > PAGE_SIZE;

  return (
    <>
      <PageHeader
        title="Tickets"
        description="The agent's long-term memory. Every pulse sees the open ones before proposing new work."
      />

      <NoticeBanner code={notice} />

      <div className="mb-4 flex flex-wrap gap-2">
        {TICKET_FILTERS.map((f) => {
          const active = f.key === filter.key;
          return (
            <Link
              key={f.key}
              href={tabHref(f.key)}
              aria-current={active ? "page" : undefined}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "border-sky-500/40 bg-sky-500/10 text-sky-200"
                  : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
              }`}
            >
              {f.label}
              <span className="tabular-nums opacity-70">{counts.get(f.key) ?? 0}</span>
            </Link>
          );
        })}
      </div>

      <details className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900/40">
        <summary className="px-4 py-3 text-sm font-medium text-zinc-300 hover:text-zinc-100">
          New ticket
        </summary>
        <form action={createTicketAction} className="space-y-3 border-t border-zinc-800 p-4">
          <div>
            <label htmlFor="new-title" className="mb-1 block text-xs font-medium text-zinc-400">
              Title
            </label>
            <input
              id="new-title"
              name="title"
              required
              maxLength={300}
              placeholder="Investigate flaky CI on main"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="new-body" className="mb-1 block text-xs font-medium text-zinc-400">
              Body
            </label>
            <textarea
              id="new-body"
              name="body"
              rows={4}
              maxLength={20_000}
              placeholder="Context the agent should carry into future pulses…"
              className={inputClass}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-priority" className="mb-1 block text-xs font-medium text-zinc-400">
                Priority
              </label>
              <select id="new-priority" name="priority" defaultValue="medium" className={inputClass}>
                {TICKET_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {humanize(p)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-labels" className="mb-1 block text-xs font-medium text-zinc-400">
                Labels <span className="text-zinc-600">(comma separated)</span>
              </label>
              <input id="new-labels" name="labels" placeholder="ci, flaky" className={inputClass} />
            </div>
          </div>
          <button type="submit" className={buttonPrimary}>
            Create ticket
          </button>
        </form>
      </details>

      <Card title={`${filter.label} tickets`} subtitle={`${counts.get(filter.key) ?? 0} total`}>
        {tickets.length === 0 ? (
          <EmptyState
            title={page === 1 ? `No ${filter.label.toLowerCase()} tickets` : "Nothing on this page"}
            hint={
              page === 1 ? (
                "Tickets are created by pulses, or by you with the form above."
              ) : (
                <Link href={tabHref(filter.key)} className="text-sky-400 hover:text-sky-300">
                  Back to the first page
                </Link>
              )
            }
          />
        ) : (
          <ul className="divide-y divide-zinc-800">
            {tickets.map((ticket) => (
              <li key={ticket.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/tickets/${encodeURIComponent(ticket.key)}`}
                    className="font-mono text-[13px] text-sky-400 hover:text-sky-300"
                  >
                    {ticket.key}
                  </Link>
                  <Link
                    href={`/tickets/${encodeURIComponent(ticket.key)}`}
                    className="text-sm font-medium text-zinc-100 hover:text-white"
                  >
                    {ticket.title}
                  </Link>
                  <TicketStatusChip status={ticket.status} />
                  <PriorityChip priority={ticket.priority} />
                  {ticket.labels.map((label) => (
                    <LabelChip key={label} label={label} />
                  ))}
                </div>
                {ticket.body ? (
                  <p className="mt-1 text-xs text-zinc-500">{excerpt(ticket.body, 180)}</p>
                ) : null}
                <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                  <span>
                    updated <TimeText iso={ticket.updatedAt} nowMs={now} />
                  </span>
                  {ticket.createdByPulseId ? (
                    <Link
                      href={`/pulses/${ticket.createdByPulseId}`}
                      className="text-zinc-500 hover:text-zinc-300"
                    >
                      <Mono>opened by pulse #{ticket.createdByPulseId}</Mono>
                    </Link>
                  ) : (
                    <Mono className="text-zinc-600">opened by a human</Mono>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {page > 1 || hasNext ? (
        <div className="mt-4 flex items-center justify-between">
          {page > 1 ? (
            <Link href={tabHref(filter.key, page - 1)} className={buttonGhost}>
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="text-xs text-zinc-500">Page {page}</span>
          {hasNext ? (
            <Link href={tabHref(filter.key, page + 1)} className={buttonGhost}>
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

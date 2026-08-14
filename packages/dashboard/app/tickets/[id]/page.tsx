import Link from "next/link";
import { getTicketByKey, listTicketEvents } from "@pulse/shared/db";
import { EventKindChip, LabelChip, PriorityChip, TicketStatusChip } from "@/components/chips";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { NoticeBanner } from "@/components/notice";
import { SetupNotice } from "@/components/setup-notice";
import {
  Card,
  EmptyState,
  Meta,
  Mono,
  PageHeader,
  ProseText,
  TimeText,
  buttonDanger,
  buttonPrimary,
  buttonSuccess,
  inputClass,
} from "@/components/ui";
import { addTicketComment, closeTicketAction } from "@/lib/actions";
import { getPulseContext } from "@/lib/data";
import { firstParam } from "@/lib/status";

export const dynamic = "force-dynamic";

export default async function TicketDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const notice = firstParam(query.notice);

  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { db } = result.ctx;

  // Accept both "PL-12" and a bare "12" so links from anywhere resolve.
  const ticket = getTicketByKey(db, id) ?? (/^\d+$/.test(id) ? getTicketByKey(db, `PL-${id}`) : undefined);

  if (!ticket) {
    return (
      <>
        <PageHeader title="Ticket not found" />
        <Card>
          <EmptyState
            title={`No ticket with key ${id}`}
            hint={
              <>
                It may have been referenced by a pulse but never created.{" "}
                <Link href="/tickets" className="text-sky-400 hover:text-sky-300">
                  Back to all tickets
                </Link>
              </>
            }
          />
        </Card>
      </>
    );
  }

  const now = Date.now();
  const events = listTicketEvents(db, ticket.id);
  const closed = ticket.status === "done" || ticket.status === "wont_do";

  return (
    <>
      <PageHeader
        title={ticket.title}
        description={`Ticket ${ticket.key} — part of the agent's memory; open tickets are included in every pulse prompt.`}
        actions={
          <Link href="/tickets" className="text-xs text-sky-400 hover:text-sky-300">
            ← All tickets
          </Link>
        }
      />

      <NoticeBanner code={notice} />

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Mono className="text-zinc-400">{ticket.key}</Mono>
        <TicketStatusChip status={ticket.status} />
        <PriorityChip priority={ticket.priority} />
        {ticket.labels.map((label) => (
          <LabelChip key={label} label={label} />
        ))}
      </div>

      <div className="space-y-6">
        <Card title="Description">
          {ticket.body ? (
            <ProseText text={ticket.body} />
          ) : (
            <p className="text-sm text-zinc-500">No description.</p>
          )}
          <div className="mt-4 border-t border-zinc-800 pt-4">
            <Meta
              items={[
                { label: "Created", value: <TimeText iso={ticket.createdAt} nowMs={now} /> },
                { label: "Updated", value: <TimeText iso={ticket.updatedAt} nowMs={now} /> },
                {
                  label: "Closed",
                  value: ticket.closedAt ? <TimeText iso={ticket.closedAt} nowMs={now} /> : "—",
                },
                {
                  label: "Opened by",
                  value: ticket.createdByPulseId ? (
                    <Link
                      href={`/pulses/${ticket.createdByPulseId}`}
                      className="font-mono text-sky-400 hover:text-sky-300"
                    >
                      pulse #{ticket.createdByPulseId}
                    </Link>
                  ) : (
                    <span className="text-zinc-400">a human</span>
                  ),
                },
              ]}
            />
          </div>
        </Card>

        <Card title="Timeline" subtitle="Oldest first">
          {events.length === 0 ? (
            <EmptyState title="No events" hint="Every change to this ticket will show up here." />
          ) : (
            <ol className="space-y-3">
              {events.map((event) => (
                <li key={event.id} className="flex flex-wrap items-start gap-3">
                  <EventKindChip kind={event.kind} />
                  <div className="min-w-0 flex-1">
                    {event.detail ? (
                      <p className="text-sm whitespace-pre-wrap text-zinc-300">{event.detail}</p>
                    ) : (
                      <p className="text-sm text-zinc-500">—</p>
                    )}
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {event.pulseId ? (
                        <Link href={`/pulses/${event.pulseId}`} className="font-mono text-sky-400 hover:text-sky-300">
                          pulse #{event.pulseId}
                        </Link>
                      ) : (
                        <span className="font-mono text-zinc-600">human</span>
                      )}
                      <span className="mx-2 text-zinc-700">·</span>
                      <TimeText iso={event.createdAt} nowMs={now} />
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <Card title="Add a comment" subtitle="Comments are human notes the agent reads next pulse">
          <form action={addTicketComment} className="space-y-3">
            <input type="hidden" name="key" value={ticket.key} />
            <label htmlFor="comment-body" className="sr-only">
              Comment
            </label>
            <textarea
              id="comment-body"
              name="body"
              rows={3}
              required
              maxLength={10_000}
              placeholder="Add context, a decision, or a correction…"
              className={inputClass}
            />
            <button type="submit" className={buttonPrimary}>
              Add comment
            </button>
          </form>
        </Card>

        {closed ? (
          <Card title="Closed">
            <p className="text-sm text-zinc-400">
              This ticket is {ticket.status === "done" ? "done" : "marked won't do"}
              {ticket.closedAt ? (
                <>
                  {" "}
                  (<TimeText iso={ticket.closedAt} nowMs={now} />)
                </>
              ) : null}
              . Closed tickets are still shown to the agent for a while as recent history.
            </p>
          </Card>
        ) : (
          <Card title="Close ticket" subtitle="Records a closing event in the timeline">
            <form action={closeTicketAction} className="space-y-3">
              <input type="hidden" name="key" value={ticket.key} />
              <label htmlFor="close-comment" className="mb-1 block text-xs font-medium text-zinc-400">
                Closing comment <span className="text-zinc-600">(optional)</span>
              </label>
              <textarea
                id="close-comment"
                name="comment"
                rows={2}
                maxLength={10_000}
                placeholder="Why is this done?"
                className={inputClass}
              />
              <div className="flex flex-wrap gap-2">
                <ConfirmSubmit
                  name="resolution"
                  value="done"
                  className={buttonSuccess}
                  message={`Close ${ticket.key} as done?`}
                >
                  Close as done
                </ConfirmSubmit>
                <ConfirmSubmit
                  name="resolution"
                  value="wont_do"
                  className={buttonDanger}
                  message={`Close ${ticket.key} as won't do?`}
                >
                  Close as won&apos;t do
                </ConfirmSubmit>
              </div>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}

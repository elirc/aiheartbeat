import Link from "next/link";
import { ACTION_DEF_MAP, type ActionRow } from "@pulse/shared";
import { countActions, getAction, listActions } from "@pulse/shared/db";
import { ActionStatusChip, LabelChip, RiskChip } from "@/components/chips";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { NoticeBanner } from "@/components/notice";
import { SetupNotice } from "@/components/setup-notice";
import {
  Card,
  CodeBlock,
  EmptyState,
  ErrorBox,
  Mono,
  PageHeader,
  TimeText,
  buttonDanger,
  buttonSuccess,
} from "@/components/ui";
import { approveAction, rejectAction } from "@/lib/actions";
import { getPulseContext } from "@/lib/data";
import { humanize, prettyJson } from "@/lib/format";
import { recentActionIds } from "@/lib/queries";
import { firstParam } from "@/lib/status";

export const dynamic = "force-dynamic";

const HISTORY_LIMIT = 25;
const PENDING_LIMIT = 100;

/** Render one action parameter in a human-readable way. */
function ParamValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-zinc-600">none</span>;
    return (
      <span className="flex flex-wrap gap-1">
        {value.map((item, index) => (
          <LabelChip key={`${String(item)}-${index}`} label={String(item)} />
        ))}
      </span>
    );
  }
  if (value === null || value === undefined) return <span className="text-zinc-600">—</span>;
  if (typeof value === "object") {
    return <CodeBlock maxHeight="max-h-40" text={prettyJson(value)} />;
  }
  const text = String(value);
  if (text.includes("\n") || text.length > 120) {
    return (
      <pre className="max-h-56 overflow-auto rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-xs whitespace-pre-wrap text-zinc-300">
        {text}
      </pre>
    );
  }
  return <span className="text-sm text-zinc-200">{text}</span>;
}

function ParamTable({ params }: { params: Record<string, unknown> }) {
  const entries = Object.entries(params);
  if (entries.length === 0) {
    return <p className="text-sm text-zinc-500">No parameters.</p>;
  }
  return (
    <dl className="space-y-2">
      {entries.map(([key, value]) => (
        <div key={key} className="grid gap-1 sm:grid-cols-[8rem_1fr] sm:gap-3">
          <dt className="font-mono text-xs text-zinc-500">{key}</dt>
          <dd className="min-w-0">
            <ParamValue value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ActionHeading({ action }: { action: ActionRow }) {
  const def = ACTION_DEF_MAP.get(action.type);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-semibold text-zinc-100">{def?.title ?? humanize(action.type)}</span>
      <ActionStatusChip status={action.status} />
      <RiskChip risk={action.risk} />
      <Mono className="text-zinc-500">{action.type}</Mono>
      {def ? null : (
        <span className="text-xs text-amber-300">unknown action type — the daemon will refuse it</span>
      )}
    </div>
  );
}

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const notice = firstParam(params.notice);

  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { db, config } = result.ctx;

  const now = Date.now();
  // Oldest first: the daemon executes approved actions in this order. The count
  // is queried separately so the subtitle agrees with the sidebar badge and the
  // overview stat (both countActions) even when the queue is longer than one
  // page — otherwise a backlog silently looks 100 items deep forever.
  const pending = listActions(db, { statuses: ["pending_approval"], limit: PENDING_LIMIT });
  const pendingTotal = countActions(db, ["pending_approval"]);
  const pendingTruncated = pendingTotal > pending.length;
  // Newest first, and correct no matter how many actions exist (see queries.ts).
  const decided = recentActionIds(
    db,
    ["approved", "executing", "executed", "failed", "rejected", "skipped"],
    HISTORY_LIMIT,
  )
    .map((id) => getAction(db, id))
    .filter((action): action is ActionRow => action !== undefined);

  return (
    <>
      <PageHeader
        title="Approvals"
        description={`Risky actions against ${config.repo.owner}/${config.repo.name} wait here. The dashboard never runs gh — approving hands the action to the daemon.`}
      />

      <NoticeBanner code={notice} />

      <div className="space-y-6">
        <Card
          title="Pending"
          subtitle={`${pendingTotal} awaiting a decision (oldest first)`}
        >
          {pending.length === 0 ? (
            <EmptyState
              title="Nothing to approve"
              hint="Safe actions (comments, labels) execute automatically; risky ones (creating or closing issues and PRs) queue here."
            />
          ) : (
            <ul className="space-y-4">
              {pendingTruncated ? (
                <li className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-xs text-zinc-400">
                  Long queue — showing the first {pending.length} (oldest first) of {pendingTotal}.
                  Decide these and the next batch appears on reload.
                </li>
              ) : null}
              {pending.map((action) => (
                <li
                  key={action.id}
                  id={`action-${action.id}`}
                  className="rounded-lg border border-amber-900/40 bg-zinc-950/50 p-4"
                >
                  <ActionHeading action={action} />

                  {action.reason ? (
                    <p className="mt-2 text-sm whitespace-pre-wrap text-zinc-300">{action.reason}</p>
                  ) : (
                    <p className="mt-2 text-sm text-zinc-500">No reason given.</p>
                  )}

                  <div className="mt-3 rounded-md border border-zinc-800 bg-zinc-900/40 p-3">
                    <ParamTable params={action.params} />
                    <details className="mt-3">
                      <summary className="text-xs text-zinc-500 hover:text-zinc-300">Raw JSON</summary>
                      <CodeBlock className="mt-2" maxHeight="max-h-64" text={prettyJson(action.params)} />
                    </details>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                    <Mono>#{action.id}</Mono>
                    <span>
                      proposed <TimeText iso={action.createdAt} nowMs={now} />
                    </span>
                    <Link href={`/pulses/${action.pulseId}`} className="text-sky-400 hover:text-sky-300">
                      from pulse #{action.pulseId}
                    </Link>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <form action={approveAction}>
                      <input type="hidden" name="id" value={action.id} />
                      <ConfirmSubmit
                        className={buttonSuccess}
                        message={`Approve "${ACTION_DEF_MAP.get(action.type)?.title ?? action.type}"? The daemon will run it against ${config.repo.owner}/${config.repo.name}.`}
                      >
                        Approve
                      </ConfirmSubmit>
                    </form>
                    <form action={rejectAction}>
                      <input type="hidden" name="id" value={action.id} />
                      <ConfirmSubmit
                        className={buttonDanger}
                        message="Reject this action? It will never be executed."
                      >
                        Reject
                      </ConfirmSubmit>
                    </form>
                  </div>
                  <p className="mt-2 text-xs text-zinc-600">
                    Approved actions are picked up by the daemon&apos;s poll loop within ~10 seconds.
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recent decisions" subtitle={`Last ${HISTORY_LIMIT} decided or executed actions`}>
          {decided.length === 0 ? (
            <EmptyState title="No history yet" hint="Executed, failed, rejected and skipped actions land here." />
          ) : (
            <ul className="divide-y divide-zinc-800">
              {decided.map((action) => (
                <li key={action.id} id={`action-${action.id}`} className="py-3 first:pt-0 last:pb-0">
                  <ActionHeading action={action} />
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                    <Mono>#{action.id}</Mono>
                    <Link href={`/pulses/${action.pulseId}`} className="text-sky-400 hover:text-sky-300">
                      pulse #{action.pulseId}
                    </Link>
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
                  </div>
                  {action.reason ? (
                    <p className="mt-1 text-xs text-zinc-500">{action.reason}</p>
                  ) : null}
                  <details className="mt-2">
                    <summary className="text-xs text-zinc-500 hover:text-zinc-300">
                      Parameters{action.result ? " · result" : ""}
                      {action.error ? " · error" : ""}
                    </summary>
                    <div className="mt-2 space-y-2">
                      <CodeBlock maxHeight="max-h-56" text={prettyJson(action.params)} />
                      {action.result ? (
                        <div className="rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-2">
                          <p className="text-xs font-semibold tracking-wide text-emerald-300 uppercase">
                            Result
                          </p>
                          <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs whitespace-pre-wrap text-emerald-200">
                            {action.result}
                          </pre>
                        </div>
                      ) : null}
                      {action.error ? <ErrorBox title="Error" detail={action.error} /> : null}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

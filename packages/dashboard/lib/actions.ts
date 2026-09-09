"use server";

// Every mutation the dashboard can perform. Two rules govern this file:
//
//  1. The dashboard NEVER runs gh. Approving an action only flips its row to
//     'approved' via the guarded decideAction() UPDATE; the daemon's poll loop
//     claims and executes it within ~10 seconds.
//  2. Human ticket operations are recorded with pulseId undefined, so the
//     ticket timeline distinguishes agent work from human work.
//
// Feedback travels back as ?notice=<code> (see components/notice.tsx) because a
// plain <form action={...}> has no way to read a return value without client JS.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { TICKET_PRIORITIES, type TicketPriority } from "@pulse/shared";
import {
  closeTicket,
  commentTicket,
  createTicket,
  decideAction,
  getTicketByKey,
  hasPendingPulseRequest,
  requestPulse,
} from "@pulse/shared/db";
import { getPulseContext, type PulseContext } from "./data";
import { parseLabelsInput } from "./format";

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function ticketHref(key: string, notice: string): string {
  return `/tickets/${encodeURIComponent(key)}?notice=${notice}`;
}

/** Context or a redirect back to `fallback` with the no-config notice. */
function requireContext(fallback: string): PulseContext {
  const result = getPulseContext();
  if (!result.ok) {
    redirect(`${fallback}?notice=no-config`);
  }
  return result.ctx;
}

/** Queue a manual pulse. The daemon consumes the request on its next poll. */
export async function requestPulseNow(): Promise<void> {
  const { db } = requireContext("/automation");

  let alreadyPending: boolean;
  try {
    alreadyPending = hasPendingPulseRequest(db);
    if (!alreadyPending) requestPulse(db);
  } catch {
    redirect("/automation?notice=db-error");
  }

  revalidatePath("/automation");
  redirect(alreadyPending ? "/automation?notice=pulse-already-pending" : "/automation?notice=pulse-requested");
}

async function decide(formData: FormData, decision: "approved" | "rejected"): Promise<void> {
  const id = Number(field(formData, "id"));
  if (!Number.isInteger(id) || id <= 0) {
    redirect("/approvals?notice=bad-input");
  }
  const { db } = requireContext("/approvals");

  let changed: boolean;
  try {
    // Guarded UPDATE: only a row still in 'pending_approval' can be decided,
    // so a double submit (or two open tabs) cannot re-decide an action.
    changed = decideAction(db, id, decision);
  } catch {
    redirect("/approvals?notice=db-error");
  }

  revalidatePath("/approvals");
  revalidatePath("/");
  const notice = changed ? (decision === "approved" ? "action-approved" : "action-rejected") : "action-stale";
  redirect(`/approvals?notice=${notice}`);
}

export async function approveAction(formData: FormData): Promise<void> {
  await decide(formData, "approved");
}

export async function rejectAction(formData: FormData): Promise<void> {
  await decide(formData, "rejected");
}

/** Human comment on a ticket (pulseId undefined => attributed to "human"). */
export async function addTicketComment(formData: FormData): Promise<void> {
  const key = field(formData, "key").trim();
  if (key.length === 0) {
    redirect("/tickets?notice=bad-input");
  }
  const body = field(formData, "body").trim();
  if (body.length === 0) {
    redirect(ticketHref(key, "comment-empty"));
  }
  const { db } = requireContext("/tickets");

  let ok: boolean;
  try {
    ok = commentTicket(db, key, body.slice(0, 10_000));
  } catch {
    redirect(ticketHref(key, "db-error"));
  }

  revalidatePath("/tickets");
  revalidatePath(`/tickets/${key}`);
  redirect(ticketHref(key, ok ? "comment-added" : "ticket-missing"));
}

/** Close a ticket as done / wont_do, optionally with a closing comment. */
export async function closeTicketAction(formData: FormData): Promise<void> {
  const key = field(formData, "key").trim();
  const rawResolution = field(formData, "resolution");
  if (key.length === 0 || (rawResolution !== "done" && rawResolution !== "wont_do")) {
    redirect("/tickets?notice=bad-input");
  }
  const resolution: "done" | "wont_do" = rawResolution === "done" ? "done" : "wont_do";
  const comment = field(formData, "comment").trim();
  const { db } = requireContext("/tickets");

  let notice: string;
  try {
    const existing = getTicketByKey(db, key);
    if (!existing) {
      notice = "ticket-missing";
    } else if (existing.status === "done" || existing.status === "wont_do") {
      // Avoid a duplicate 'closed' event when two tabs close the same ticket.
      notice = "ticket-already-closed";
    } else {
      const row = closeTicket(db, key, resolution, comment.length > 0 ? comment : undefined);
      notice = row ? "ticket-closed" : "ticket-missing";
    }
  } catch {
    redirect(ticketHref(key, "db-error"));
  }

  revalidatePath("/tickets");
  revalidatePath(`/tickets/${key}`);
  revalidatePath("/");
  redirect(ticketHref(key, notice));
}

function parsePriority(raw: string): TicketPriority {
  return (TICKET_PRIORITIES as readonly string[]).includes(raw) ? (raw as TicketPriority) : "medium";
}

/** Create a ticket by hand (the agent sees it in the next pulse's prompt). */
export async function createTicketAction(formData: FormData): Promise<void> {
  const title = field(formData, "title").trim();
  if (title.length === 0) {
    redirect("/tickets?notice=title-required");
  }
  const { db } = requireContext("/tickets");

  let key: string;
  try {
    const row = createTicket(db, {
      title: title.slice(0, 300),
      body: field(formData, "body").trim().slice(0, 20_000),
      priority: parsePriority(field(formData, "priority")),
      labels: parseLabelsInput(field(formData, "labels")),
    });
    key = row.key;
  } catch {
    redirect("/tickets?notice=db-error");
  }

  revalidatePath("/tickets");
  revalidatePath("/");
  redirect(ticketHref(key, "ticket-created"));
}

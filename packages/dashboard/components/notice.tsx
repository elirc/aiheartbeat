// Server actions cannot return a value to a plain <form action={...}> without
// client JS, so they redirect back with ?notice=<code> and this banner explains
// what happened. One render, no client state.

export type NoticeTone = "info" | "success" | "warning" | "error";

interface NoticeSpec {
  tone: NoticeTone;
  text: string;
}

const NOTICES: Record<string, NoticeSpec> = {
  "pulse-requested": {
    tone: "success",
    text: "Pulse requested. The daemon picks up manual requests on its next poll (within ~10 seconds).",
  },
  "pulse-already-pending": {
    tone: "info",
    text: "A pulse request is already queued — the daemon has not consumed it yet.",
  },
  "action-approved": {
    tone: "success",
    text: "Action approved. The daemon will execute it via gh within ~10 seconds; the status updates here when it finishes.",
  },
  "action-rejected": {
    tone: "info",
    text: "Action rejected. It will never be executed.",
  },
  "action-stale": {
    tone: "warning",
    text: "That action was no longer pending approval — someone (or the daemon) already decided it. Nothing was changed.",
  },
  "ticket-created": { tone: "success", text: "Ticket created." },
  "comment-added": { tone: "success", text: "Comment added to the ticket timeline." },
  "comment-empty": { tone: "warning", text: "Nothing was added — the comment was empty." },
  "ticket-closed": { tone: "success", text: "Ticket closed." },
  "ticket-already-closed": {
    tone: "info",
    text: "That ticket was already closed — nothing was changed.",
  },
  "ticket-missing": { tone: "error", text: "No ticket with that key exists." },
  "title-required": { tone: "warning", text: "A ticket needs a title." },
  "bad-input": { tone: "error", text: "That request was malformed and was ignored." },
  "no-config": {
    tone: "error",
    text: "Pulse is not configured yet, so nothing was written. Run npm run pulse:init first.",
  },
  "db-error": {
    tone: "error",
    text: "The database rejected that write. Check that the daemon and dashboard point at the same pulse.db.",
  },
};

const TONE_CLASS: Record<NoticeTone, string> = {
  info: "border-sky-900/60 bg-sky-950/30 text-sky-200",
  success: "border-emerald-900/60 bg-emerald-950/30 text-emerald-200",
  warning: "border-amber-900/60 bg-amber-950/30 text-amber-200",
  error: "border-red-900/60 bg-red-950/30 text-red-200",
};

export function NoticeBanner({ code }: { code: string | undefined }) {
  if (!code) return null;
  const spec = NOTICES[code];
  if (!spec) return null;
  return (
    <div
      role="status"
      className={`mb-5 rounded-lg border px-4 py-3 text-sm ${TONE_CLASS[spec.tone]}`}
    >
      {spec.text}
    </div>
  );
}

export const NOTICE_CODES = Object.keys(NOTICES);

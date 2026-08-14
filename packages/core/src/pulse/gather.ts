import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { OPEN_TICKET_STATUSES, nowIso, type LoadedConfig, type TicketStatus } from "@pulse/shared";
import { countTickets, getLastFinishedPulse, listTickets } from "@pulse/shared/db";
import type { PromptInput } from "../prompt/build.js";

// Gathers everything one pulse needs to know before it starts: the agent's
// ticket memory, the previous pulse's summary, and the playbooks on disk.
// Pure I/O assembly — no prompt formatting happens here (that is build.ts).

export interface Playbook {
  name: string;
  content: string;
}

/** Statuses that count as "closed" for the recently-closed section. */
const CLOSED_TICKET_STATUSES: readonly TicketStatus[] = ["done", "wont_do"];

const PLAYBOOK_EXTENSION = ".md";

export interface GatherDeps {
  /** Clock override (ISO 8601 UTC). Default: nowIso from @pulse/shared. */
  now?: () => string;
  /** Playbook reader override, so tests need no fixture directory. */
  readPlaybooks?: (dir: string) => Playbook[];
}

/**
 * Read `*.md` playbooks from `dir`, sorted by filename so prompts are stable
 * across runs and machines. A missing (or unreadable) directory is not an
 * error — it simply means zero playbooks; the daemon must not die because
 * someone deleted a folder. Individual unreadable files are skipped.
 */
export function readPlaybooks(dir: string): Playbook[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(PLAYBOOK_EXTENSION))
    .map((e) => e.name)
    // Plain code-unit sort: deterministic everywhere, unlike locale collation.
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const playbooks: Playbook[] = [];
  for (const name of names) {
    let content: string;
    try {
      content = fs.readFileSync(path.join(dir, name), "utf8");
    } catch {
      continue; // unreadable file: skip rather than fail the pulse
    }
    playbooks.push({ name: name.slice(0, -PLAYBOOK_EXTENSION.length), content });
  }
  return playbooks;
}

/**
 * Assemble the PromptInput for a pulse from the stores plus the playbooks
 * directory. Ticket queries are already capped by the configured prompt limits
 * so a huge backlog can never blow up the prompt.
 */
export function gatherPromptInput(
  db: DatabaseSync,
  config: LoadedConfig,
  deps: GatherDeps = {},
): PromptInput {
  const now = deps.now ?? nowIso;
  const read = deps.readPlaybooks ?? readPlaybooks;

  const openTickets = listTickets(db, {
    statuses: [...OPEN_TICKET_STATUSES],
    limit: config.limits.maxOpenTicketsInPrompt,
  });

  const recentlyClosed =
    config.limits.maxClosedTicketsInPrompt > 0
      ? listTickets(db, {
          statuses: [...CLOSED_TICKET_STATUSES],
          limit: config.limits.maxClosedTicketsInPrompt,
        })
      : [];

  // The queries above are capped by the prompt limits, so their lengths cannot
  // reveal a backlog. Count the real totals separately: the prompt needs them
  // to tell the model how much of its memory is hidden (otherwise it re-files
  // duplicates of tickets it was never shown).
  const totalOpenTickets = countTickets(db, [...OPEN_TICKET_STATUSES]);
  const totalClosedTickets = countTickets(db, [...CLOSED_TICKET_STATUSES]);

  const input: PromptInput = {
    repo: { owner: config.repo.owner, name: config.repo.name },
    nowIso: now(),
    openTickets,
    recentlyClosed,
    totalOpenTickets,
    totalClosedTickets,
    playbooks: read(config.playbooksPath),
    limits: config.limits,
  };

  const last = getLastFinishedPulse(db);
  if (last) {
    // An errored/timed-out pulse has no summary; its error is the useful
    // context ("last time you crashed doing X"), so surface that instead.
    input.lastPulse = {
      summary: last.summary ?? last.error ?? "(no summary recorded)",
      finishedAt: last.finishedAt ?? last.startedAt,
      status: last.status,
    };
  }
  return input;
}

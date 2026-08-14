import type { Metadata } from "next";
import Link from "next/link";
import { META_KEYS } from "@pulse/shared";
import { countActions, countTickets, getMeta } from "@pulse/shared/db";
import { NavLinks, type NavItem } from "@/components/nav-links";
import { Chip } from "@/components/chips";
import { getPulseContext } from "@/lib/data";
import { computeDaemonStatus, type DaemonState } from "@/lib/status";
import { formatAbsolute, formatRelative } from "@/lib/format";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pulse",
  description: "Local loop orchestrator with ticket memory",
};

// The sidebar reads live counts, so nothing in this tree may be prerendered.
export const dynamic = "force-dynamic";

interface Shell {
  pendingApprovals: number;
  openTickets: number;
  daemonState: DaemonState;
  heartbeatAt: string | null;
  repoLabel: string | null;
  configured: boolean;
}

function readShell(): Shell {
  const empty: Shell = {
    pendingApprovals: 0,
    openTickets: 0,
    daemonState: "never",
    heartbeatAt: null,
    repoLabel: null,
    configured: false,
  };
  const result = getPulseContext();
  if (!result.ok) return empty;
  const { db, config } = result.ctx;
  try {
    const status = computeDaemonStatus(getMeta(db, META_KEYS.daemonHeartbeatAt));
    return {
      pendingApprovals: countActions(db, ["pending_approval"]),
      openTickets: countTickets(db, ["open", "in_progress", "blocked"]),
      daemonState: status.state,
      heartbeatAt: status.heartbeatAt,
      repoLabel: `${config.repo.owner}/${config.repo.name}`,
      configured: true,
    };
  } catch {
    return { ...empty, repoLabel: `${config.repo.owner}/${config.repo.name}` };
  }
}

function DaemonBadge({ state, heartbeatAt }: { state: DaemonState; heartbeatAt: string | null }) {
  if (state === "online") {
    return (
      <Chip tone="emerald" dot pulsing title={`Last heartbeat: ${formatAbsolute(heartbeatAt)}`}>
        Daemon online
      </Chip>
    );
  }
  if (state === "offline") {
    return (
      <Chip tone="red" dot title={`Last heartbeat: ${formatAbsolute(heartbeatAt)}`}>
        Daemon offline · {formatRelative(heartbeatAt)}
      </Chip>
    );
  }
  return (
    <Chip tone="zinc" dot title="No daemon heartbeat has ever been recorded">
      Daemon never started
    </Chip>
  );
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const shell = readShell();
  const items: NavItem[] = [
    { href: "/", label: "Overview" },
    { href: "/pulses", label: "Pulses" },
    { href: "/tickets", label: "Tickets", badge: shell.openTickets },
    { href: "/approvals", label: "Approvals", badge: shell.pendingApprovals },
    { href: "/playbooks", label: "Playbooks" },
  ];

  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col md:flex-row">
          <aside className="shrink-0 border-b border-zinc-800 md:w-60 md:border-r md:border-b-0">
            <div className="flex flex-col gap-4 p-4 md:sticky md:top-0 md:h-screen">
              <Link href="/" className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 rounded-full bg-sky-400 shadow-[0_0_12px_2px_rgba(56,189,248,0.6)]"
                />
                <span className="text-lg font-semibold tracking-tight text-zinc-50">Pulse</span>
              </Link>

              <p
                className="truncate font-mono text-xs text-zinc-500"
                title={shell.repoLabel ?? "no repo configured"}
              >
                {shell.repoLabel ?? "no repo configured"}
              </p>

              <NavLinks items={items} />

              <div className="mt-auto space-y-2 pt-4">
                <DaemonBadge state={shell.daemonState} heartbeatAt={shell.heartbeatAt} />
                {shell.pendingApprovals > 0 ? (
                  <Link href="/approvals" className="block">
                    <Chip tone="amber">
                      {shell.pendingApprovals} awaiting approval
                    </Chip>
                  </Link>
                ) : null}
                {shell.configured ? null : (
                  <p className="text-xs text-zinc-600">Not configured yet</p>
                )}
              </div>
            </div>
          </aside>

          <main className="min-w-0 flex-1 px-4 py-6 md:px-8">{children}</main>
        </div>
      </body>
    </html>
  );
}

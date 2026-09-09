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
import "./workspace.css";
import { Icon } from "@/components/workspace-icons";

export const metadata: Metadata = {
  title: "Pulse",
  description: "Your personal workspace for projects, job applications, and daily progress",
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
    { href: "/automation", label: "Overview" },
    { href: "/pulses", label: "Pulses" },
    { href: "/tickets", label: "Tickets", badge: shell.openTickets },
    { href: "/approvals", label: "Approvals", badge: shell.pendingApprovals },
    { href: "/playbooks", label: "Playbooks" },
  ];

  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <div className="app-shell">
          <aside className="app-sidebar">
            <div className="app-sidebar-inner">
              <Link href="/" className="app-brand">
                <span className="app-logo"><Icon name="pulse" size={25} /></span>
                <span>pulse<span className="app-brand-dot">.</span></span>
              </Link>
              <div className="app-workspace-name"><span className="app-personal-avatar">P</span><span>Personal workspace<small>Build a little. Grow a little.</small></span></div>
              <p className="app-nav-label">WORKSPACE</p>
              <NavLinks items={[
                { href: "/", label: "Today", icon: "sun" },
                { href: "/projects", label: "Projects", icon: "projects" },
                { href: "/applications", label: "Job applications", icon: "briefcase" },
                { href: "/tasks", label: "All tasks", icon: "check" },
              ]} />
              <div className="app-automation-nav"><p className="app-nav-label">AUTOMATION</p><NavLinks items={items} /></div>
              <div className="app-sidebar-bottom">
                <div className="app-sidebar-note"><Icon name="sun" size={23} /><p>Make something<br />you’re proud of.</p><span>One small step at a time.</span></div>
                {shell.configured && <><p className="truncate font-mono text-xs text-zinc-500" title={shell.repoLabel ?? undefined}>{shell.repoLabel}</p><DaemonBadge state={shell.daemonState} heartbeatAt={shell.heartbeatAt} /></>}
                {shell.pendingApprovals > 0 ? (
                  <Link href="/approvals" className="block">
                    <Chip tone="amber">
                      {shell.pendingApprovals} awaiting approval
                    </Chip>
                  </Link>
                ) : null}
                <div className="app-profile"><span>P</span><div>Personal account<small>Local workspace</small></div></div>
              </div>
            </div>
          </aside>

          <main className="app-main min-w-0 flex-1 px-4 py-6 md:px-8">{children}</main>
        </div>
      </body>
    </html>
  );
}

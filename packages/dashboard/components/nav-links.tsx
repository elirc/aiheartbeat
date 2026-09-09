"use client";

// The only reason this is a client component: highlighting the active nav item
// needs the current pathname, which server components cannot see. It renders
// links and nothing else — no data fetching.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./workspace-icons";

export interface NavItem {
  href: string;
  label: string;
  /** Optional badge (e.g. pending approvals) rendered on the right. */
  badge?: number;
  icon?: IconName;
}

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname() ?? "/";
  return (
    <nav className="app-nav">
      {items.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`app-nav-link ${active ? "active" : ""}`}
          >
            <span>{item.icon && <Icon name={item.icon} size={19} />}{item.label}</span>
            {item.badge !== undefined && item.badge > 0 ? (
              <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300 tabular-nums ring-1 ring-amber-500/30 ring-inset">
                {item.badge}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

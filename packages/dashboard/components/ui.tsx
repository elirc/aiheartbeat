// Small presentational building blocks. All server components — no client JS.

import Link from "next/link";
import { formatAbsolute, formatRelative } from "@/lib/format";

export const inputClass =
  "w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500";

export const buttonPrimary =
  "inline-flex items-center justify-center gap-2 rounded-md bg-sky-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-50";

export const buttonSuccess =
  "inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400";

export const buttonDanger =
  "inline-flex items-center justify-center gap-2 rounded-md border border-red-800 bg-red-950/60 px-3 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-900/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400";

export const buttonGhost =
  "inline-flex items-center justify-center gap-2 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">{title}</h1>
        {description ? <p className="mt-1 text-sm text-zinc-400">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Card({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-xl border border-zinc-800 bg-zinc-900/40 shadow-sm ${className}`}
    >
      {title || actions ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold tracking-wide text-zinc-200 uppercase">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-xs text-zinc-500">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function EmptyState({ title, hint }: { title: string; hint?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-zinc-800 px-4 py-8 text-center">
      <p className="text-sm font-medium text-zinc-400">{title}</p>
      {hint ? <p className="mx-auto mt-1 max-w-prose text-xs text-zinc-500">{hint}</p> : null}
    </div>
  );
}

export function Stat({
  label,
  value,
  hint,
  href,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-50">{value}</p>
      {hint ? <p className="mt-1 text-xs text-zinc-500">{hint}</p> : null}
    </>
  );
  const shell = "rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3";
  if (href) {
    return (
      <Link href={href} className={`${shell} block transition-colors hover:border-zinc-700 hover:bg-zinc-900`}>
        {body}
      </Link>
    );
  }
  return <div className={shell}>{body}</div>;
}

/**
 * Relative time rendered on the SERVER (with the absolute UTC stamp in the
 * title attribute) — no client clock, therefore no hydration mismatch.
 */
export function TimeText({
  iso,
  nowMs,
  className = "",
}: {
  iso: string | null | undefined;
  nowMs?: number;
  className?: string;
}) {
  return (
    <span className={className} title={formatAbsolute(iso)}>
      {formatRelative(iso, nowMs)}
    </span>
  );
}

export function Mono({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <span className={`font-mono text-[13px] ${className}`}>{children}</span>;
}

export function Meta({ items }: { items: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label}>
          <dt className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{item.label}</dt>
          <dd className="mt-0.5 text-sm text-zinc-200">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Preformatted, horizontally scrollable text (prompts, JSON, gh output). */
export function CodeBlock({
  text,
  className = "",
  maxHeight = "max-h-[28rem]",
}: {
  text: string;
  className?: string;
  maxHeight?: string;
}) {
  return (
    <pre
      className={`${maxHeight} overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-300 ${className}`}
    >
      {text}
    </pre>
  );
}

/** Wrapped multi-line prose from the DB (ticket bodies, summaries, details). */
export function ProseText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <p className={`text-sm leading-relaxed whitespace-pre-wrap text-zinc-300 ${className}`}>
      {text}
    </p>
  );
}

export function ErrorBox({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="rounded-lg border border-red-900/60 bg-red-950/30 p-3">
      <p className="text-xs font-semibold tracking-wide text-red-300 uppercase">{title}</p>
      <pre className="mt-1 max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap text-red-200">
        {detail}
      </pre>
    </div>
  );
}

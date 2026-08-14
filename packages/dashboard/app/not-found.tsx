import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-lg rounded-xl border border-zinc-800 bg-zinc-900/40 p-8 text-center">
      <p className="font-mono text-xs tracking-widest text-zinc-500 uppercase">404</p>
      <h1 className="mt-2 text-xl font-semibold text-zinc-100">Nothing here</h1>
      <p className="mt-2 text-sm text-zinc-400">
        That pulse, ticket or page does not exist.
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-3 text-sm">
        <Link href="/" className="text-sky-400 hover:text-sky-300">
          Overview
        </Link>
        <Link href="/pulses" className="text-sky-400 hover:text-sky-300">
          Pulses
        </Link>
        <Link href="/tickets" className="text-sky-400 hover:text-sky-300">
          Tickets
        </Link>
      </div>
    </div>
  );
}

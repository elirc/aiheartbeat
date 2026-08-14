// Rendered by every page when loadConfig()/openDb() fails, so a fresh checkout
// shows instructions instead of a stack trace.

import { CodeBlock } from "./ui";

export function SetupNotice({ error, stage }: { error: string; stage: "config" | "db" }) {
  return (
    <div className="mx-auto max-w-2xl rounded-xl border border-amber-900/60 bg-amber-950/20 p-6">
      <h1 className="text-lg font-semibold text-amber-200">
        {stage === "config" ? "Pulse is not configured yet" : "Pulse cannot open its database"}
      </h1>
      <p className="mt-2 text-sm text-zinc-300">
        {stage === "config"
          ? "The dashboard reads pulse.config.json to find the SQLite database and the playbooks directory. Create one, then reload this page — no restart needed."
          : "The config was found, but the SQLite database could not be opened. Check the db.path in pulse.config.json and that the directory is writable."}
      </p>

      <ol className="mt-4 space-y-3 text-sm text-zinc-300">
        <li>
          <span className="mr-2 font-semibold text-zinc-100">1.</span>
          Create the config from the example:
          <CodeBlock className="mt-2" maxHeight="max-h-40" text="npm run pulse:init" />
        </li>
        <li>
          <span className="mr-2 font-semibold text-zinc-100">2.</span>
          Edit <code className="font-mono text-xs text-amber-200">pulse.config.json</code> — set{" "}
          <code className="font-mono text-xs text-amber-200">repo.owner</code>,{" "}
          <code className="font-mono text-xs text-amber-200">repo.name</code> and{" "}
          <code className="font-mono text-xs text-amber-200">repo.path</code> (a local clone of the
          repo Pulse should watch).
        </li>
        <li>
          <span className="mr-2 font-semibold text-zinc-100">3.</span>
          Start the daemon so pulses actually run:
          <CodeBlock className="mt-2" maxHeight="max-h-40" text="npm run daemon" />
        </li>
      </ol>

      <details className="mt-5">
        <summary className="cursor-pointer text-xs text-zinc-400 hover:text-zinc-200">
          Details
        </summary>
        <CodeBlock className="mt-2" maxHeight="max-h-40" text={error} />
      </details>
    </div>
  );
}

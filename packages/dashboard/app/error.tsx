"use client";

// Route-level error boundary: a locked database or a corrupt row should show a
// retry affordance instead of a blank page. Client component by requirement.

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl rounded-xl border border-red-900/60 bg-red-950/20 p-6">
      <h1 className="text-lg font-semibold text-red-200">Something broke while rendering</h1>
      <p className="mt-2 text-sm text-zinc-300">
        The dashboard only reads SQLite and writes through the store API, so this is usually a
        locked or missing database file. Check that the daemon and dashboard share the same
        pulse.db.
      </p>
      <pre className="mt-4 max-h-56 overflow-auto rounded-lg border border-red-900/50 bg-zinc-950 p-3 font-mono text-xs whitespace-pre-wrap text-red-200">
        {error.message}
        {error.digest ? `\n\ndigest: ${error.digest}` : ""}
      </pre>
      <button
        type="button"
        onClick={reset}
        className="mt-4 inline-flex items-center rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
      >
        Try again
      </button>
    </div>
  );
}

import { PlaybookView } from "@/components/playbook-view";
import { SetupNotice } from "@/components/setup-notice";
import { Card, CodeBlock, EmptyState, ErrorBox, Mono, PageHeader } from "@/components/ui";
import { getPulseContext } from "@/lib/data";
import { PLAYBOOK_EXTENSIONS, playbookAnchor, readPlaybooks } from "@/lib/playbooks";

export const dynamic = "force-dynamic";

export default async function PlaybooksPage() {
  const result = getPulseContext();
  if (!result.ok) return <SetupNotice error={result.error} stage={result.stage} />;
  const { config } = result.ctx;

  const listing = readPlaybooks(config.playbooksPath);

  return (
    <>
      <PageHeader
        title="Playbooks"
        description="Standing instructions handed to the agent in every pulse prompt. Edit the files on disk — they are read fresh each pulse."
      />

      <p className="mb-6">
        <Mono className="text-zinc-500">{config.playbooksPath}</Mono>
      </p>

      {!listing.ok ? (
        <Card title="Playbooks directory unavailable">
          <ErrorBox title="Cannot read the directory" detail={listing.error} />
          <p className="mt-3 text-sm text-zinc-400">
            Create the directory and drop in {PLAYBOOK_EXTENSIONS.join(" / ")} files, or point{" "}
            <code className="font-mono text-xs text-amber-200">playbooksDir</code> in
            pulse.config.json somewhere else.
          </p>
        </Card>
      ) : listing.files.length === 0 ? (
        <Card>
          <EmptyState
            title="No playbooks yet"
            hint={`Add ${PLAYBOOK_EXTENSIONS.join(" / ")} files to the directory above — each one is included (truncated to the configured budget) in the pulse prompt.`}
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {listing.files.length > 1 ? (
            <Card title="Files">
              <ul className="flex flex-wrap gap-2">
                {listing.files.map((file) => (
                  <li key={file.name}>
                    <a
                      href={`#${playbookAnchor(file.name)}`}
                      className="inline-flex rounded-md border border-zinc-800 px-2.5 py-1 font-mono text-xs text-sky-400 transition-colors hover:border-zinc-700 hover:text-sky-300"
                    >
                      {file.name}
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {listing.files.map((file) => (
            <div key={file.name} id={playbookAnchor(file.name)} className="scroll-mt-6">
              <Card
                title={<span className="font-mono normal-case">{file.name}</span>}
                subtitle={
                  file.truncated
                    ? "Shown truncated — the file is very large"
                    : `${file.content.length.toLocaleString("en-US")} characters`
                }
              >
                {file.error ? (
                  <ErrorBox title="Could not read this file" detail={file.error} />
                ) : file.content.trim().length === 0 ? (
                  <EmptyState title="Empty file" />
                ) : (
                  <>
                    <PlaybookView source={file.content} />
                    <details className="mt-4">
                      <summary className="text-xs text-zinc-500 hover:text-zinc-300">
                        Raw source
                      </summary>
                      <CodeBlock className="mt-2" text={file.content} />
                    </details>
                  </>
                )}
              </Card>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

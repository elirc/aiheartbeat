// Renders the block tree produced by lib/markdown.ts. Everything is text
// content — React escapes it, so a playbook can never inject markup.

import { parsePlaybook, type InlineSegment, type PlaybookBlock } from "@/lib/markdown";

function Inline({ segments }: { segments: InlineSegment[] }) {
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.code) {
          return (
            <code
              key={index}
              className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[12px] text-amber-200"
            >
              {segment.text}
            </code>
          );
        }
        if (segment.strong) {
          return (
            <strong key={index} className="font-semibold text-zinc-100">
              {segment.text}
            </strong>
          );
        }
        return <span key={index}>{segment.text}</span>;
      })}
    </>
  );
}

const HEADING_CLASS: Record<1 | 2 | 3 | 4, string> = {
  1: "mt-6 mb-2 text-xl font-semibold text-zinc-50 first:mt-0",
  2: "mt-6 mb-2 text-lg font-semibold text-zinc-100 first:mt-0",
  3: "mt-5 mb-1.5 text-base font-semibold text-zinc-200 first:mt-0",
  4: "mt-4 mb-1 text-sm font-semibold tracking-wide text-zinc-300 uppercase first:mt-0",
};

function Block({ block }: { block: PlaybookBlock }) {
  switch (block.kind) {
    case "heading": {
      const className = HEADING_CLASS[block.level];
      if (block.level === 1) return <h2 className={className}>{block.text}</h2>;
      if (block.level === 2) return <h3 className={className}>{block.text}</h3>;
      if (block.level === 3) return <h4 className={className}>{block.text}</h4>;
      return <h5 className={className}>{block.text}</h5>;
    }
    case "paragraph":
      return (
        <p className="my-2 text-sm leading-relaxed text-zinc-300">
          <Inline segments={block.segments} />
        </p>
      );
    case "list":
      return block.ordered ? (
        <ol className="my-2 list-decimal space-y-1 pl-6 text-sm leading-relaxed text-zinc-300 marker:text-zinc-600">
          {block.items.map((item, index) => (
            <li key={index}>
              <Inline segments={item} />
            </li>
          ))}
        </ol>
      ) : (
        <ul className="my-2 list-disc space-y-1 pl-6 text-sm leading-relaxed text-zinc-300 marker:text-zinc-600">
          {block.items.map((item, index) => (
            <li key={index}>
              <Inline segments={item} />
            </li>
          ))}
        </ul>
      );
    case "code":
      return (
        <pre className="my-3 max-h-96 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-300">
          {block.text}
        </pre>
      );
    case "quote":
      return (
        <blockquote className="my-3 border-l-2 border-zinc-700 pl-3 text-sm text-zinc-400 italic">
          <Inline segments={block.segments} />
        </blockquote>
      );
    case "rule":
      return <hr className="my-4 border-zinc-800" />;
    default:
      return null;
  }
}

export function PlaybookView({ source }: { source: string }) {
  const blocks = parsePlaybook(source);
  if (blocks.length === 0) {
    return <p className="text-sm text-zinc-500">This playbook is empty.</p>;
  }
  return (
    <div>
      {blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </div>
  );
}

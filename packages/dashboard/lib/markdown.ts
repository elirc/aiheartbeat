// A deliberately tiny markdown-ish block parser for playbook files.
// No new dependencies allowed, so this covers only what playbooks actually use:
// headings, bullet/ordered lists, fenced code, block quotes, horizontal rules,
// paragraphs, plus inline `code` and **bold**. Anything it does not understand
// survives as plain text — never as raw HTML (React escapes every string).

export interface InlineSegment {
  text: string;
  code?: boolean;
  strong?: boolean;
}

export type PlaybookBlock =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { kind: "paragraph"; segments: InlineSegment[] }
  | { kind: "list"; ordered: boolean; items: InlineSegment[][] }
  | { kind: "code"; lang: string | null; text: string }
  | { kind: "quote"; segments: InlineSegment[] }
  | { kind: "rule" };

/** Split inline text into plain / code / bold segments. */
export function parseInline(text: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let buffer = "";
  let strong = false;

  const flush = (): void => {
    if (buffer.length > 0) {
      segments.push(strong ? { text: buffer, strong: true } : { text: buffer });
      buffer = "";
    }
  };

  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        const code = text.slice(i + 1, end);
        segments.push(strong ? { text: code, code: true, strong: true } : { text: code, code: true });
        i = end + 1;
        continue;
      }
    } else if (ch === "*" && text[i + 1] === "*") {
      // Only toggle on a **pair** that actually closes somewhere.
      if (strong || text.indexOf("**", i + 2) !== -1) {
        flush();
        strong = !strong;
        i += 2;
        continue;
      }
    }
    buffer += ch;
    i += 1;
  }
  flush();
  return segments;
}

function headingLevel(line: string): 1 | 2 | 3 | 4 | null {
  const match = /^(#{1,6})\s+(.*)$/.exec(line);
  if (!match) return null;
  const level = match[1].length;
  return (level > 4 ? 4 : level) as 1 | 2 | 3 | 4;
}

/** Parse playbook text into renderable blocks. Never throws. */
export function parsePlaybook(source: string): PlaybookBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: PlaybookBlock[] = [];

  let paragraph: string[] = [];
  let quote: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", segments: parseInline(paragraph.join(" ").trim()) });
      paragraph = [];
    }
  };
  const flushQuote = (): void => {
    if (quote.length > 0) {
      blocks.push({ kind: "quote", segments: parseInline(quote.join(" ").trim()) });
      quote = [];
    }
  };
  const flushList = (): void => {
    if (list && list.items.length > 0) {
      blocks.push({
        kind: "list",
        ordered: list.ordered,
        items: list.items.map((item) => parseInline(item)),
      });
    }
    list = null;
  };
  const flushAll = (): void => {
    flushParagraph();
    flushQuote();
    flushList();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code block: consume until the closing fence or EOF.
    const fence = /^(```|~~~)(.*)$/.exec(trimmed);
    if (fence) {
      flushAll();
      const marker = fence[1];
      const lang = fence[2].trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        body.push(lines[i]);
        i += 1;
      }
      blocks.push({ kind: "code", lang: lang.length > 0 ? lang : null, text: body.join("\n") });
      continue;
    }

    if (trimmed.length === 0) {
      flushAll();
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushAll();
      blocks.push({ kind: "rule" });
      continue;
    }

    const level = headingLevel(trimmed);
    if (level !== null) {
      flushAll();
      blocks.push({
        kind: "heading",
        level,
        text: trimmed.replace(/^#{1,6}\s+/, "").replace(/\s+#+$/, ""),
      });
      continue;
    }

    if (trimmed.startsWith(">")) {
      flushParagraph();
      flushList();
      quote.push(trimmed.replace(/^>\s?/, ""));
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
    const ordered = /^(\d+)[.)]\s+(.*)$/.exec(trimmed);
    if (bullet || ordered) {
      flushParagraph();
      flushQuote();
      const isOrdered = ordered !== null;
      const text = isOrdered ? ordered![2] : bullet![1];
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, items: [] };
      }
      list.items.push(text);
      continue;
    }

    // Continuation line of the current list item (indented wrap).
    if (list && /^\s{2,}/.test(line) && list.items.length > 0) {
      list.items[list.items.length - 1] += ` ${trimmed}`;
      continue;
    }

    flushQuote();
    flushList();
    paragraph.push(trimmed);
  }

  flushAll();
  return blocks;
}

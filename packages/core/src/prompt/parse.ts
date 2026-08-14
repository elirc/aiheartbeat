import { PulseReportSchema, type PulseReport } from "@pulse/shared";

// Extracts and validates the PulseReport JSON from Claude's final message.
// Strategy: prefer the LAST ```json fenced block (models often emit earlier
// exploratory fences); fall back to a balanced-brace scan of the whole text
// that honors string literals and escape sequences.

const JSON_FENCE_RE = /```json[^\S\r\n]*\r?\n?([\s\S]*?)```/gi;

/**
 * Returns the raw text of the JSON object found in `text`, or undefined when
 * nothing object-shaped exists. Prefers the last ```json fence (trying earlier
 * fences if the last contains no balanced object), then scans the whole text
 * for the first balanced {...}, tracking strings and escapes so braces inside
 * string literals do not confuse the balance count.
 */
export function extractJsonObject(text: string): string | undefined {
  const fenceContents: string[] = [];
  for (const match of text.matchAll(JSON_FENCE_RE)) {
    fenceContents.push(match[1] ?? "");
  }
  for (let i = fenceContents.length - 1; i >= 0; i--) {
    const candidate = scanBalancedObject(fenceContents[i] ?? "");
    if (candidate !== undefined) return candidate;
  }
  return scanBalancedObject(text);
}

/** Finds the first balanced {...} in `text`, retrying from the next "{" when a
 * candidate start never balances (e.g. a truncated outer object). */
function scanBalancedObject(text: string): string | undefined {
  let searchFrom = 0;
  for (;;) {
    const start = text.indexOf("{", searchFrom);
    if (start === -1) return undefined;
    const end = findBalancedEnd(text, start);
    if (end !== -1) return text.slice(start, end + 1);
    searchFrom = start + 1;
  }
}

/** Index of the "}" closing the "{" at `start`, or -1 if it never balances. */
function findBalancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export type ParsePulseReportResult =
  | { ok: true; report: PulseReport }
  | { ok: false; error: string };

/**
 * Full pipeline: extract -> JSON.parse -> validate with PulseReportSchema.
 * Failures name the stage that failed (extraction vs JSON syntax vs schema)
 * with zod issues summarized per-path.
 */
export function parsePulseReport(text: string): ParsePulseReportResult {
  const extracted = extractJsonObject(text);
  if (extracted === undefined) {
    return {
      ok: false,
      error:
        "extraction failed: no JSON object found in the model output (no ```json fence and no balanced {...})",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(extracted);
  } catch (err) {
    return {
      ok: false,
      error: `JSON syntax error in extracted object: ${(err as Error).message}`,
    };
  }
  const result = PulseReportSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => {
        const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
        return `${path}: ${issue.message}`;
      })
      .join("; ");
    return { ok: false, error: `report failed PulseReport schema validation: ${issues}` };
  }
  return { ok: true, report: result.data };
}

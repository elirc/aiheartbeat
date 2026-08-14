// Reading playbook files off disk. The fs access is behind a tiny injectable
// interface so the loader can be tested without touching a real directory.
//
// The /playbooks page claims to show "the playbook files currently being
// injected into prompts", so this loader MUST mirror the pulse's own gather
// step (packages/core/src/pulse/gather.ts): the same extension filter (.md
// only), the same code-unit sort, the same name derivation (basename minus
// ".md"). Listing .txt/.markdown files here — or ordering them by locale
// collation — would advertise instructions the agent never receives, in an
// order it never sees.

import fs from "node:fs";
import path from "node:path";

/** The only extension gather.ts injects. */
export const PLAYBOOK_EXTENSION = ".md";
/** Same value as a list, for prose like "add .md files to this directory". */
export const PLAYBOOK_EXTENSIONS = [PLAYBOOK_EXTENSION];
export const MAX_PLAYBOOK_BYTES = 200_000;

export interface PlaybookFsDeps {
  /** File names (not paths) directly inside `dir`. Throws if unreadable. */
  readdir(dir: string): string[];
  isFile(filePath: string): boolean;
  readFile(filePath: string): string;
}

export const nodePlaybookFs: PlaybookFsDeps = {
  readdir: (dir) => fs.readdirSync(dir),
  isFile: (filePath) => {
    try {
      return fs.statSync(filePath).isFile();
    } catch {
      return false;
    }
  },
  readFile: (filePath) => fs.readFileSync(filePath, "utf8"),
};

export interface PlaybookFile {
  /** Name as the agent sees it: the file name minus its ".md" suffix. */
  name: string;
  /** The name on disk, i.e. `name` + ".md" (modulo suffix casing). */
  fileName: string;
  content: string;
  truncated: boolean;
  error?: string;
}

export type PlaybookListing =
  | { ok: true; files: PlaybookFile[] }
  | { ok: false; error: string };

/** Same test gather.ts applies: a case-insensitive ".md" suffix, nothing else. */
export function hasPlaybookExtension(name: string): boolean {
  return name.toLowerCase().endsWith(PLAYBOOK_EXTENSION);
}

/** Strip the ".md" suffix exactly the way gather.ts does. */
export function playbookName(fileName: string): string {
  return fileName.slice(0, -PLAYBOOK_EXTENSION.length);
}

/**
 * Read every `.md` playbook directly inside `dir` (no recursion), in the exact
 * order the pulse prompt lists them: a plain code-unit sort of the file names,
 * which is deterministic across machines (localeCompare is not). A file that
 * cannot be read is reported in-band rather than failing the whole page —
 * gather.ts silently skips those, and pointing at the unreadable file is the
 * whole reason this page exists.
 */
export function readPlaybooks(dir: string, deps: PlaybookFsDeps = nodePlaybookFs): PlaybookListing {
  let names: string[];
  try {
    names = deps.readdir(dir);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const fileNames = names
    .filter((name) => hasPlaybookExtension(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const files: PlaybookFile[] = [];
  for (const fileName of fileNames) {
    const filePath = path.join(dir, fileName);
    if (!deps.isFile(filePath)) continue;
    const name = playbookName(fileName);
    try {
      const raw = deps.readFile(filePath);
      const truncated = raw.length > MAX_PLAYBOOK_BYTES;
      files.push({
        name,
        fileName,
        content: truncated ? raw.slice(0, MAX_PLAYBOOK_BYTES) : raw,
        truncated,
      });
    } catch (err) {
      files.push({
        name,
        fileName,
        content: "",
        truncated: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { ok: true, files };
}

/** URL-safe anchor id for a playbook name. */
export function playbookAnchor(name: string): string {
  return `pb-${name.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase()}`;
}

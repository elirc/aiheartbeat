// Reading playbook files off disk. The fs access is behind a tiny injectable
// interface so the loader can be tested without touching a real directory.

import fs from "node:fs";
import path from "node:path";

export const PLAYBOOK_EXTENSIONS = [".md", ".markdown", ".txt"];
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
  name: string;
  content: string;
  truncated: boolean;
  error?: string;
}

export type PlaybookListing =
  | { ok: true; files: PlaybookFile[] }
  | { ok: false; error: string };

export function hasPlaybookExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return PLAYBOOK_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * Read every playbook file directly inside `dir` (no recursion), sorted by
 * name. A file that cannot be read is reported in-band rather than failing the
 * whole page.
 */
export function readPlaybooks(dir: string, deps: PlaybookFsDeps = nodePlaybookFs): PlaybookListing {
  let names: string[];
  try {
    names = deps.readdir(dir);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const files: PlaybookFile[] = [];
  for (const name of [...names].sort((a, b) => a.localeCompare(b, "en"))) {
    if (!hasPlaybookExtension(name)) continue;
    const filePath = path.join(dir, name);
    if (!deps.isFile(filePath)) continue;
    try {
      const raw = deps.readFile(filePath);
      const truncated = raw.length > MAX_PLAYBOOK_BYTES;
      files.push({
        name,
        content: truncated ? raw.slice(0, MAX_PLAYBOOK_BYTES) : raw,
        truncated,
      });
    } catch (err) {
      files.push({
        name,
        content: "",
        truncated: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { ok: true, files };
}

/** URL-safe anchor id for a playbook file name. */
export function playbookAnchor(name: string): string {
  return `pb-${name.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase()}`;
}

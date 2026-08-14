import { describe, expect, it } from "vitest";
import {
  MAX_PLAYBOOK_BYTES,
  hasPlaybookExtension,
  playbookAnchor,
  readPlaybooks,
  type PlaybookFsDeps,
} from "./playbooks";

function fakeFs(
  entries: Record<string, string | Error>,
  options: { dirs?: string[]; readdirError?: Error } = {},
): PlaybookFsDeps {
  const dirs = new Set(options.dirs ?? []);
  return {
    readdir: () => {
      if (options.readdirError) throw options.readdirError;
      return Object.keys(entries);
    },
    isFile: (filePath) => {
      const name = filePath.split(/[\\/]/).pop() ?? filePath;
      return !dirs.has(name);
    },
    readFile: (filePath) => {
      const name = filePath.split(/[\\/]/).pop() ?? filePath;
      const value = entries[name];
      if (value instanceof Error) throw value;
      if (value === undefined) throw new Error(`ENOENT: ${filePath}`);
      return value;
    },
  };
}

describe("hasPlaybookExtension", () => {
  it("accepts markdown and text, rejects everything else", () => {
    expect(hasPlaybookExtension("01-triage.md")).toBe(true);
    expect(hasPlaybookExtension("NOTES.MD")).toBe(true);
    expect(hasPlaybookExtension("a.markdown")).toBe(true);
    expect(hasPlaybookExtension("a.txt")).toBe(true);
    expect(hasPlaybookExtension("script.sh")).toBe(false);
    expect(hasPlaybookExtension("mdfile")).toBe(false);
  });
});

describe("readPlaybooks", () => {
  it("reports a missing directory instead of throwing", () => {
    const listing = readPlaybooks(
      "/nope",
      fakeFs({}, { readdirError: new Error("ENOENT: no such directory") }),
    );
    expect(listing.ok).toBe(false);
    if (!listing.ok) expect(listing.error).toContain("ENOENT");
  });

  it("returns playbooks sorted by name, skipping non-playbook entries", () => {
    const listing = readPlaybooks(
      "/pb",
      fakeFs({ "02-b.md": "second", "01-a.md": "first", "notes.json": "{}" }),
    );
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.files.map((f) => f.name)).toEqual(["01-a.md", "02-b.md"]);
    expect(listing.files[0].content).toBe("first");
  });

  it("skips directories that happen to end in .md", () => {
    const listing = readPlaybooks("/pb", fakeFs({ "archive.md": "x", "a.md": "y" }, { dirs: ["archive.md"] }));
    expect(listing.ok && listing.files.map((f) => f.name)).toEqual(["a.md"]);
  });

  it("records a per-file error without failing the whole listing", () => {
    const listing = readPlaybooks("/pb", fakeFs({ "a.md": "ok", "b.md": new Error("EACCES") }));
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.files[0].error).toBeUndefined();
    expect(listing.files[1].error).toContain("EACCES");
    expect(listing.files[1].content).toBe("");
  });

  it("truncates enormous files and flags them", () => {
    const huge = "x".repeat(MAX_PLAYBOOK_BYTES + 10);
    const listing = readPlaybooks("/pb", fakeFs({ "big.md": huge }));
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.files[0].truncated).toBe(true);
    expect(listing.files[0].content).toHaveLength(MAX_PLAYBOOK_BYTES);
  });
});

describe("playbookAnchor", () => {
  it("produces a stable, url-safe anchor", () => {
    expect(playbookAnchor("01-triage new issues.md")).toBe("pb-01-triage-new-issues-md");
    expect(playbookAnchor("!!.md")).toBe("pb-md");
  });
});

import { describe, expect, it } from "vitest";
import {
  MAX_PLAYBOOK_BYTES,
  hasPlaybookExtension,
  playbookAnchor,
  playbookName,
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

// The pulse's gather step (packages/core/src/pulse/gather.ts) injects ONLY
// `.md` files, sorted with a plain code-unit comparator, named by their
// basename minus ".md". This page claims to show what the agent receives, so
// these tests pin it to that exact contract.
describe("hasPlaybookExtension", () => {
  it("accepts .md only — what gather.ts actually injects", () => {
    expect(hasPlaybookExtension("01-triage.md")).toBe(true);
    expect(hasPlaybookExtension("NOTES.MD")).toBe(true);
    expect(hasPlaybookExtension("a.markdown")).toBe(false);
    expect(hasPlaybookExtension("a.txt")).toBe(false);
    expect(hasPlaybookExtension("script.sh")).toBe(false);
    expect(hasPlaybookExtension("mdfile")).toBe(false);
  });
});

describe("playbookName", () => {
  it("strips the .md suffix the way gather.ts does", () => {
    expect(playbookName("01-triage.md")).toBe("01-triage");
    expect(playbookName("NOTES.MD")).toBe("NOTES");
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

  it("returns playbooks named without the extension, skipping non-.md entries", () => {
    const listing = readPlaybooks(
      "/pb",
      fakeFs({ "02-b.md": "second", "01-a.md": "first", "notes.json": "{}" }),
    );
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.files.map((f) => f.name)).toEqual(["01-a", "02-b"]);
    expect(listing.files.map((f) => f.fileName)).toEqual(["01-a.md", "02-b.md"]);
    expect(listing.files[0].content).toBe("first");
  });

  it("ignores .txt and .markdown files, which the pulse never injects", () => {
    const listing = readPlaybooks(
      "/pb",
      fakeFs({ "a.md": "injected", "b.txt": "not injected", "c.markdown": "not injected" }),
    );
    expect(listing.ok && listing.files.map((f) => f.name)).toEqual(["a"]);
  });

  it("sorts by code units like gather.ts, not by locale collation", () => {
    // localeCompare("en") would order these ["_z", "a", "B"]; the pulse prompt
    // lists them in code-unit order, so the page must too.
    const listing = readPlaybooks("/pb", fakeFs({ "a.md": "1", "B.md": "2", "_z.md": "3" }));
    expect(listing.ok && listing.files.map((f) => f.name)).toEqual(["B", "_z", "a"]);
  });

  it("skips directories that happen to end in .md", () => {
    const listing = readPlaybooks("/pb", fakeFs({ "archive.md": "x", "a.md": "y" }, { dirs: ["archive.md"] }));
    expect(listing.ok && listing.files.map((f) => f.name)).toEqual(["a"]);
  });

  it("records a per-file error without failing the whole listing", () => {
    const listing = readPlaybooks("/pb", fakeFs({ "a.md": "ok", "b.md": new Error("EACCES") }));
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.files[0].error).toBeUndefined();
    expect(listing.files[1].name).toBe("b");
    expect(listing.files[1].fileName).toBe("b.md");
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

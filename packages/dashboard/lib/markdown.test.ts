import { describe, expect, it } from "vitest";
import { parseInline, parsePlaybook } from "./markdown";

describe("parseInline", () => {
  it("keeps plain text as one segment", () => {
    expect(parseInline("hello world")).toEqual([{ text: "hello world" }]);
  });

  it("extracts code spans", () => {
    expect(parseInline("run `gh issue list` now")).toEqual([
      { text: "run " },
      { text: "gh issue list", code: true },
      { text: " now" },
    ]);
  });

  it("extracts bold runs", () => {
    expect(parseInline("be **very** careful")).toEqual([
      { text: "be " },
      { text: "very", strong: true },
      { text: " careful" },
    ]);
  });

  it("leaves unbalanced markers as literal text", () => {
    expect(parseInline("a ` b")).toEqual([{ text: "a ` b" }]);
    expect(parseInline("a ** b")).toEqual([{ text: "a ** b" }]);
  });

  it("does not lose empty code spans", () => {
    expect(parseInline("a `` b")).toEqual([{ text: "a `` b" }]);
  });
});

describe("parsePlaybook", () => {
  it("returns nothing for empty input", () => {
    expect(parsePlaybook("")).toEqual([]);
    expect(parsePlaybook("\n\n   \n")).toEqual([]);
  });

  it("parses headings and clamps depth at 4", () => {
    const blocks = parsePlaybook("# One\n\n###### Deep");
    expect(blocks).toEqual([
      { kind: "heading", level: 1, text: "One" },
      { kind: "heading", level: 4, text: "Deep" },
    ]);
  });

  it("joins wrapped paragraph lines", () => {
    const blocks = parsePlaybook("first line\nsecond line\n\nnext para");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ kind: "paragraph", segments: [{ text: "first line second line" }] });
  });

  it("groups bullet and ordered lists separately", () => {
    const blocks = parsePlaybook("- a\n- b\n1. one\n2. two");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ kind: "list", ordered: false });
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: true });
    expect(blocks[0]).toMatchObject({ items: [[{ text: "a" }], [{ text: "b" }]] });
  });

  it("keeps fenced code verbatim, including markdown-looking lines", () => {
    const blocks = parsePlaybook("```sh\n# not a heading\ngh pr list\n```");
    expect(blocks).toEqual([{ kind: "code", lang: "sh", text: "# not a heading\ngh pr list" }]);
  });

  it("tolerates an unterminated fence by consuming to EOF", () => {
    const blocks = parsePlaybook("```\nstuck");
    expect(blocks).toEqual([{ kind: "code", lang: null, text: "stuck" }]);
  });

  it("parses quotes and horizontal rules", () => {
    const blocks = parsePlaybook("> careful\n\n---\n\ntail");
    expect(blocks[0]).toEqual({ kind: "quote", segments: [{ text: "careful" }] });
    expect(blocks[1]).toEqual({ kind: "rule" });
    expect(blocks[2]).toMatchObject({ kind: "paragraph" });
  });

  it("appends indented continuation lines to the current list item", () => {
    const blocks = parsePlaybook("- first\n    continued\n- second");
    expect(blocks[0]).toMatchObject({
      kind: "list",
      items: [[{ text: "first continued" }], [{ text: "second" }]],
    });
  });

  it("normalises CRLF line endings", () => {
    expect(parsePlaybook("# Title\r\n\r\nbody")).toEqual([
      { kind: "heading", level: 1, text: "Title" },
      { kind: "paragraph", segments: [{ text: "body" }] },
    ]);
  });
});

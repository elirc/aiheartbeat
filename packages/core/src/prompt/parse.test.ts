import { describe, expect, it } from "vitest";
import { extractJsonObject, parsePulseReport } from "./parse.js";

const MINIMAL_REPORT = '{"summary": "all quiet"}';

function fence(content: string, tag = "json"): string {
  return "```" + tag + "\n" + content + "\n```";
}

describe("extractJsonObject: fenced blocks", () => {
  it("extracts the object from a single ```json fence", () => {
    const text = `Some investigation notes.\n\n${fence('{"a": 1}')}\n\nDone.`;
    expect(extractJsonObject(text)).toBe('{"a": 1}');
  });

  it("prefers the LAST ```json fence when several exist", () => {
    const text = [
      "First attempt:",
      fence('{"summary": "draft"}'),
      "Actually, final version:",
      fence('{"summary": "final"}'),
    ].join("\n");
    expect(extractJsonObject(text)).toBe('{"summary": "final"}');
  });

  it("matches the fence tag case-insensitively", () => {
    const text = fence('{"a": 1}', "JSON");
    expect(extractJsonObject(text)).toBe('{"a": 1}');
  });

  it("tolerates trailing spaces after the fence tag", () => {
    const text = "```json   \n" + '{"a": 1}' + "\n```";
    expect(extractJsonObject(text)).toBe('{"a": 1}');
  });

  it("handles a fence without a newline after the tag", () => {
    const text = '```json{"a": 1}```';
    expect(extractJsonObject(text)).toBe('{"a": 1}');
  });

  it("returns balanced-but-invalid JSON from a fence (syntax errors surface later)", () => {
    const text = fence('{"a": }');
    expect(extractJsonObject(text)).toBe('{"a": }');
  });

  it("falls back to an earlier fence when the last fence has no object", () => {
    const text = [fence('{"a": 1}'), fence("just prose, no object here")].join("\n");
    expect(extractJsonObject(text)).toBe('{"a": 1}');
  });

  it("falls back to a whole-text scan when no fence contains an object", () => {
    const text = fence("nothing here") + '\nBut inline: {"b": 2} exists.';
    expect(extractJsonObject(text)).toBe('{"b": 2}');
  });
});

describe("extractJsonObject: unfenced brace scan", () => {
  it("finds a bare object surrounded by prose", () => {
    const text = 'Here is the report: {"summary": "ok"} — hope that helps!';
    expect(extractJsonObject(text)).toBe('{"summary": "ok"}');
  });

  it("balances nested objects", () => {
    const text = 'x {"a": {"b": {"c": 3}}, "d": 4} y';
    expect(extractJsonObject(text)).toBe('{"a": {"b": {"c": 3}}, "d": 4}');
  });

  it("ignores braces inside string literals", () => {
    const text = 'pre {"a": "brace } inside", "b": {"c": "{{"}} post';
    expect(extractJsonObject(text)).toBe('{"a": "brace } inside", "b": {"c": "{{"}}');
  });

  it("honors escaped quotes inside strings", () => {
    const obj = '{"a": "she said \\"hi\\" and }", "b": 1}';
    expect(extractJsonObject(`noise ${obj} noise`)).toBe(obj);
  });

  it("honors escaped backslashes before a closing quote", () => {
    const obj = '{"path": "C:\\\\dir\\\\", "n": 1}';
    expect(extractJsonObject(obj)).toBe(obj);
  });

  it("recovers an inner balanced object when the outer never closes", () => {
    const text = '{"outer": {"inner": 1}';
    expect(extractJsonObject(text)).toBe('{"inner": 1}');
  });

  it("returns undefined for prose with no braces", () => {
    expect(extractJsonObject("no json to be found here")).toBeUndefined();
  });

  it("returns undefined for an unclosed lone brace", () => {
    expect(extractJsonObject("{ this never closes")).toBeUndefined();
  });

  it("returns undefined for the empty string", () => {
    expect(extractJsonObject("")).toBeUndefined();
  });

  it("returns undefined for a bare JSON array (reports must be objects)", () => {
    expect(extractJsonObject("[1, 2, 3]")).toBeUndefined();
  });
});

describe("extractJsonObject: hostile and unusual input", () => {
  it("falls back to a scan when the fence is never closed", () => {
    const text = 'Final answer:\n```json\n{"summary": "unterminated fence"}';
    expect(extractJsonObject(text)).toBe('{"summary": "unterminated fence"}');
  });

  it("handles CRLF line endings inside a fence", () => {
    const text = 'notes\r\n```json\r\n{"a": 1}\r\n```\r\n';
    expect(extractJsonObject(text)).toBe('{"a": 1}');
  });

  it("keeps unicode escapes and emoji inside strings intact", () => {
    const obj = '{"a": "caf\\u00e9 \\ud83d\\ude80", "b": "naïve ✅"}';
    expect(extractJsonObject(`x ${obj} y`)).toBe(obj);
  });

  it("does not treat a brace-only string value as structure", () => {
    const obj = '{"a": "{", "b": "}"}';
    expect(extractJsonObject(obj)).toBe(obj);
  });

  it("returns the empty object literal when that is all there is", () => {
    expect(extractJsonObject("{}")).toBe("{}");
  });

  it("stops at the first balanced object when two bare objects follow each other", () => {
    expect(extractJsonObject('{"a": 1} and then {"b": 2}')).toBe('{"a": 1}');
  });

  it("ignores non-json fences when choosing a fence, but may still scan into them", () => {
    const text = [fence("const x = { a: 1 };", "ts"), 'Final: {"summary": "ok"}'].join("\n");
    // No ```json fence exists, so the whole-text scan wins and finds the FIRST
    // balanced object -- which is the TypeScript snippet. Documented behavior.
    expect(extractJsonObject(text)).toBe("{ a: 1 }");
  });

  it("prefers a later ```json fence over an earlier non-json fence", () => {
    const text = [fence("{ a: 1 }", "ts"), fence('{"summary": "ok"}')].join("\n");
    expect(extractJsonObject(text)).toBe('{"summary": "ok"}');
  });

  it("skips an unbalanced leading object and finds a later balanced one", () => {
    const text = '{"broken": "no close" ... then {"good": 1}';
    expect(extractJsonObject(text)).toBe('{"good": 1}');
  });

  it("returns undefined when every brace lives inside an unterminated string", () => {
    expect(extractJsonObject('prefix "{ unterminated string')).toBeUndefined();
  });
});

describe("parsePulseReport: success paths", () => {
  it("parses a fenced full report", () => {
    const report = {
      summary: "Checked CI.",
      findings: [{ title: "Build failing", severity: "warning" }],
      ticketOps: [{ op: "create", title: "Fix build" }],
      proposedActions: [{ type: "gh.issue.comment", params: { number: 1, body: "hi" } }],
    };
    const result = parsePulseReport(`Investigation done.\n${fence(JSON.stringify(report))}`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.summary).toBe("Checked CI.");
      expect(result.report.findings).toHaveLength(1);
      expect(result.report.ticketOps).toHaveLength(1);
      expect(result.report.proposedActions).toHaveLength(1);
    }
  });

  it("applies schema defaults for omitted arrays and fields", () => {
    const result = parsePulseReport(fence(MINIMAL_REPORT));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.findings).toEqual([]);
      expect(result.report.ticketOps).toEqual([]);
      expect(result.report.proposedActions).toEqual([]);
    }
  });

  it("applies nested defaults (finding severity/detail, op priority/resolution, action reason)", () => {
    const report = {
      summary: "s",
      findings: [{ title: "t" }],
      ticketOps: [
        { op: "create", title: "new ticket" },
        { op: "close", key: "PL-3" },
      ],
      proposedActions: [{ type: "gh.pr.comment", params: { number: 2, body: "x" } }],
    };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.findings[0]).toMatchObject({ severity: "info", detail: "" });
      expect(result.report.ticketOps[0]).toMatchObject({
        op: "create",
        priority: "medium",
        body: "",
        labels: [],
      });
      expect(result.report.ticketOps[1]).toMatchObject({ op: "close", resolution: "done" });
      expect(result.report.proposedActions[0]).toMatchObject({ reason: "" });
    }
  });

  it("uses the LAST fence when the model emitted a draft first", () => {
    const text = [
      fence('{"summary": "draft version"}'),
      "Wait, refining…",
      fence('{"summary": "final version"}'),
    ].join("\n");
    const result = parsePulseReport(text);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.report.summary).toBe("final version");
  });

  it("parses an unfenced report embedded in prose", () => {
    const result = parsePulseReport(`Here you go: ${MINIMAL_REPORT} — bye.`);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.report.summary).toBe("all quiet");
  });
});

describe("parsePulseReport: failure paths", () => {
  it("names extraction failure on garbage input", () => {
    const result = parsePulseReport("total garbage, not a report at all");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("extraction failed");
      expect(result.error).toContain("no JSON object found");
    }
  });

  it("names extraction failure on the empty string", () => {
    const result = parsePulseReport("");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("extraction failed");
  });

  it("names a JSON syntax error for balanced-but-invalid JSON", () => {
    const result = parsePulseReport(fence('{"summary": }'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("JSON syntax error");
  });

  it("names the offending field when valid JSON fails the schema", () => {
    const result = parsePulseReport(fence('{"notSummary": "x"}'));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("schema validation");
      expect(result.error).toContain("summary");
    }
  });

  it("rejects an empty summary and says so", () => {
    const result = parsePulseReport(fence('{"summary": ""}'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("summary");
  });

  it("reports nested paths for bad array elements", () => {
    const report = { summary: "s", findings: [{ detail: "missing a title" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("findings.0.title");
  });

  it("rejects malformed ticket keys with the PL-12 hint", () => {
    const report = { summary: "s", ticketOps: [{ op: "close", key: "XX-9" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("key");
      expect(result.error).toContain("PL-12");
    }
  });

  it("rejects an unknown ticket op discriminator", () => {
    const report = { summary: "s", ticketOps: [{ op: "destroy", key: "PL-1" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("ticketOps.0");
  });

  it("rejects a report where the root is an array", () => {
    const result = parsePulseReport("[1, 2, 3]");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("extraction failed");
  });

  it("rejects the empty object naming the missing summary", () => {
    const result = parsePulseReport("{}");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("schema validation");
      expect(result.error).toContain("summary");
    }
  });

  it("rejects a non-object params on a proposed action", () => {
    const report = { summary: "s", proposedActions: [{ type: "gh.issue.comment", params: "oops" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("proposedActions.0.params");
  });

  it("rejects a non-array findings field", () => {
    const result = parsePulseReport(fence('{"summary": "s", "findings": "nope"}'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("findings");
  });

  it("rejects an out-of-range severity", () => {
    const report = { summary: "s", findings: [{ title: "t", severity: "catastrophic" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("findings.0.severity");
  });

  it("rejects a status value that is only legal on the DB row, not on an update op", () => {
    const report = { summary: "s", ticketOps: [{ op: "update", key: "PL-1", status: "done" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("ticketOps.0.status");
  });

  it("reports multiple issues in one error message", () => {
    const report = { summary: "", findings: [{ detail: "no title" }] };
    const result = parsePulseReport(fence(JSON.stringify(report)));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("summary");
      expect(result.error).toContain("findings.0.title");
      expect(result.error).toContain(";");
    }
  });

  it("never throws on adversarial input", () => {
    const nasties = [
      "",
      "{",
      "}",
      "{{{{{{",
      '{"a": "\\',
      "```json\n```",
      "null",
      '"just a string"',
      "{}".repeat(200),
    ];
    for (const text of nasties) {
      expect(() => parsePulseReport(text)).not.toThrow();
      expect(parsePulseReport(text).ok).toBe(false);
    }
  });
});

import { describe, expect, it } from "vitest";
import { ACTION_DEFS, MAX_BODY_CHARS, getActionDef } from "./action-defs.js";

// Bodies reach `gh` as an argv entry (`--body <text>`). Windows CreateProcess
// caps the WHOLE command line at 32767 characters, so a body larger than that
// could never be spawned — the action would die at exec time instead of being
// rejected up front. The registry therefore refuses oversized bodies, and the
// runner records them as validation-skipped (auditable) actions.
const WINDOWS_COMMAND_LINE_LIMIT = 32767;

describe("ACTION_DEFS body caps fit a Windows command line", () => {
  it("caps bodies well below the CreateProcess limit, with argv headroom", () => {
    expect(MAX_BODY_CHARS).toBe(25_000);
    expect(MAX_BODY_CHARS).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
    // room for the exe path, -R owner/name, flags and quoting
    expect(WINDOWS_COMMAND_LINE_LIMIT - MAX_BODY_CHARS).toBeGreaterThan(5_000);
  });

  const bodyCases: Array<{ type: string; make: (body: string) => Record<string, unknown> }> = [
    { type: "gh.issue.comment", make: (body) => ({ number: 1, body }) },
    { type: "gh.pr.comment", make: (body) => ({ number: 1, body }) },
    { type: "gh.issue.create", make: (body) => ({ title: "t", body }) },
    { type: "gh.issue.close", make: (comment) => ({ number: 1, comment }) },
    { type: "gh.pr.close", make: (comment) => ({ number: 1, comment }) },
  ];

  for (const { type, make } of bodyCases) {
    it(`${type}: accepts ${MAX_BODY_CHARS} chars and rejects one more`, () => {
      const def = getActionDef(type);
      expect(def).toBeDefined();
      expect(def!.params.safeParse(make("x".repeat(MAX_BODY_CHARS))).success).toBe(true);
      expect(def!.params.safeParse(make("x".repeat(MAX_BODY_CHARS + 1))).success).toBe(false);
      // The old 60000 cap would have spawned an impossible command line.
      expect(def!.params.safeParse(make("x".repeat(60_000))).success).toBe(false);
    });
  }

  it("every def still has a type, risk, title and params schema", () => {
    for (const def of ACTION_DEFS) {
      expect(def.type.length).toBeGreaterThan(0);
      expect(["safe", "risky"]).toContain(def.risk);
      expect(def.title.length).toBeGreaterThan(0);
      expect(typeof def.params.safeParse).toBe("function");
    }
  });
});

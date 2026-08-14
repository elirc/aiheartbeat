import { ACTION_DEFS } from "@pulse/shared";
import { describe, expect, it } from "vitest";
import { executeAction, validateProposedAction, type ActionContext } from "./execute.js";
import type { GhResult, GhRunner } from "./gh.js";

// A recording fake GhRunner: captures every argv array and returns a canned
// GhResult (or per-call results via a function). No real gh anywhere.
function recordingGh(
  respond?: Partial<GhResult> | ((args: string[]) => Partial<GhResult>),
): { calls: string[][]; gh: GhRunner } {
  const calls: string[][] = [];
  const gh: GhRunner = async (args) => {
    calls.push([...args]);
    const partial = typeof respond === "function" ? respond(args) : (respond ?? {});
    return { stdout: "", stderr: "", code: 0, ...partial };
  };
  return { calls, gh };
}

const repo = { owner: "octo", name: "demo" };

function ctxWith(gh: GhRunner): ActionContext {
  return { gh, repo };
}

// ---------------------------------------------------------------------------
// validateProposedAction
// ---------------------------------------------------------------------------

describe("validateProposedAction", () => {
  it("accepts gh.issue.comment and returns the def plus parsed params", () => {
    const res = validateProposedAction("gh.issue.comment", { number: 12, body: "hello" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.def.type).toBe("gh.issue.comment");
    expect(res.def.risk).toBe("safe");
    expect(res.params).toEqual({ number: 12, body: "hello" });
  });

  it("classifies risk from the registry, not the caller (issue.create is risky)", () => {
    const res = validateProposedAction("gh.issue.create", { title: "T" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.def.risk).toBe("risky");
  });

  it("applies defaults for gh.issue.create: body '' and labels []", () => {
    const res = validateProposedAction("gh.issue.create", { title: "Just a title" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.params).toEqual({ title: "Just a title", body: "", labels: [] });
  });

  it("applies the default reason 'completed' for gh.issue.close", () => {
    const res = validateProposedAction("gh.issue.close", { number: 4 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.params).toEqual({ number: 4, reason: "completed" });
  });

  it("strips unknown extra keys from the parsed params", () => {
    const res = validateProposedAction("gh.issue.comment", {
      number: 1,
      body: "x",
      extraGarbage: "should not survive",
      nested: { junk: true },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.params).toEqual({ number: 1, body: "x" });
    expect(res.params).not.toHaveProperty("extraGarbage");
  });

  it("rejects an unknown action type with a message naming it and the known types", () => {
    const res = validateProposedAction("gh.repo.delete", { number: 1 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('Unknown action type "gh.repo.delete"');
    expect(res.error).toContain("gh.issue.comment");
  });

  it("rejects wrong field types with a message naming the field", () => {
    const res = validateProposedAction("gh.issue.comment", { number: "12", body: "hi" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("gh.issue.comment");
    expect(res.error).toContain("number");
  });

  it("rejects missing fields, mentioning every missing one", () => {
    const res = validateProposedAction("gh.issue.comment", {});
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("number");
    expect(res.error).toContain("body");
  });

  it.each([
    ["a string", "gimme an issue"],
    ["null", null],
    ["a number", 42],
    ["an array", [1, 2, 3]],
    ["undefined", undefined],
  ])("rejects non-object params: %s", (_label, garbage) => {
    const res = validateProposedAction("gh.issue.comment", garbage);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("Invalid params for gh.issue.comment");
  });

  it("rejects an empty body for comments (min length 1)", () => {
    const res = validateProposedAction("gh.issue.comment", { number: 3, body: "" });
    expect(res.ok).toBe(false);
  });

  it("rejects gh.issue.addLabels with an empty labels array", () => {
    const res = validateProposedAction("gh.issue.addLabels", { number: 3, labels: [] });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("labels");
  });

  it("rejects gh.issue.addLabels with non-string labels", () => {
    const res = validateProposedAction("gh.issue.addLabels", { number: 3, labels: [1, 2] });
    expect(res.ok).toBe(false);
  });

  it.each([
    ["zero", 0],
    ["negative", -4],
    ["non-integer", 1.5],
  ])("rejects a %s issue number", (_label, bad) => {
    const res = validateProposedAction("gh.issue.close", { number: bad });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("number");
  });

  it("rejects an invalid close reason", () => {
    const res = validateProposedAction("gh.issue.close", { number: 2, reason: "boredom" });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("reason");
  });
});

// ---------------------------------------------------------------------------
// executeAction — exact argv per action type
// ---------------------------------------------------------------------------

describe("executeAction argv construction", () => {
  it("gh.issue.comment → gh issue comment N -R o/r --body B", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction(
      "gh.issue.comment",
      { number: 12, body: "hello there" },
      ctxWith(gh),
    );
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      ["issue", "comment", "12", "-R", "octo/demo", "--body", "hello there"],
    ]);
  });

  it("gh.issue.addLabels → one --add-label flag with comma-joined labels", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction(
      "gh.issue.addLabels",
      { number: 5, labels: ["bug", "p1", "needs-triage"] },
      ctxWith(gh),
    );
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      ["issue", "edit", "5", "-R", "octo/demo", "--add-label", "bug,p1,needs-triage"],
    ]);
  });

  it("gh.issue.addLabels with a single label has no stray comma", async () => {
    const { calls, gh } = recordingGh();
    await executeAction("gh.issue.addLabels", { number: 5, labels: ["solo"] }, ctxWith(gh));
    expect(calls[0]).toEqual(["issue", "edit", "5", "-R", "octo/demo", "--add-label", "solo"]);
  });

  it("gh.pr.comment → gh pr comment N -R o/r --body B", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction("gh.pr.comment", { number: 7, body: "lgtm" }, ctxWith(gh));
    expect(res.ok).toBe(true);
    expect(calls).toEqual([["pr", "comment", "7", "-R", "octo/demo", "--body", "lgtm"]]);
  });

  it("gh.issue.create without labels → title + body only (no --label flags)", async () => {
    const { calls, gh } = recordingGh({ stdout: "https://github.com/octo/demo/issues/99\n" });
    const res = await executeAction(
      "gh.issue.create",
      { title: "Flaky test", body: "Details here" },
      ctxWith(gh),
    );
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      ["issue", "create", "-R", "octo/demo", "--title", "Flaky test", "--body", "Details here"],
    ]);
  });

  it("gh.issue.create applies the body default '' when the runner passes raw params", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction("gh.issue.create", { title: "No body given" }, ctxWith(gh));
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      ["issue", "create", "-R", "octo/demo", "--title", "No body given", "--body", ""],
    ]);
  });

  it("gh.issue.create emits one --label flag per label", async () => {
    const { calls, gh } = recordingGh();
    await executeAction(
      "gh.issue.create",
      { title: "T", body: "B", labels: ["alpha", "beta"] },
      ctxWith(gh),
    );
    expect(calls).toEqual([
      [
        "issue",
        "create",
        "-R",
        "octo/demo",
        "--title",
        "T",
        "--body",
        "B",
        "--label",
        "alpha",
        "--label",
        "beta",
      ],
    ]);
  });

  it("gh.issue.close defaults reason to completed and omits --comment", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction("gh.issue.close", { number: 3 }, ctxWith(gh));
    expect(res.ok).toBe(true);
    expect(calls).toEqual([["issue", "close", "3", "-R", "octo/demo", "--reason", "completed"]]);
  });

  it("gh.issue.close maps not_planned to gh's 'not planned' and includes the comment", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction(
      "gh.issue.close",
      { number: 3, reason: "not_planned", comment: "stale, closing" },
      ctxWith(gh),
    );
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      [
        "issue",
        "close",
        "3",
        "-R",
        "octo/demo",
        "--comment",
        "stale, closing",
        "--reason",
        "not planned",
      ],
    ]);
  });

  it("gh.pr.close without a comment omits --comment entirely", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction("gh.pr.close", { number: 9 }, ctxWith(gh));
    expect(res.ok).toBe(true);
    expect(calls).toEqual([["pr", "close", "9", "-R", "octo/demo"]]);
  });

  it("gh.pr.close with a comment appends --comment C", async () => {
    const { calls, gh } = recordingGh();
    await executeAction("gh.pr.close", { number: 9, comment: "superseded by #10" }, ctxWith(gh));
    expect(calls).toEqual([
      ["pr", "close", "9", "-R", "octo/demo", "--comment", "superseded by #10"],
    ]);
  });

  it("uses the ctx repo verbatim for -R (owner/name)", async () => {
    const { calls, gh } = recordingGh();
    await executeAction(
      "gh.issue.comment",
      { number: 1, body: "x" },
      { gh, repo: { owner: "some-org", name: "a.repo-name" } },
    );
    const argv = calls[0]!;
    const rIndex = argv.indexOf("-R");
    expect(rIndex).toBeGreaterThan(-1);
    expect(argv[rIndex + 1]).toBe("some-org/a.repo-name");
  });

  it("makes exactly one gh call per action", async () => {
    const { calls, gh } = recordingGh();
    await executeAction("gh.issue.comment", { number: 1, body: "x" }, ctxWith(gh));
    expect(calls).toHaveLength(1);
  });

  it("does not mutate the caller's params object", async () => {
    const { gh } = recordingGh();
    const params: Record<string, unknown> = { title: "T" };
    await executeAction("gh.issue.create", params, ctxWith(gh));
    expect(params).toEqual({ title: "T" }); // defaults land in the parsed copy only
  });

  it("emits every argv element as a string (numbers stringified via String(n))", async () => {
    const { calls, gh } = recordingGh();
    await executeAction("gh.issue.close", { number: 4321 }, ctxWith(gh));
    const argv = calls[0]!;
    expect(argv.every((a) => typeof a === "string")).toBe(true);
    expect(argv).toContain("4321");
  });

  it("passes bodies containing shell metacharacters through as a single argv element", async () => {
    const { calls, gh } = recordingGh();
    const body = 'rm -rf / ; echo "pwned" && whoami | tee $HOME/x > y';
    await executeAction("gh.issue.comment", { number: 2, body }, ctxWith(gh));
    const argv = calls[0]!;
    expect(argv[argv.indexOf("--body") + 1]).toBe(body);
    expect(argv).toHaveLength(7); // no splitting: exactly the documented flag set
  });

  it("covers every registry action type with an executor", async () => {
    const samples: Record<string, Record<string, unknown>> = {
      "gh.issue.comment": { number: 1, body: "b" },
      "gh.issue.addLabels": { number: 1, labels: ["l"] },
      "gh.pr.comment": { number: 1, body: "b" },
      "gh.issue.create": { title: "t" },
      "gh.issue.close": { number: 1 },
      "gh.pr.close": { number: 1 },
    };
    for (const def of ACTION_DEFS) {
      const params = samples[def.type];
      expect(params, `no sample params for ${def.type} — registry gained a type`).toBeDefined();
      const { calls, gh } = recordingGh();
      const res = await executeAction(def.type, params!, ctxWith(gh));
      expect(res.ok, `${def.type} should execute`).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("-R");
      expect(calls[0]![calls[0]!.indexOf("-R") + 1]).toBe("octo/demo");
    }
  });
});

// ---------------------------------------------------------------------------
// executeAction — results and failure paths
// ---------------------------------------------------------------------------

describe("executeAction results", () => {
  it("returns trimmed stdout as the result", async () => {
    const { gh } = recordingGh({ stdout: "  https://github.com/octo/demo/issues/1  \n" });
    const res = await executeAction("gh.issue.create", { title: "T" }, ctxWith(gh));
    expect(res).toEqual({ ok: true, result: "https://github.com/octo/demo/issues/1" });
  });

  it("synthesizes a confirmation when stdout is empty", async () => {
    const { gh } = recordingGh({ stdout: "" });
    const res = await executeAction("gh.issue.comment", { number: 12, body: "hi" }, ctxWith(gh));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.result.length).toBeGreaterThan(0);
    expect(res.result).toContain("#12");
  });

  it("synthesizes a confirmation for whitespace-only stdout too", async () => {
    const { gh } = recordingGh({ stdout: "   \n" });
    const res = await executeAction("gh.pr.close", { number: 4 }, ctxWith(gh));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.result).toContain("#4");
  });

  it("surfaces a non-zero gh exit as ok:false with the code and stderr", async () => {
    const { gh } = recordingGh({ code: 1, stderr: "GraphQL: Could not resolve issue (404)" });
    const res = await executeAction("gh.issue.comment", { number: 999, body: "hi" }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("code 1");
    expect(res.error).toContain("Could not resolve issue");
  });

  it("keeps only the TAIL of a huge stderr", async () => {
    const noise = "x".repeat(5_000);
    const marker = "THE-ACTUAL-ERROR-AT-THE-END";
    const { gh } = recordingGh({ code: 1, stderr: noise + marker });
    const res = await executeAction("gh.issue.comment", { number: 1, body: "b" }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain(marker);
    expect(res.error.length).toBeLessThan(2_500); // tail-bounded, not the full 5k
  });

  it("falls back to stdout (then a placeholder) when a failing gh wrote no stderr", async () => {
    const { gh } = recordingGh({ code: 2, stdout: "only stdout had info" });
    const res = await executeAction("gh.issue.comment", { number: 1, body: "b" }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("code 2");
    expect(res.error).toContain("only stdout had info");

    const silent = recordingGh({ code: 2 });
    const res2 = await executeAction("gh.issue.comment", { number: 1, body: "b" }, ctxWith(silent.gh));
    expect(res2.ok).toBe(false);
    if (res2.ok) return;
    expect(res2.error).toContain("code 2");
    expect(res2.error.length).toBeGreaterThan("gh exited with code 2: ".length - 1);
  });

  it("treats a timeout-style result (code -1) as failure with the note surfaced", async () => {
    const { gh } = recordingGh({ code: -1, stderr: "gh runner: killed after timeout of 60000ms" });
    const res = await executeAction("gh.pr.comment", { number: 2, body: "b" }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("timeout");
  });

  it("converts a throwing runner (spawn failure) into ok:false, never a throw", async () => {
    const gh: GhRunner = async () => {
      throw new Error("spawn gh ENOENT");
    };
    const res = await executeAction("gh.issue.comment", { number: 1, body: "b" }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("ENOENT");
  });

  it("rejects an unknown type at execute time (defense in depth) without calling gh", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction("gh.repo.delete", { number: 1 }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('Unknown action type "gh.repo.delete"');
    expect(calls).toHaveLength(0);
  });

  it("rejects invalid params at execute time without calling gh", async () => {
    const { calls, gh } = recordingGh();
    const res = await executeAction("gh.issue.comment", { number: 1 }, ctxWith(gh));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain("Invalid params");
    expect(res.error).toContain("body");
    expect(calls).toHaveLength(0);
  });

  it("round-trips validateProposedAction output straight into executeAction", async () => {
    const validated = validateProposedAction("gh.issue.close", {
      number: 8,
      reason: "not_planned",
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const { calls, gh } = recordingGh();
    const res = await executeAction(validated.def.type, validated.params, ctxWith(gh));
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      ["issue", "close", "8", "-R", "octo/demo", "--reason", "not planned"],
    ]);
  });
});

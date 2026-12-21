// The briefing's bounds: a huge source still gives a briefing under the cap, and every cut says
// what was left out (a silent cut would hand the next agent a wrong picture).
import type { Thread } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import type { Standing } from "../criteria/read.ts";
import type { ThreadView } from "../engine/view.ts";
import { clip, MAX_BRIEFING, renderBriefing } from "./briefing.ts";
import type { SourceFacts } from "./facts.ts";

function facts(over: Partial<SourceFacts> = {}): SourceFacts {
  const thread = {
    id: "thr_1",
    label: "A",
    title: "Fix the login redirect",
    taskId: "tsk_1",
    binding: { provider: "codex", model: "gpt-6" },
    state: "open",
  } as unknown as Thread;
  const view = { thread, queue: [] } as unknown as ThreadView;
  return {
    view,
    task: null,
    firstInput: "Fix the login redirect",
    criteria: [],
    runs: [],
    runCount: 0,
    tree: "a".repeat(40),
    changes: null,
    checks: [],
    report: null,
    lastMessage: null,
    runSession: null,
    unanswered: [],
    excerpts: [],
    activeChildren: 0,
    leaseFree: true,
    ...over,
  };
}

describe("briefing", () => {
  it("stays under the cap and marks every cut", () => {
    const files = Array.from({ length: 300 }, (_, i) => ({
      path: `src/file-${String(i).padStart(3, "0")}.ts`,
      status: "modified" as const,
      insertions: 1,
      deletions: 0,
      binary: false,
    }));
    const big = facts({
      firstInput: "x".repeat(50_000),
      changes: {
        baseTree: "b".repeat(40),
        files,
        stats: { files: 300, insertions: 300, deletions: 0, binary: 0 },
      },
      lastMessage: { runSeq: 1, text: "y".repeat(50_000) },
    });
    const { text, sections } = renderBriefing(big);
    expect(text.length).toBeLessThanOrEqual(MAX_BRIEFING + 120);
    expect(text).toContain("… [cut: 44000 more characters]");
    expect(text).toContain("… and 220 more files.");
    expect(text).toContain("- modified src/file-079.ts: +1 -0");
    expect(text).not.toContain("src/file-080.ts");
    expect(sections.find((s) => s.id === "report")?.included).toBe(true);
    expect(renderBriefing(big).text).toBe(text);
  });

  it("never splits a character when it cuts", () => {
    const cut = clip(`${"a".repeat(9)}😀tail`, 10);
    expect(cut).toBe(`${"a".repeat(9)}… [cut: 6 more characters]`);
  });

  it("says which done criteria still need work, and never that an accepted failure passed", () => {
    const on = (status: string | null, state = "current", met = false) =>
      ({
        criterion: { kind: "command", text: `pnpm ${status ?? "none"}` },
        verdict: status && { status, freshness: { state } },
        met,
      }) as unknown as Standing;
    const criteria = [
      on("passed", "current", true),
      on("passed", "stale"),
      on("failed"),
      on("overridden"),
      on(null),
    ];
    const { text } = renderBriefing(facts({ criteria }));
    expect(text).toContain(
      [
        "## Done when\n",
        "- (command, passed) pnpm passed",
        "- (command, not proven yet) pnpm passed",
        "- (command, fails) pnpm failed",
        "- (command, fails, which the user accepted) pnpm overridden",
        "- (command, not proven yet) pnpm none",
      ].join("\n"),
    );
  });

  it("leaves out sections with nothing in them and says so in the list", () => {
    const { text, sections } = renderBriefing(facts());
    const included = sections.filter((s) => s.included).map((s) => s.id);
    expect(included).toEqual(["request", "progress", "changes", "checks", "snapshot"]);
    expect(text).toContain("Nothing has run yet.");
    expect(text).toContain("Mythra hasn't run any checks on this thread.");
    expect(text).not.toContain("## Done when");
  });
});

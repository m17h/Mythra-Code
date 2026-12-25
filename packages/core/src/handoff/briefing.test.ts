// The briefing's bounds: a huge source still gives a briefing under the cap, and every cut says
// what was left out (a silent cut would hand the next agent a wrong picture).
import type { Thread } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import type { Standing } from "../criteria/read.ts";
import type { ThreadView } from "../engine/view.ts";
import { clip, MAX_BRIEFING, MAX_QUEUED, queuedNotice, renderBriefing } from "./briefing.ts";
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

  it("carries queued messages whole, and the notice gives in full each one that isn't there", () => {
    const of = (...texts: string[]) => {
      const queue = texts.map((text) => ({ input: { text } })) as unknown as ThreadView["queue"];
      const { view } = facts();
      return { queue, text: renderBriefing(facts({ view: { ...view, queue } })).text };
    };
    // More than ten, and longer than a line's usual bound.
    const long = `Also this:\n\n${"z".repeat(3_000)}`;
    const all = of(...Array.from({ length: 11 }, (_, i) => `Message ${i}`), long);
    expect(all.text).toContain("   11. Message 10\n");
    expect(all.text).toContain("z".repeat(3_000));
    expect(queuedNotice(all.text, all.queue)).toBe(
      " Its 12 queued messages are in the briefing and no longer queued here.",
    );

    const huge = "h".repeat(MAX_QUEUED);
    const some = of("Fits", huge, "After it");
    expect(some.text).toContain("… and 2 queued messages too long to fit here.");
    const notice = queuedNotice(some.text, some.queue);
    expect(notice).toContain("1 of its 3 queued messages is in the briefing in full");
    expect(notice).toContain(`\n\n2. ${huge}\n\n3. After it`);
    // One the user took out of the briefing isn't in it either.
    expect(queuedNotice(all.text.replace("4. Message 3", ""), all.queue)).toContain(
      "11 of its 12 queued messages are in the briefing in full",
    );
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

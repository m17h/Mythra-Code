// The Inbox's rules that guard real bugs: answering or acting advances to the next entry (never
// back to the top, never to nothing while entries remain), a sub-agent's entry never shows
// (decisions/0006), opening goes to the Receipt or the thread without answering anything, and what the
// app opens on the Inbox for is only what is new there.
import { describe, expect, it } from "vitest";
import { type DeskEntry, inboxSections, nextSelection, primarySurface } from "./model.ts";
import { isNews, waiting } from "./news.ts";

function entry(id: string, bucket: 1 | 2 | 3 | 4, extra: Partial<DeskEntry> = {}): DeskEntry {
  return {
    id,
    hostId: "host",
    bucket,
    kind:
      bucket === 1
        ? "approval"
        : bucket === 2
          ? "checksFailed"
          : bucket === 3
            ? "readyToReview"
            : "running",
    projectId: "prj_1",
    threadId: `thr_${id}`,
    title: id,
    detail: "",
    since: "2026-12-19T10:00:00.000Z",
    refs: {},
    ...extra,
  } as DeskEntry;
}

describe("answering or acting advances to the next entry", () => {
  const before = ["a", "b", "c", "d"];

  it("moves to the entry that followed the answered one", () => {
    expect(nextSelection(before, "b", ["a", "c", "d"])).toBe("c");
  });

  it("skips entries that left at the same time", () => {
    expect(nextSelection(before, "b", ["a", "d"])).toBe("d");
  });

  it("moves to the one before when the last entry is answered", () => {
    expect(nextSelection(before, "d", ["a", "b", "c"])).toBe("c");
  });

  it("keeps the selection when other entries arrive or leave", () => {
    expect(nextSelection(before, "c", ["x", "a", "c"])).toBe("c");
  });

  it("selects nothing once the Inbox is empty, and the first entry when nothing was selected", () => {
    expect(nextSelection(before, "a", [])).toBeNull();
    expect(nextSelection([], null, ["a", "b"])).toBe("a");
  });
});

describe("what the Inbox shows", () => {
  it("never shows a sub-agent's entry, even if an engine sent one (decisions/0006)", () => {
    const s = inboxSections([
      entry("own", 1),
      entry("child", 1, { parentThreadId: "thr_own" as never }),
      entry("childRun", 4, { parentThreadId: "thr_own" as never }),
    ]);
    expect(s.needs.map((e) => e.id)).toEqual(["own"]);
    expect(s.running).toEqual([]);
  });

  it("opens a failed or ready attempt's Receipt, and a request's thread", () => {
    const failed = entry("f", 2, { refs: { receiptId: "rcp_1" as never } });
    expect(primarySurface(failed)).toMatchObject({ kind: "receipt", receiptId: "rcp_1" });
    expect(primarySurface(entry("q", 1, { refs: { requestId: "req_1" as never } }))).toMatchObject({
      kind: "thread",
      threadId: "thr_q",
    });
  });
});

describe("what is new since the window was last open", () => {
  const ready = entry("review:a", 3);
  const before = waiting([ready, entry("asks", 1)]);
  const news = (...now: DeskEntry[]) => isNews(waiting(now), before);

  it.each<[string, boolean, DeskEntry[]]>([
    ["the same", false, [ready, entry("asks", 1)]],
    ["a question answered elsewhere", false, [ready]],
    ["a new question", true, [ready, entry("asks again", 1)]],
    ["the same attempt finished again", true, [{ ...ready, since: "2026-12-19T11:00:00.000Z" }]],
    ["its checks failed after that", true, [entry("review:a", 2)]],
    ["work that only started", false, [ready, entry("works", 4)]],
    ["a sub-agent's", false, [entry("child", 1, { parentThreadId: "thr_a" as never })]],
  ])("%s", (_, expected, now) => expect(news(...now)).toBe(expected));
});

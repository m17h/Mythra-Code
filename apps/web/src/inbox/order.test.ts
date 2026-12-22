// The Inbox's order (M4.6): what comes first, what the user's pins and moves change, and that a row
// on screen doesn't jump when something else changes.
import { makeDeskEntry, makeThread } from "@mythra/client/test-support";
import { INBOX_PINS_MAX, type InboxSettings } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import type { DeskEntry } from "./model.ts";
import {
  afterMove,
  arrange,
  baseRows,
  hold,
  isMoved,
  moveRow,
  NO_ROWS,
  type Sections,
  togglePin,
} from "./order.ts";

/** Minute `n` of the test hour, as an ISO time. */
const at = (n: number) => `2026-12-21T10:${String(n).padStart(2, "0")}:00.000Z`;

const entry = (id: string, bucket: 1 | 2 | 3 | 4, minute: number, o: object = {}) =>
  makeDeskEntry({
    id,
    bucket,
    kind: { 1: "approval", 2: "checksFailed", 3: "readyToReview", 4: "running" }[bucket],
    threadId: `thr_${id}`,
    title: id,
    since: at(minute),
    ...o,
  }) as DeskEntry;

const thread = (id: string, minute: number, o: object = {}) =>
  makeThread({ id: `thr_${id}`, title: id, updatedAt: at(minute), ...o });

const NONE: InboxSettings = { pinned: [], order: [] };
const prefs = (o: { pinned?: string[]; order?: string[] }) =>
  ({
    pinned: (o.pinned ?? []).map((t) => `thr_${t}`),
    order: (o.order ?? []).map((t) => `thr_${t}`),
  }) as InboxSettings;

const kept = (t: { review: string }) => t.review === "kept";
const rowsOf = (entries: DeskEntry[], threads: ReturnType<typeof thread>[] = []) =>
  baseRows(entries, threads, { isChat: (p) => p === "prj_chats", canLand: kept });

/** The titles in each section that has any. */
function titles(s: Sections): Partial<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [kind, rows] of Object.entries(s)) {
    if (rows.length > 0) out[kind] = rows.map((r) => r.title);
  }
  return out;
}

describe("the default order", () => {
  it("goes from what needs you to what's idle, each once", () => {
    const rows = rowsOf(
      [
        entry("asks", 1, 5),
        entry("failed", 2, 4),
        entry("ready", 3, 3),
        entry("works", 4, 2),
        entry("waits", 4, 1, { kind: "followUpWaiting" }),
      ],
      [
        // Threads the Desk speaks for aren't listed again.
        thread("asks", 5),
        thread("ready", 9),
        thread("kept", 8, { review: "kept" }),
        thread("idle", 7),
        thread("child", 7, {
          lineage: { kind: "child", parentThreadId: "thr_asks", childTaskId: "dlg_x" },
        }),
        thread("archived", 7, { state: "archived" }),
        thread("chat", 7, { projectId: "prj_chats" }),
      ],
    );
    expect(titles(arrange(rows, NONE))).toEqual({
      needs: ["asks"],
      failed: ["failed"],
      review: ["ready"],
      land: ["kept"],
      running: ["works"],
      followUps: ["waits"],
      idle: ["idle"],
    });
  });

  it("lists the oldest first, and idle threads latest first", () => {
    const rows = rowsOf(
      [entry("b", 1, 2), entry("a", 1, 1), entry("c", 1, 3)],
      [thread("x", 1), thread("z", 3), thread("y", 2)],
    );
    const s = arrange(rows, NONE);
    expect(titles(s)).toEqual({ needs: ["a", "b", "c"], idle: ["z", "y", "x"] });
  });
});

describe("pins and moves", () => {
  const rows = rowsOf(
    [entry("a", 1, 1), entry("b", 1, 2), entry("c", 1, 3), entry("r", 3, 1), entry("w", 4, 1)],
    [thread("i", 1)],
  );

  it("puts pinned threads on top in the user's order, whatever they are, with their own section's words", () => {
    const s = arrange(rows, prefs({ pinned: ["i", "b", "gone"] }));
    expect(titles(s)).toEqual({
      pinned: ["i", "b"],
      needs: ["a", "c"],
      review: ["r"],
      running: ["w"],
    });
    expect(s.pinned.map((r) => r.section)).toEqual(["idle", "needs"]);
  });

  it("puts moved threads first in their section, the rest in the default order", () => {
    const s = arrange(rows, prefs({ order: ["c", "r", "gone"] }));
    expect(s.needs.map((r) => r.title)).toEqual(["c", "a", "b"]);
    expect(s.review.map((r) => r.title)).toEqual(["r"]);
    expect(isMoved(rows, prefs({ order: ["c"] }))).toBe(true);
    // An order that changes nothing on screen isn't offered back.
    expect(isMoved(rows, prefs({ order: ["a", "r"] }))).toBe(false);
  });

  it("pins at the end, unpins, and stops at the most there may be", () => {
    expect(togglePin(prefs({ pinned: ["a"] }), "thr_b")).toEqual(prefs({ pinned: ["a", "b"] }));
    expect(togglePin(prefs({ pinned: ["a", "b"] }), "thr_a")).toEqual(prefs({ pinned: ["b"] }));
    const full = prefs({ pinned: Array.from({ length: INBOX_PINS_MAX }, (_, i) => `p${i}`) });
    expect(togglePin(full, "thr_z")).toBeNull();
  });
});

describe("a row on screen keeps its place", () => {
  const s = (names: [string, number][]) =>
    arrange(
      rowsOf(
        [],
        names.map(([n, m]) => thread(n, m)),
      ),
      NONE,
    );

  it("when a thread's time changes, when one comes, and when one goes", () => {
    const first = s([
      ["a", 3],
      ["b", 2],
      ["c", 1],
    ]);
    expect(titles(first)).toEqual({ idle: ["a", "b", "c"] });
    // `c` changed just now: in a fresh order it would be first, but it stays.
    const changed = hold(
      first,
      s([
        ["a", 3],
        ["b", 2],
        ["c", 9],
      ]),
    );
    expect(titles(changed)).toEqual({ idle: ["a", "b", "c"] });
    // A new row goes in where the order says, next to a row that's there.
    const added = hold(
      changed,
      s([
        ["a", 3],
        ["b", 2],
        ["c", 9],
        ["d", 10],
      ]),
    );
    expect(titles(added)).toEqual({ idle: ["d", "a", "b", "c"] });
    const gone = hold(
      added,
      s([
        ["b", 2],
        ["c", 9],
        ["d", 10],
      ]),
    );
    expect(titles(gone)).toEqual({ idle: ["d", "b", "c"] });
    // The page opened again starts from the order as it is now.
    expect(
      titles(
        hold(
          NO_ROWS,
          s([
            ["b", 2],
            ["c", 9],
            ["d", 10],
          ]),
        ),
      ),
    ).toEqual({ idle: ["d", "c", "b"] });
  });
});

describe("moving a row one place", () => {
  const needs = (names: string[], order: string[] = []) =>
    arrange(rowsOf(names.map((n, i) => entry(n, 1, i))), prefs({ order }));
  const known = new Set(["a", "b", "c", "d", "x"].map((t) => `thr_${t}`));

  it.each<[string, string[], string[], string, 1 | -1, string[], string[] | null]>([
    ["up", ["a", "b", "c"], [], "c", -1, ["a", "c"], ["a", "c", "b"]],
    ["down", ["a", "b", "c"], [], "a", 1, ["b", "a"], ["b", "a", "c"]],
    ["up past a moved one", ["a", "b", "c"], ["c"], "a", -1, ["a", "c"], ["a", "c", "b"]],
    ["down past a default one", ["a", "b", "c"], ["c"], "a", 1, ["c", "b", "a"], ["c", "b", "a"]],
    ["keeps the order of other sections", ["a", "b"], ["x"], "b", -1, ["b", "x"], ["b", "a"]],
    ["lets go of threads that are gone", ["a", "b"], ["zzz"], "b", -1, ["b"], ["b", "a"]],
    ["at the end already", ["a", "b"], [], "b", 1, [], null],
  ])("%s", (_, names, order, row, by, saved, shown) => {
    const before = needs(names, order);
    const after = moveRow(before, `${row}`, by);
    if (shown === null) return expect(after).toBeNull();
    if (!after) throw new Error("it didn't move");
    expect(after.needs.map((r) => r.title)).toEqual(shown);
    const next = afterMove(after, `${row}`, prefs({ order }), known);
    expect(next.order).toEqual(saved.map((t) => `thr_${t}`));
    // Opened again, the page shows the same.
    expect(needs(names, saved).needs.map((r) => r.title)).toEqual(shown);
  });
});

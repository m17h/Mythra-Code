// What picking lines of a diff pins a finding to. The bugs it guards: a note that lands on other
// lines than the ones marked, one on removed lines taken for the attempt's own, one across lines the
// diff doesn't show, and one drawn in a diff its line numbers don't belong to.
import { expect, it } from "vitest";
import { covers, lastRowOf, pinnedIn, rangeOf, rangeWords, rowsOf } from "./diff.ts";

const lines = (text: string) =>
  text.split("|").map((l) => ({ t: l[0] as " " | "+" | "-", s: l.slice(1) }));
const rows = rowsOf([
  // 0 is unchanged, 1 and 2 replaced by 3, 4 unchanged, 5 only removed
  { oldStart: 4, oldLines: 5, newStart: 4, newLines: 3, lines: lines(" a|-b|-c|+B| d|-e") },
  // 6 is unchanged, 7 added
  { oldStart: 40, oldLines: 1, newStart: 38, newLines: 2, lines: lines(" x|+y") },
]);

it.each([
  ["one line it added", 3, 3, { side: "new", startLine: 5, endLine: 5 }, [3], "line 5"],
  [
    "lines it removed",
    1,
    2,
    { side: "old", startLine: 5, endLine: 6 },
    [1, 2],
    "removed lines 5–6",
  ],
  ["a replacement: its own line", 1, 3, { side: "new", startLine: 5, endLine: 5 }, [3], "line 5"],
  [
    "upwards, over all of them",
    4,
    0,
    { side: "new", startLine: 4, endLine: 6 },
    [0, 3, 4],
    "lines 4–6",
  ],
  [
    "on into the next hunk: it stops",
    5,
    7,
    { side: "old", startLine: 8, endLine: 8 },
    [5],
    "removed line 8",
  ],
  [
    "back into the last hunk: it stops",
    7,
    0,
    { side: "new", startLine: 38, endLine: 39 },
    [6, 7],
    "lines 38–39",
  ],
] as const)("pins %s", (_, from, to, range, marked, words) => {
  expect(rangeOf(rows, from, to)).toEqual(range);
  expect(rows.flatMap((r, i) => (covers(r, range) ? [i] : []))).toEqual(marked);
  expect(lastRowOf(rows, range)).toBe(marked.at(-1));
  expect(rangeWords(range)).toBe(words);
});

it("shows a finding only in the diff its lines are numbered in", () => {
  const f = { receiptId: "rcp_1", resolvedAt: undefined, outdated: undefined } as Parameters<
    typeof pinnedIn
  >[0];
  expect(pinnedIn(f, "rcp_1")).toBe(true);
  // The engine hasn't followed it to the newest Receipt yet.
  expect(pinnedIn(f, "rcp_2")).toBe(false);
  expect(pinnedIn({ ...f, outdated: true }, "rcp_1")).toBe(false);
  expect(lastRowOf(rows, { side: "new", startLine: 20, endLine: 21 })).toBe(-1);
});

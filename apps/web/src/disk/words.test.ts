// What Disk space and the Inbox's line say (M4.6): the budget states, what's picked for cleanup
// before the user touches anything, and the budget field.
import { describe, expect, it } from "vitest";
import { type DiskUsage, diskLine, type Folder, folderGroups, parseBudget } from "./words.ts";

const GB = 1024 ** 3;

const usage = (change: Partial<DiskUsage> = {}): DiskUsage => ({
  worktrees: { count: 12, bytes: 11 * GB },
  copies: { bytes: 0 },
  snapshots: { bytes: GB },
  unmeasured: 0,
  atLeast: false,
  typical: [],
  typicalBytes: null,
  freeBytes: null,
  measuring: false,
  measuredAt: "2026-12-21T12:00:00.000Z",
  ...change,
});
const nothing = { worktrees: { count: 0, bytes: 0 }, snapshots: { bytes: 0 } };

describe("diskLine", () => {
  it.each<[string, DiskUsage | null, number | undefined, string | null, boolean]>([
    ["an engine that doesn't measure", null, 20 * GB, null, false],
    ["nothing kept and no budget", usage(nothing), undefined, null, false],
    [
      "not measured yet",
      usage({ ...nothing, unmeasured: 3, measuring: true, measuredAt: null }),
      undefined,
      "Measuring what Mythra's worktrees and snapshots take on disk…",
      false,
    ],
    [
      "no budget",
      usage(),
      undefined,
      "Mythra's worktrees and snapshots take 12 GB on disk.",
      false,
    ],
    [
      "well under",
      usage(),
      20 * GB,
      "Mythra's worktrees and snapshots take 12 GB of your 20 GB disk budget.",
      false,
    ],
    [
      "near it, with one not measured",
      usage({ unmeasured: 1 }),
      15 * GB,
      "Mythra's worktrees and snapshots take at least 12 GB of your 15 GB disk budget.",
      true,
    ],
    [
      "over it",
      usage(),
      10 * GB,
      "Mythra's worktrees and snapshots take 12 GB, over your 10 GB disk budget.",
      true,
    ],
  ])("%s", (_, u, budget, text, near) => {
    const line = diskLine(u, budget);
    expect(line?.text ?? null).toBe(text);
    expect(line?.near ?? false).toBe(near);
  });
});

it("picks only work that's done with, and never what the engine says stays", () => {
  const folder = (work: string, stays: string | null = null) =>
    ({ checkoutId: `${work}${stays ? "!" : ""}`, work, stays }) as unknown as Folder;
  const groups = folderGroups([
    folder("landed"),
    folder("open"),
    folder("archived", "It has uncommitted changes (a.ts)."),
    folder("discarded"),
    folder("kept"),
    folder("handedOff"),
    // A kind this build doesn't know isn't taken for done.
    folder("somethingNew"),
  ]);
  const ids = (list: readonly Folder[]) => list.map((f) => String(f.checkoutId));
  expect(ids(groups.done)).toEqual(["landed", "discarded", "handedOff"]);
  expect(ids(groups.open)).toEqual(["open", "kept", "somethingNew"]);
  expect(ids(groups.stays)).toEqual(["archived!"]);
});

it.each([
  ["20", 20 * GB],
  [" 1.5 GB ", 1.5 * GB],
  ["1,5", 1.5 * GB],
  ["2 TB", 2048 * GB],
  ["", null],
  ["0", null],
  ["-3", null],
  ["ten", null],
  ["20 MB", null],
])("reads the budget %j", (text, bytes) => {
  const parsed = parseBudget(text);
  expect("bytes" in parsed ? parsed.bytes : null).toBe(bytes);
});

// A task's attempts stand together on the Inbox (M4.9 follow-ups). Two attempts used to be two rows
// with the same title, sections apart. Now they move as one, so the risks are: an attempt that asks
// isn't where the page opens, answering it takes the selection along with its sibling instead of on to
// the next request, a pin or a move leaves half a task behind, and a second attempt makes the row jump.
import { makeDeskEntry, makeThread } from "@mythra/client/test-support";
import type { InboxSettings } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { countOf, groupAttempts } from "./groups.ts";
import type { DeskEntry } from "./model.ts";
import {
  afterMove,
  arrange,
  baseRows,
  findRow,
  hold,
  type InboxRow,
  moveRow,
  type Sections,
  threadsOf,
  togglePin,
} from "./order.ts";
import { actionOff, attemptWords, rowWords, surfaceOf } from "./rows.ts";
import { nextStop, startAt, stopsOf } from "./stops.ts";

/** Minute `n` of the test hour, as an ISO time. */
const at = (n: number) => `2026-12-22T10:${String(n).padStart(2, "0")}:00.000Z`;

/** An attempt's thread, by task and letter: `upload B` is started after `upload A`. */
const attempt = (name: string, o: object = {}) => {
  const [task, label = "A"] = name.split(" ");
  return makeThread({
    ...{ id: `thr_${task}${label}`, taskId: `tsk_${task}`, title: task, label },
    ...{ createdAt: `2026-12-22T09:00:0${label.charCodeAt(0) - 65}.000Z`, ...o },
  });
};

type Kind = "asks" | "failed" | "ready" | "works";
const BUCKET = { asks: 1, failed: 2, ready: 3, works: 4 } as const;
const KIND = { asks: "approval", failed: "checksFailed", ready: "readyToReview", works: "running" };
const entry = (thread: ReturnType<typeof attempt>, kind: Kind, minute: number, n = "") =>
  makeDeskEntry({
    id: `${kind === "failed" ? "ready" : kind}:${thread.id}${n}`,
    ...{ bucket: BUCKET[kind], kind: KIND[kind], since: at(minute) },
    ...{ threadId: thread.id, taskId: thread.taskId, title: `${thread.title} · ${thread.label}` },
    refs: kind === "asks" ? { requestId: `req_${thread.id.slice(4)}${n}` } : {},
    detail: kind === "ready" ? "4 files changed" : "",
  }) as DeskEntry;

const NONE: InboxSettings = { pinned: [], order: [] };
const prefs = (o: { pinned?: string[]; order?: string[] }) =>
  ({
    pinned: (o.pinned ?? []).map((t) => `thr_${t}`),
    order: (o.order ?? []).map((t) => `thr_${t}`),
  }) as InboxSettings;

/** The page for these attempts, each given with its state and since when. */
function page(says: [name: string, kind: Kind | "idle", minute: number][], p = NONE): Sections {
  const threads = new Map(says.map(([name, , m]) => [name, attempt(name, { updatedAt: at(m) })]));
  const entries = says.flatMap(([name, kind, m], i) => {
    const t = threads.get(name);
    return t && kind !== "idle"
      ? [entry(t, kind, m, i > 0 && says[i - 1]?.[0] === name ? "2" : "")]
      : [];
  });
  const o = { isChat: () => false, canLand: () => false };
  return arrange(groupAttempts(baseRows(entries, [...threads.values()], o)), p);
}

/** Each section's rows: a task as `upload[A asks, B ready]`, a lone thread as its id says it. */
function drawn(s: Sections): Record<string, string[]> {
  const say = (r: InboxRow) => `${r.thread?.label} ${r.id.split(":")[0]}`;
  const out: Record<string, string[]> = {};
  for (const [kind, rows] of Object.entries(s)) {
    if (rows.length === 0) continue;
    out[kind] = rows.map((r) =>
      r.attempts ? `${r.title}[${r.attempts.map(say).join(", ")}]` : `${r.thread?.title} ${say(r)}`,
    );
  }
  return out;
}

const stops = (s: Sections, open: "running"[] = []) => stopsOf(s, new Set(open), new Map());

describe("a task's attempts are one block", () => {
  it("in the section of the most urgent one, in the order they were started, a lone thread by itself", () => {
    const s = page([
      ["upload B", "ready", 9],
      ["upload A", "asks", 5],
      ["upload C", "idle", 1],
      ["login A", "asks", 7],
      ["cache A", "works", 1],
      ["cache B", "works", 2],
    ]);
    expect(drawn(s)).toEqual({
      needs: ["upload[A asks, B ready, C idle]", "login A asks"],
      running: ["cache[A works, B works]"],
    });
    // What needs the user is counted as the sidebar does; what stands beside it isn't.
    expect([countOf("needs", s.needs), countOf("running", s.running)]).toEqual([2, 2]);
  });

  it("not for one thread that asks twice, nor for a sub-agent's hold", () => {
    expect(
      drawn(
        page([
          ["upload A", "asks", 1],
          ["upload A", "asks", 2],
        ]),
      ),
    ).toEqual({ needs: ["upload A asks", "upload A asks"] });
    const own = attempt("upload A");
    const lineage = { kind: "child", parentThreadId: own.id, childTaskId: "dlg_x" };
    const child = attempt("upload B", { lineage });
    const rows = baseRows([entry(child, "asks", 1)], [own, child], {
      isChat: () => false,
      canLand: () => false,
    });
    expect(drawn(arrange(groupAttempts(rows), NONE))).toEqual({
      needs: ["upload B asks"],
      idle: ["upload A idle"],
    });
  });

  it("whose row opens the Receipt, and whose attempts each say where they stand", () => {
    const [task] = page([
      ["upload A", "asks", 1],
      ["upload B", "ready", 2],
    ]).needs;
    const [, b] = task?.attempts ?? [];
    if (!task || !b) throw new Error("the attempts aren't together");
    const known = { project: "Web", agent: "Opus 5.5", request: undefined };
    expect(rowWords(task, known)).toMatchObject({ bold: "upload", where: "Web · 2 attempts" });
    // Under "Needs you" nothing else would say that this one is ready.
    expect(attemptWords(b, { ...known, task: "upload" })).toMatchObject({
      ...{
        glyph: "review",
        bold: "Opus 5.5",
        what: "Ready to review · 4 files changed",
        where: "",
      },
    });
    expect(surfaceOf(task)).toMatchObject({ kind: "receipt" });
    const o = { canLand: true, canArchive: true, canOrder: true, inWorktree: () => true };
    expect(actionOff(task, "open", o)).toBeNull();
    expect(actionOff(task, "receipt", o)).toBeNull();
    expect(actionOff(task, "archive", o)).toBe("Choose one of its attempts first");
  });
});

describe("the selection", () => {
  it("starts on the attempt that asks, not on its task", () => {
    const s = page([
      ["upload A", "ready", 1],
      ["upload B", "asks", 2],
    ]);
    expect(stops(s).map((x) => x.id)).toEqual([
      "task:tsk_upload",
      "ready:thr_uploadA",
      "asks:thr_uploadB",
    ]);
    expect(startAt(stops(s))).toBe("asks:thr_uploadB");
    // With nothing asked, on the task: Enter opens its attempts side by side.
    expect(
      startAt(
        stops(
          page([
            ["upload A", "ready", 1],
            ["upload B", "ready", 2],
          ]),
        ),
      ),
    ).toBe("task:tsk_upload");
  });

  it.each<[string, Parameters<typeof page>[0], Parameters<typeof page>[0], string]>([
    [
      "goes on to the next request, not along with the task to another section",
      [
        ["upload A", "asks", 1],
        ["upload B", "ready", 2],
        ["login A", "asks", 3],
      ],
      [
        ["upload A", "works", 4],
        ["upload B", "ready", 2],
        ["login A", "asks", 3],
      ],
      "asks:thr_loginA",
    ],
    [
      "goes to the other attempt when that asks too",
      [
        ["upload A", "asks", 1],
        ["upload B", "asks", 2],
        ["login A", "asks", 3],
      ],
      [
        ["upload A", "works", 4],
        ["upload B", "asks", 2],
        ["login A", "asks", 3],
      ],
      "asks:thr_uploadB",
    ],
    [
      "follows the task when nothing else waits, before it goes to what runs",
      [
        ["upload A", "asks", 1],
        ["upload B", "ready", 2],
        ["cache A", "works", 1],
      ],
      [
        ["upload A", "works", 4],
        ["upload B", "ready", 2],
        ["cache A", "works", 1],
      ],
      "ready:thr_uploadB",
    ],
  ])("%s", (_, before, after, expected) => {
    expect(nextStop(stops(page(before)), "asks:thr_uploadA", stops(page(after)))).toBe(expected);
  });
});

describe("pins and moves take the whole task", () => {
  const says: Parameters<typeof page>[0] = [
    ["login A", "ready", 1],
    ["upload A", "ready", 2],
    ["upload B", "ready", 3],
  ];

  it("whichever attempt they're asked on, and one that's started later too", () => {
    const s = page(says);
    const task = findRow(s, "ready:thr_uploadB")?.row;
    if (!task) throw new Error("the attempt isn't on the page");
    const pinned = togglePin(NONE, ...threadsOf(task));
    expect(pinned).toEqual(prefs({ pinned: ["uploadA", "uploadB"] }));
    const more = page([...says, ["upload C", "works", 9]], pinned ?? NONE);
    expect(drawn(more)).toEqual({
      pinned: ["upload[A ready, B ready, C works]"],
      review: ["login A ready"],
    });
    const all = findRow(more, "works:thr_uploadC")?.row;
    expect(all && togglePin(pinned ?? NONE, ...threadsOf(all))).toEqual(NONE);
  });

  it("and one that was pinned or moved while it was alone keeps its task there", () => {
    const [login, ...upload] = says;
    if (!login) return;
    const now = [login, ...upload, ["upload C", "asks", 9]] as typeof says;
    const block = "upload[A ready, B ready, C asks]";
    expect(drawn(page(now, prefs({ pinned: ["uploadA"] }))).pinned).toEqual([block]);
    const asks: typeof says = [["login A", "asks", 1], ...now.slice(1)];
    expect(drawn(page(asks)).needs).toEqual(["login A asks", block]);
    expect(drawn(page(asks, prefs({ order: ["uploadA"] }))).needs).toEqual([block, "login A asks"]);
  });

  it("and what's saved shows the same when the page opens again", () => {
    const id = "ready:thr_uploadB";
    const moved = moveRow(page(says), id, -1);
    if (!moved) throw new Error("it didn't move");
    const expected = { review: ["upload[A ready, B ready]", "login A ready"] };
    expect(drawn(moved)).toEqual(expected);
    const known = new Set(["thr_loginA", "thr_uploadA", "thr_uploadB"]);
    const saved = afterMove(moved, id, NONE, known);
    expect(saved.order).toEqual(["thr_uploadA", "thr_uploadB"]);
    expect(drawn(page(says, saved))).toEqual(expected);
  });
});

it("a second attempt takes its task's place, and the last one left has it back", () => {
  const one = page([
    ["login A", "ready", 2],
    ["upload A", "ready", 3],
  ]);
  // The user looks at them in this order; opened again, `upload` would come first.
  const two = page([
    ["login A", "ready", 2],
    ["upload A", "ready", 1],
    ["upload B", "works", 9],
  ]);
  expect(two.review.map((r) => r.title.split(" ")[0])).toEqual(["upload", "login"]);
  const held = hold(one, two);
  expect(drawn(held)).toEqual({ review: ["login A ready", "upload[A ready, B works]"] });
  const again = page([
    ["login A", "ready", 2],
    ["upload A", "ready", 1],
  ]);
  expect(drawn(hold(held, again))).toEqual({ review: ["login A ready", "upload A ready"] });
});

import { makeChildTask, makeItem } from "@mythra/client/test-support";
import { expect, it } from "vitest";
import { changes } from "../frame/agentsGlide.ts";
import { buildRows } from "../timeline/rows.ts";
import {
  agentNow,
  atWork,
  type Child,
  isNative,
  type Listed,
  moreLabel,
  threadAgents,
} from "./model.ts";

const HERE = "thr_HERE";
const child = (id: string, minute: number, status = "running", parentThreadId = HERE) =>
  makeChildTask({
    ...{ id: `dlg_${id}`, parentThreadId, parentTurnId: "trn_1", childThreadId: `thr_${id}` },
    ...{ status, createdAt: `2026-12-22T10:0${minute}:00.000Z` },
  }) as Child;
const native = makeItem({
  ...{ id: "itm_N", threadId: HERE, turnId: "trn_1", seq: 3, at: "2026-12-22T10:02:30.000Z" },
  ...{ type: "tool", tool: "subagent", status: "running", title: "Count the files" },
});
const ids = (list: readonly Listed[]) => list.map((a) => a.id);

// The panel listed every thread's agents, and none that the provider ran itself.
it("lists the open thread's own sub-agents only, the newest first, whoever runs them", () => {
  const all = [
    child("A", 1),
    child("DONE", 2, "completed"),
    child("ELSEWHERE", 4, "running", "thr_OTHER"),
    child("B", 3, "queued"),
  ];
  const natives = isNative(native) ? [native] : [];
  const { active, finished } = threadAgents(HERE, all, natives, true);
  expect(ids(active)).toEqual(["dlg_B", "itm_N", "dlg_A"]);
  expect(ids(finished)).toEqual(["dlg_DONE"]);
  expect(threadAgents(undefined, all, [], false)).toEqual({ active: [], finished: [] });
});

it("shows a sub-agent the provider ran itself in the conversation (CLAUDE-082, CODEX-073)", () => {
  const rows = buildRows({ items: [native], turns: new Map(), children: [] });
  expect(rows.map((r) => r.kind)).toEqual(["native"]);
});

it("moves the rows below a new one from where they are on screen, and no others", () => {
  const at = (rows: Record<string, number>) =>
    new Map(Object.entries(rows).map(([key, top]) => [key, { top }]));
  const second = changes(at({ a: 0, end: 45 }), at({ b: 0, a: 45, end: 90 }));
  expect(second).toEqual({
    arrived: ["b"],
    left: [],
    moved: new Map([
      ["a", -45],
      ["end", -45],
    ]),
  });
  // A third arrives while `a` still has 10 px to go.
  const third = changes(at({ b: 0, a: 45 }), at({ c: 0, b: 45, a: 90 }), (k) =>
    k === "a" ? -10 : 0,
  );
  expect(third.moved).toEqual(
    new Map([
      ["b", -45],
      ["a", -55],
    ]),
  );
  // One leaves from the middle: what's below closes up, and what's above stays.
  const gone = changes(at({ c: 0, b: 45, a: 90 }), at({ c: 0, a: 45 }));
  expect(gone).toEqual({ arrived: [], left: ["b"], moved: new Map([["a", 45]]) });
});

// The conversation's card: a wrong count, or a finished agent in the place of one at work, misleads.
it("shows the agents at work that fit, and counts the rest for what they are", () => {
  const show = (all: Child[], cols: number, rows: number) => {
    const { shown, hidden } = atWork(threadAgents(HERE, all, [], true), cols, rows);
    return [ids(shown).join(" "), ids(hidden).join(" "), moreLabel(hidden)] as const;
  };
  const four = [child("A", 1), child("B", 2), child("C", 3), child("D", 4)];
  expect(show(four, 2, 2)[0]).toBe("dlg_A dlg_B dlg_C dlg_D");
  const five = [...four, child("E", 5)];
  expect(show(five, 2, 2)).toEqual([
    "dlg_A dlg_B dlg_C",
    "dlg_D dlg_E",
    { more: "+2 more running", what: "Show all" },
  ]);
  const waiting = [...four, child("E", 5, "queued")];
  expect(show(waiting, 2, 2)[2]).toEqual({ more: "+2 more", what: "1 working · 1 queued" });
  // One that finished keeps its place while nobody at work needs it, and adds no row of its own.
  const done = [child("X", 0, "completed"), ...four.slice(0, 3)];
  expect(show(done, 2, 2)[0]).toBe("dlg_X dlg_A dlg_B dlg_C");
  expect(show([...done, child("D", 4)], 2, 2)[0]).toBe("dlg_A dlg_B dlg_C dlg_D");
  expect(show(done.slice(0, 3), 2, 2)[0]).toBe("dlg_A dlg_B");
});

it("says which limit a queued agent waits on, and nothing of it once it works", () => {
  const says = (more: object) => agentNow({ ...child("Q", 1, "queued"), ...more }, "Opus 5.5");
  expect(says({ waitsForSlot: "thread" })).toBe("Waits for a slot in this thread");
  expect(says({ waitsForSlot: "machine" })).toBe("Waits for a slot on this computer");
  expect(says({})).toBe("Queued"); // for its checkout, say, or after a restart
  expect(says({ waitsForSlot: "thread", status: "starting" })).toBe("Starting");
});

import { makeChildTask, makeItem } from "@mythra/client/test-support";
import { expect, it } from "vitest";
import { changes } from "../frame/agentsGlide.ts";
import { buildRows } from "../timeline/rows.ts";
import { type Child, isNative, type Listed, threadAgents } from "./model.ts";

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

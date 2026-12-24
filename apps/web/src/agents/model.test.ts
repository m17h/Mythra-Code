import { makeChildTask, makeItem } from "@mythra/client/test-support";
import { expect, it } from "vitest";
import { changes } from "../frame/agentsGlide.ts";
import { buildRows } from "../timeline/rows.ts";
import {
  agentNow,
  type Child,
  isNative,
  type Listed,
  lineLabel,
  lineState,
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

// It went to the end of the turn, away from where they were started and under what came back from them.
it("keeps the line of a turn's agents where the first was started", () => {
  const says = (id: string, minute: number) =>
    makeItem({
      ...{ id, threadId: HERE, turnId: "trn_1", seq: minute, type: "assistant", text: id },
      at: `2026-12-22T10:0${minute}:00.000Z`,
    });
  const items = [says("itm_BEFORE", 1), says("itm_AFTER", 4)];
  const kinds = (children: Child[], shown = items) =>
    buildRows({ items: shown, turns: new Map(), children }).map((r) => r.key);
  expect(kinds([child("A", 2), child("B", 5)])).toEqual([
    "itm_BEFORE",
    "agents:trn_1",
    "itm_AFTER",
  ]);
  expect(kinds([child("A", 2)], items.slice(0, 1))).toEqual(["itm_BEFORE", "agents:trn_1"]);
});

// Seven agents that finished one by one left seven identical lines under the one that counts them.
it("keeps one line per turn for what the agents sent back, with how often", () => {
  const user = (id: string, turnId: string, origin: string) =>
    makeItem({
      ...{ id, threadId: HERE, turnId, seq: 1, type: "user" },
      ...{ text: id, attachments: [], origin },
    });
  const says = (id: string) =>
    makeItem({ id, threadId: HERE, turnId: "trn_1", seq: 1, type: "assistant", text: id });
  const items = [
    ...[user("itm_ME", "trn_1", "user"), user("itm_1", "trn_1", "childWake")],
    ...[user("itm_2", "trn_1", "childWake"), says("itm_SAYS"), user("itm_3", "trn_1", "childWake")],
    user("itm_NEXT", "trn_2", "childWake"), // starts a turn of its own: why the agent goes on
  ];
  const rows = buildRows({ items, turns: new Map(), children: [] });
  expect(rows.map((r) => [r.key, r.kind === "updates" ? r.items.length : r.kind])).toEqual([
    ["itm_ME", "user"],
    ["itm_1", 3],
    ["itm_SAYS", "text"],
    ["itm_NEXT", 1],
  ]);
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

// The line in the conversation: a tick, or no word of those waiting, while some still have to run misleads.
it("counts a turn's agents for what they are, and is finished only when all are", () => {
  const line = (...statuses: string[]) => {
    const all = statuses.map((s, i) =>
      s === "slot"
        ? { ...child(`${i}`, i, "queued"), waitsForSlot: "thread" as const }
        : child(`${i}`, i, s),
    );
    return [lineLabel(all), lineState(all)];
  };
  expect(line("running", "starting", "running", "slot")).toEqual([
    "3 agents working · 1 waiting",
    "working",
  ]);
  expect(line("slot", "blocked", "completed")).toEqual([
    "2 agents waiting · 1 finished",
    "waiting",
  ]);
  expect(line("queued")).toEqual(["1 agent queued", "queued"]);
  expect(line("completed", "completed", "completed", "completed")).toEqual([
    "4 agents finished",
    "done",
  ]);
  expect(line("completed", "failed", "cancelled")).toEqual([
    "1 agent finished · 1 failed · 1 stopped",
    "failed",
  ]);
});

it("says which limit a queued agent waits on, and nothing of it once it works", () => {
  const says = (more: object) => agentNow({ ...child("Q", 1, "queued"), ...more }, "Opus 5.5");
  expect(says({ waitsForSlot: "thread" })).toBe("Waits for a slot in this thread");
  expect(says({ waitsForSlot: "machine" })).toBe("Waits for a slot on this computer");
  expect(says({})).toBe("Queued"); // for its checkout, say, or after a restart
  expect(says({ waitsForSlot: "thread", status: "starting" })).toBe("Starting");
});

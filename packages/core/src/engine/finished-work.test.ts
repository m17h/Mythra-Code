// One finished run sent up to three notifications: its turn's end, its Receipt and every check that
// ended each changed the Desk, and the shell took each change for news. These are the engine's rules
// for which of them ends the work, and which run it belongs to.
import type { CheckRun, FinishedWork, Turn } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { finishedWork, type WorkEnded } from "./finished-work.ts";
import { EMPTY_REVIEW } from "./review.ts";
import type { ThreadView } from "./view.ts";

type Status = CheckRun["status"];
/** `turnId: undefined` is a check started by hand. */
const check = (status: Status, more: object = {}) =>
  ({ id: `chr_${status}`, turnId: "trn_2", target: "attempt", status, ...more }) as CheckRun;
const turn = (more: object = {}) =>
  ({ id: "trn_2", status: "completed", stopRequested: false, ...more }) as Turn;

/** The thread as its last run (`trn_2`) left it: its Receipt and its checks, live ones still going. */
function view(o: { checks?: Status[]; receiptOf?: string; thread?: object; more?: object } = {}) {
  const checks = (o.checks ?? []).map((status, i) => ({ id: `c${i}`, checkId: `k${i}`, status }));
  const receipt = {
    id: "rcp_2",
    turnId: o.receiptOf ?? "trn_2",
    createdAt: "",
    files: 2,
    insertions: 10,
    deletions: 1,
    risks: 1,
  };
  const live = checks.filter((c) => c.status === "running").map((c) => c.id);
  return {
    thread: { id: "thr_1", title: "T", state: "open", lineage: { kind: "root" }, ...o.thread },
    project: { state: "ready" },
    activeTurn: null,
    latestTurn: { id: "trn_2", status: "completed", seq: 2 },
    review: o.receiptOf === "" ? EMPTY_REVIEW : { receipt, checks, live, copies: [] },
    ...o.more,
  } as unknown as ThreadView;
}

const tell = (v: ThreadView, ended: WorkEnded, subAgents = false) => {
  const w: FinishedWork | null = finishedWork(v, ended, { subAgents, at: "" });
  return w && `${w.id} ${w.outcome}: ${w.detail}`;
};

const CHANGES = "2 files changed, +10 -1 · 1 risk flag";
const LOST = turn({ status: "interrupted", endReason: "engineLost" });
const CRASHED = turn({ status: "failed", error: { kind: "crash", message: "It exited." } });

describe("a run is told once, when its work is over", () => {
  it.each<[string, ThreadView, WorkEnded, string | null]>([
    ["with its changes", view(), { turn: turn() }, `trn_2 completed: ${CHANGES}`],
    ["a chat has none", view({ receiptOf: "" }), { turn: turn() }, "trn_2 completed: "],
    ["not while checks run", view({ checks: ["passed", "running"] }), { turn: turn() }, null],
    ["nor when one passed", view({ checks: ["running"] }), { checks: [check("passed")] }, null],
    [
      "at the first failed check",
      view({ checks: ["failed", "running"] }),
      { checks: [check("failed")] },
      "trn_2 checksFailed: 1 of 2 checks failed",
    ],
    [
      "by the same id once the rest ended",
      view({ checks: ["failed", "passed"] }),
      { checks: [check("passed")] },
      "trn_2 checksFailed: 1 of 2 checks failed",
    ],
    [
      "when its last check passed",
      view({ checks: ["passed", "passed"] }),
      { checks: [check("passed")] },
      `trn_2 completed: ${CHANGES}`,
    ],
    [
      "not by an older run's check, before its own Receipt",
      view({ receiptOf: "trn_1" }),
      { checks: [check("passed", { turnId: "trn_1" })] },
      null,
    ],
    [
      "at once if it failed",
      view({ checks: ["running"] }),
      { turn: CRASHED },
      "trn_2 failed: It exited.",
    ],
    [
      "at once if a restart cut it off",
      view(),
      { turn: LOST },
      "trn_2 interrupted: The engine stopped while it worked.",
    ],
    ["not if the user stopped it", view(), { turn: { ...LOST, stopRequested: true } }, null],
    [
      "nor its checks after that",
      view({ checks: ["failed"], more: { latestTurn: { id: "trn_2", status: "interrupted" } } }),
      { checks: [check("failed")] },
      null,
    ],
    ["not when the next one began", view({ more: { activeTurn: turn() } }), { turn: turn() }, null],
    ["nor when that one ended too", view(), { turn: turn({ id: "trn_1" }) }, null],
    ["not on an archived thread", view({ thread: { state: "archived" } }), { turn: turn() }, null],
    [
      "nor on a sub-agent's",
      view({ thread: { lineage: { kind: "child" } } }),
      { turn: turn() },
      null,
    ],
  ])("%s", (_, v, ended, told) => {
    expect(tell(v, ended)).toBe(told);
  });

  it("waits for its sub-agents, whose results start one more run, but not to say it broke", () => {
    expect(tell(view(), { turn: turn() }, true)).toBeNull();
    expect(tell(view(), { turn: CRASHED }, true)).toBe("trn_2 failed: It exited.");
  });
});

describe("checks started by hand are told as themselves", () => {
  const byHand = (status: Status) => ({ checks: [check(status, { turnId: undefined })] });

  it.each<[string, Status[], Status, string | null]>([
    ["all passed", ["passed", "passed"], "passed", "chr_passed checksPassed: 2 of 2 checks passed"],
    ["one failed", ["failed", "passed"], "passed", "chr_passed checksFailed: 1 of 2 checks failed"],
    ["only when the last one ended", ["failed", "running"], "failed", null],
    ["not when stopped", ["passed"], "cancelled", null],
  ])("%s", (_, checks, status, told) => {
    expect(tell(view({ checks }), byHand(status))).toBe(told);
  });
});

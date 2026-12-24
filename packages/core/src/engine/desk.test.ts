// Seen in the Alpha 1 QA pass: finished sub-agents ("Audit open issues for 2.1") were listed on
// the Inbox as ready to review. A sub-agent's result goes to its parent agent (feedback rule 17).
import type {
  CheckRun,
  FinishedWork,
  HostId,
  Project,
  Receipt,
  ReceiptId,
  Request,
  Thread,
  Turn,
  TurnId,
} from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { type Attention, NO_ATTENTION, threadSeen, workBegan, workEnded } from "./attention.ts";
import { type DeskInput, deskEntriesFor } from "./desk.ts";
import { NO_FOLLOW_UPS } from "./desk-follow-ups.ts";
import { EMPTY_REVIEW, withCheckRun, withReceipt } from "./review.ts";

const HOST = "host_1" as HostId;
const receipt = {
  id: "rcp_1" as ReceiptId,
  turnId: "trn_1" as TurnId,
  createdAt: "2026-12-20T00:00:00.000Z",
  files: 2,
  insertions: 10,
  deletions: 1,
  risks: 0,
};

function input(lineage: Thread["lineage"], activeTurn: Turn | null = null): DeskInput {
  const thread = {
    id: "thr_1",
    projectId: "prj_1",
    taskId: "tsk_1",
    title: "Audit open issues for 2.1",
    state: "open",
    review: "unreviewed",
    latestReceiptId: receipt.id,
    lineage,
  } as unknown as Thread;
  return {
    thread,
    project: { state: "active" } as unknown as Project,
    checkout: null,
    activeTurn,
    requests: [],
    queue: [],
    review: { receipt, checks: [], live: [], copies: [] },
  };
}

describe("the Inbox never lists a sub-agent's work", () => {
  it("lists a top-level thread's finished attempt as ready to review", () => {
    const kinds = deskEntriesFor(input({ kind: "root" }), HOST).map((e) => e.kind);
    expect(kinds).toEqual(["readyToReview"]);
  });

  it("leaves out a sub-agent's finished or running work; its parent reports it", () => {
    const child = {
      kind: "child",
      parentThreadId: "thr_0",
      childTaskId: "ctk_1",
    } as unknown as Thread["lineage"];
    expect(deskEntriesFor(input(child), HOST)).toEqual([]);
    const running = { id: "trn_1", status: "running", createdAt: receipt.createdAt } as Turn;
    expect(deskEntriesFor(input(child, running), HOST)).toEqual([]);
  });
});

// Morgan (I5): a thread shows up when it needs something or finished, and is gone once it works again
// or they've seen it.
describe("when a thread is in the Inbox", () => {
  const work = (outcome: FinishedWork["outcome"], id = "trn_1") =>
    ({ id, outcome, detail: "", at: "2026-12-20T00:00:00.000Z" }) as FinishedWork;
  const done = workEnded(NO_ATTENTION, work("completed"));
  const running = { id: "trn_2", status: "running", createdAt: "" } as Turn;
  const asks = {
    id: "req_1",
    state: "open",
    kind: "question",
    prompt: { kind: "question", questions: [{ text: "Which one?" }] },
    createdAt: "2026-12-20T01:00:00.000Z",
  } as unknown as Request;
  const agents = { ...NO_FOLLOW_UPS, agentsSince: "2026-12-20T00:00:00.000Z" };
  const list = (attention: Attention, more: Partial<DeskInput> = {}) => {
    const v = { ...input({ kind: "root" }), review: EMPTY_REVIEW, attention, ...more };
    return deskEntriesFor(v, HOST);
  };
  const shown = (attention: Attention, more?: Partial<DeskInput>) =>
    list(attention, more).map(
      (e) => `${e.bucket} ${e.outcome ?? e.detail}${e.seen ? " seen" : ""}`,
    );

  it.each<[string, Attention, Partial<DeskInput>, string[]]>([
    ["nothing happened", NO_ATTENTION, {}, []],
    ["it finished", done, {}, ["3 completed"]],
    ["it failed", workEnded(NO_ATTENTION, work("failed")), {}, ["2 failed"]],
    ["it was seen", threadSeen(done, []), {}, []],
    [
      "another check of the seen run ends",
      workEnded(threadSeen(done, []), work("completed")),
      {},
      [],
    ],
    [
      "its next run ends",
      workEnded(threadSeen(done, []), work("completed", "trn_2")),
      {},
      ["3 completed"],
    ],
    ["it works again", done, { activeTurn: running }, ["4 running"]],
    ["the next run was stopped", workBegan(done), {}, []],
    ["its sub-agents work on", done, { followUps: agents }, ["4 waitingChildren"]],
    ["it asks", NO_ATTENTION, { activeTurn: running, requests: [asks] }, ["1 Which one?"]],
  ])("%s", (_, attention, more, entries) => {
    expect(shown(attention, more)).toEqual(entries);
  });

  it("keeps a seen question until it's answered, and tells a new one apart", () => {
    const seen = threadSeen(NO_ATTENTION, list(NO_ATTENTION, { requests: [asks] }));
    const next = { ...asks, id: "req_2" } as Request;
    expect(shown(seen, { requests: [asks, next] })).toEqual(["1 Which one? seen", "1 Which one?"]);
  });

  it("never lists a sub-agent's end", () => {
    const child = input({ kind: "child" } as unknown as Thread["lineage"]).thread;
    expect(shown(done, { thread: child })).toEqual([]);
  });
});

// With Re-run on the Receipt (M4.2), "Failed checks" kept a thread whose check had passed since.
describe("a check run again counts by its newest result", () => {
  const run = (check: string, status: CheckRun["status"], more: Partial<CheckRun> = {}) =>
    ({ id: `${check}${status}`, checkId: check, target: "attempt", status, ...more }) as CheckRun;
  const inbox = (first: CheckRun, then: CheckRun) => {
    const made = { ...receipt, checkRunIds: [first.id], stats: receipt, risks: [] };
    const before = withReceipt(made as unknown as Receipt, [first], EMPTY_REVIEW);
    const review = withCheckRun(then, before);
    return deskEntriesFor({ ...input({ kind: "root" }), review }, HOST).map((e) => e.detail);
  };
  const READY = "2 files changed, +10 -1";

  it.each([
    ["a pass clears the failure", run("a", "failed"), run("a", "passed"), READY],
    ["stopped, it says nothing", run("a", "failed"), run("a", "cancelled"), "The check failed"],
    [
      "nor does a run of the base",
      run("a", "passed"),
      run("a", "failed", { target: "base" }),
      READY,
    ],
    ["one pinned later counts", run("a", "passed"), run("b", "failed"), "1 of 2 checks failed"],
    ["nor an older one that ends late", run("a", "queued"), run("a", "failed"), "checking"],
  ])("%s", (_, first, then, detail) => {
    expect(inbox(first, then)).toEqual([detail]);
  });
});

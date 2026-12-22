// Seen in the Alpha 1 QA pass: finished sub-agents ("Audit open issues for 2.1") were listed on
// the Inbox as ready to review. A sub-agent's result goes to its parent agent (feedback rule 17).
import type { HostId, Project, ReceiptId, Thread, Turn } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { type DeskInput, deskEntriesFor } from "./desk.ts";

const HOST = "host_1" as HostId;
const receipt = {
  id: "rcp_1" as ReceiptId,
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

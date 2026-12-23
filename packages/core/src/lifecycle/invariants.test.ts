// Invariant tests: enumerate every reachable state of the lease and child-task
// machines and check the invariants lifecycle.md / subagents.md list.
import { makeId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import {
  type ChildTaskEvent,
  isChildTerminal,
  launchChildTask,
  reduceChildTask,
} from "./child-task.ts";
import { FREE_LEASE, type LeaseEvent, type LeaseHolder, reduceLease } from "./lease.ts";
import { explore, must, types } from "./test-support.ts";

// ── Leases ─────────────────────────────────────────────────────────────────────────────────────

const thA = makeId("ThreadId", "a");
const thB = makeId("ThreadId", "b");
const HOLDERS: LeaseHolder[] = [
  { kind: "turn", turnId: makeId("TurnId", "a1"), groupThreadId: thA },
  { kind: "turn", turnId: makeId("TurnId", "c1"), groupThreadId: thA },
  { kind: "turn", turnId: makeId("TurnId", "b1"), groupThreadId: thB },
  { kind: "checkRun", checkRunId: makeId("CheckRunId", "k1"), threadId: thA },
  { kind: "gitOp", op: "keep", opId: "op1" },
  { kind: "gitOp", op: "handoff", opId: "op2" },
];
const proc = { pid: 7, startTime: "s", exePath: "C:/p.exe" };
const LEASE_EVENTS: LeaseEvent[] = [
  ...HOLDERS.map((holder) => ({ type: "acquire", holder }) as const),
  ...["trn_a1", "trn_c1", "trn_b1", "chr_k1", "op1", "op2"].map(
    (holderId) => ({ type: "release", holderId }) as const,
  ),
  { type: "recoveredAliveWriter", process: proc, threadIds: [thA] },
  { type: "recoveredWriterGone" },
  { type: "quarantineCheck", processAlive: true },
  { type: "quarantineCheck", processAlive: false },
  { type: "terminate", processAlive: true },
  {
    type: "handoff",
    sourceGroupIdle: true,
    targetThreadId: thB,
    targetTurnId: makeId("TurnId", "b1"),
  },
];
const leases = explore([FREE_LEASE], () => LEASE_EVENTS, reduceLease);

describe("lease invariants over every reachable state", () => {
  it("I-L1/I-L2: one writer, and a turn group holds only its own thread's turns", () => {
    const groupOf: Record<string, string> = { trn_a1: thA, trn_c1: thA, trn_b1: thB };
    for (const s of leases.states) {
      if (s.state !== "held") {
        expect(s.writer).toBeUndefined();
        continue;
      }
      expect(s.members.length).toBeGreaterThan(0);
      if (s.writer?.kind === "turnGroup") {
        for (const m of s.members) expect(groupOf[m]).toBe(s.writer.threadId);
      } else {
        expect(s.members).toHaveLength(1);
      }
    }
  });

  it("I-L4: a quarantined checkout is freed only once ownership is established", () => {
    for (const e of leases.edges) {
      if (e.from.state !== "quarantined" || !e.step.ok || e.step.state.state === "quarantined")
        continue;
      expect(e.event).toSatisfy(
        (ev: LeaseEvent) =>
          ev.type === "terminate" || (ev.type === "quarantineCheck" && !ev.processAlive),
      );
    }
  });

  it("L6: an acquire never displaces the holder; a check gives way by releasing first (L5)", () => {
    for (const e of leases.edges) {
      if (e.event.type !== "acquire" || e.from.state !== "held" || !e.step.ok) continue;
      expect(e.step.state.writer).toEqual(e.from.writer);
    }
  });
});

// ── Child tasks ────────────────────────────────────────────────────────────────────────────────

const CHILD_EVENTS: ChildTaskEvent[] = [
  { type: "launchDecision", approved: true },
  { type: "launchDecision", approved: false },
  { type: "turnStarting" },
  { type: "turnStarted" },
  { type: "launchFailed" },
  { type: "requestOpened", kind: "question" },
  { type: "requestSettled" },
  { type: "turnEnded", outcome: "completed", descendantsActive: false },
  { type: "turnEnded", outcome: "interrupted", descendantsActive: true },
  { type: "turnEnded", outcome: "abandoned", descendantsActive: false },
  { type: "subtreeSettled" },
  { type: "cancel", cause: "toolCancel", ceilingOk: true },
  { type: "cancel", cause: "cascade", ceilingOk: true },
  { type: "cancel", cause: "userStop", ceilingOk: true },
  { type: "acknowledge" },
  { type: "wakeClaimed" },
  { type: "wakeAccepted" },
  { type: "dispose" },
  { type: "engineRecovered", turnEnded: true },
  { type: "engineRecovered", turnEnded: false },
];
const launchBase = {
  parentTurnStatus: "running",
  depthOk: true,
  fanoutOk: true,
  runLaunchesOk: true,
  billingAmbiguous: false,
  budgetReached: false,
  paidLaunchPolicy: "confirm",
} as const;
const children = explore(
  [
    must(launchChildTask({ ...launchBase, billing: "subscription" })).state,
    must(launchChildTask({ ...launchBase, billing: "apiKey" })).state,
  ],
  // Two open requests are enough to cover C4/C5; more only grows the counter.
  (s) => CHILD_EVENTS.filter((e) => e.type !== "requestOpened" || s.openRequests < 2),
  reduceChildTask,
);

describe("child-task invariants over every reachable state", () => {
  it("reaches every task status", () => {
    expect(new Set(children.states.map((s) => s.status)).size).toBe(11);
  });

  it("I-C7: a terminal task never reopens", () => {
    for (const e of children.edges) {
      if (isChildTerminal(e.from.status) && e.step.ok)
        expect(e.step.state.status).toBe(e.from.status);
    }
  });

  it("a cancelled or cascaded result never wakes the parent (§5.3)", () => {
    for (const e of children.edges) {
      if (e.from.delivery !== "disposed" || !e.step.ok) continue;
      expect(e.step.state.delivery).toBe("disposed");
      expect(types(e.step.effects)).not.toContain("planWake");
    }
  });

  it("I-C5: after a restart no wake is planned to run by itself", () => {
    for (const e of children.edges) {
      if (e.event.type !== "engineRecovered" || !e.step.ok) continue;
      for (const f of e.step.effects) if (f.type === "planWake") expect(f.held).toBe(true);
    }
  });

  it("every terminal task has a result recorded and no open request", () => {
    for (const e of children.edges) {
      if (!e.step.ok || isChildTerminal(e.from.status) || !isChildTerminal(e.step.state.status))
        continue;
      expect(types(e.step.effects)).toContain("recordResult");
      expect(e.step.state.openRequests).toBe(0);
    }
  });
});

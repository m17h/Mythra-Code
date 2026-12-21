import { makeId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import {
  FREE_LEASE,
  type LeaseEvent,
  type LeaseHolder,
  type LeaseState,
  reduceLease,
} from "./lease.ts";
import { must, types } from "./test-support.ts";

const thA = makeId("ThreadId", "a");
const thB = makeId("ThreadId", "b");
const turnA1: LeaseHolder = { kind: "turn", turnId: makeId("TurnId", "a1"), groupThreadId: thA };
// A shared child's turn joins its parent's group (L2, I-C4).
const childTurn: LeaseHolder = { kind: "turn", turnId: makeId("TurnId", "c1"), groupThreadId: thA };
const turnB1: LeaseHolder = { kind: "turn", turnId: makeId("TurnId", "b1"), groupThreadId: thB };
const checkA: LeaseHolder = {
  kind: "checkRun",
  checkRunId: makeId("CheckRunId", "k1"),
  threadId: thA,
};
const keep: LeaseHolder = { kind: "gitOp", op: "keep", opId: "op1" };
const handoffOp: LeaseHolder = { kind: "gitOp", op: "handoff", opId: "op2" };
const proc = { pid: 4242, startTime: "2026-12-19T09:00:00Z", exePath: "C:/x/codex.exe" };

const after = (...events: LeaseEvent[]): LeaseState =>
  events.reduce<LeaseState>((s, e) => must(reduceLease(s, e)).state, FREE_LEASE);
const heldA = after({ type: "acquire", holder: turnA1 });
const quarantined = after({ type: "recoveredAliveWriter", process: proc, threadIds: [thA] });
// The parent's own turn ended first; its shared child's turn alone holds the group (I-L6, M3.31).
const childOnly = after(
  { type: "acquire", holder: turnA1 },
  { type: "acquire", holder: childTurn },
  { type: "release", holderId: "trn_a1" },
);
const turnA2: LeaseHolder = { kind: "turn", turnId: makeId("TurnId", "a2"), groupThreadId: thA };

interface Row {
  row: string;
  from: LeaseState;
  event: LeaseEvent;
  to: Partial<LeaseState>;
  effects: string[];
}
const rows: Row[] = [
  {
    row: "L1 turn",
    from: FREE_LEASE,
    event: { type: "acquire", holder: turnA1 },
    to: { state: "held", writer: { kind: "turnGroup", threadId: thA }, members: ["trn_a1"] },
    effects: [],
  },
  {
    row: "L1 check",
    from: FREE_LEASE,
    event: { type: "acquire", holder: checkA },
    to: {
      state: "held",
      writer: { kind: "checkRun", checkRunId: makeId("CheckRunId", "k1") },
      checkThreadId: thA,
    },
    effects: [],
  },
  {
    row: "L1 git op",
    from: FREE_LEASE,
    event: { type: "acquire", holder: keep },
    to: { state: "held", writer: { kind: "gitOp", op: "keep" } },
    effects: [],
  },
  {
    row: "L2",
    from: heldA,
    event: { type: "acquire", holder: childTurn },
    to: { members: ["trn_a1", "trn_c1"] },
    effects: [],
  },
  {
    row: "L3: the parent's turn ends, its shared child's goes on",
    from: after({ type: "acquire", holder: turnA1 }, { type: "acquire", holder: childTurn }),
    event: { type: "release", holderId: "trn_a1" },
    to: { state: "held", writer: { kind: "turnGroup", threadId: thA }, members: ["trn_c1"] },
    effects: [],
  },
  {
    row: "L2: the parent's next turn joins its child in the group",
    from: childOnly,
    event: { type: "acquire", holder: turnA2 },
    to: { state: "held", members: ["trn_c1", "trn_a2"] },
    effects: [],
  },
  {
    row: "L4",
    from: heldA,
    event: { type: "release", holderId: "trn_a1" },
    to: { state: "free", members: [] },
    effects: ["wakeWaiters"],
  },
  {
    row: "L4: the shared child was the last member",
    from: childOnly,
    event: { type: "release", holderId: "trn_c1" },
    to: { state: "free", members: [] },
    effects: ["wakeWaiters"],
  },
  {
    // The check is cancelled before the turn gets the lease; its release (L4) wakes the turn.
    row: "L5",
    from: after({ type: "acquire", holder: checkA }),
    event: { type: "acquire", holder: turnA1 },
    to: { state: "held", writer: { kind: "checkRun", checkRunId: checkA.checkRunId } },
    effects: ["cancelCheck", "requesterWaits"],
  },
  {
    row: "L5 another thread's turn",
    from: after({ type: "acquire", holder: checkA }),
    event: { type: "acquire", holder: turnB1 },
    to: { state: "held", writer: { kind: "checkRun", checkRunId: checkA.checkRunId } },
    effects: ["cancelCheck", "requesterWaits"],
  },
  {
    row: "L6 turn waits",
    from: heldA,
    event: { type: "acquire", holder: turnB1 },
    to: heldA,
    effects: ["requesterWaits"],
  },
  {
    row: "L6 check waits",
    from: heldA,
    event: { type: "acquire", holder: checkA },
    to: heldA,
    effects: ["requesterWaits"],
  },
  {
    row: "L6 another thread's turn waits for a shared child",
    from: childOnly,
    event: { type: "acquire", holder: turnB1 },
    to: childOnly,
    effects: ["requesterWaits"],
  },
  {
    row: "L7",
    from: heldA,
    event: { type: "recoveredAliveWriter", process: proc, threadIds: [thA] },
    to: { state: "quarantined", members: [], quarantine: { ...proc, threadIds: [thA] } },
    effects: ["setThreadHold", "addDeskEntry", "armTimer"],
  },
  {
    row: "L8 poll: gone",
    from: quarantined,
    event: { type: "quarantineCheck", processAlive: false },
    to: { state: "free" },
    effects: ["clearThreadHold", "removeDeskEntry"],
  },
  {
    row: "L8 poll: alive",
    from: quarantined,
    event: { type: "quarantineCheck", processAlive: true },
    to: { state: "quarantined" },
    effects: ["armTimer"],
  },
  {
    row: "L9",
    from: quarantined,
    event: { type: "terminate", processAlive: true },
    to: { state: "free" },
    effects: ["killVerifiedProcessTree", "clearThreadHold", "removeDeskEntry"],
  },
  {
    row: "L10",
    from: after({ type: "acquire", holder: handoffOp }),
    event: {
      type: "handoff",
      sourceGroupIdle: true,
      targetThreadId: thB,
      targetTurnId: makeId("TurnId", "b1"),
    },
    to: { state: "held", writer: { kind: "turnGroup", threadId: thB }, members: ["trn_b1"] },
    effects: [],
  },
  {
    row: "§10.4 writer gone",
    from: heldA,
    event: { type: "recoveredWriterGone" },
    to: { state: "free", members: [] },
    effects: [],
  },
  {
    // S11: Run sessions and terminals died with the engine.
    row: "§10.4 shared holders gone",
    from: after({ type: "sharedAcquire", kind: "runSession" }),
    event: { type: "recoveredWriterGone" },
    to: { state: "free", shared: { runSessions: 0, terminals: 0 } },
    effects: [],
  },
  {
    row: "shared never blocks",
    from: heldA,
    event: { type: "sharedAcquire", kind: "runSession" },
    to: { state: "held", shared: { runSessions: 1, terminals: 0 } },
    effects: [],
  },
  {
    row: "quarantine: turn waits",
    from: quarantined,
    event: { type: "acquire", holder: turnB1 },
    to: { state: "quarantined" },
    effects: ["requesterWaits"],
  },
];

describe("checkout leases (lifecycle.md §6)", () => {
  it.each(rows)("$row", ({ from, event, to, effects }) => {
    const step = must(reduceLease(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[string, LeaseState, LeaseEvent, string]>([
    ["L6 git op", heldA, { type: "acquire", holder: keep }, "LEASE_BUSY"],
    ["L6 git op under a shared child", childOnly, { type: "acquire", holder: keep }, "LEASE_BUSY"],
    [
      "remove under a Run session",
      after({ type: "sharedAcquire", kind: "runSession" }),
      { type: "acquire", holder: { kind: "gitOp", op: "remove", opId: "op3" } },
      "LEASE_BUSY",
    ],
    [
      "undo under a Run session",
      after({ type: "sharedAcquire", kind: "runSession" }),
      { type: "acquire", holder: { kind: "gitOp", op: "undo", opId: "op4" } },
      "LEASE_BUSY",
    ],
    [
      "git op on quarantine",
      quarantined,
      { type: "acquire", holder: keep },
      "CHECKOUT_QUARANTINED",
    ],
    [
      "release by a non-member",
      heldA,
      { type: "release", holderId: "trn_zz" },
      "illegalTransition",
    ],
    [
      "L10 with an active source",
      after({ type: "acquire", holder: handoffOp }),
      {
        type: "handoff",
        sourceGroupIdle: false,
        targetThreadId: thB,
        targetTurnId: makeId("TurnId", "b1"),
      },
      "guardFailed",
    ],
    [
      "L10 without a handoff op",
      heldA,
      {
        type: "handoff",
        sourceGroupIdle: true,
        targetThreadId: thB,
        targetTurnId: makeId("TurnId", "b1"),
      },
      "illegalTransition",
    ],
    [
      "L9 on a free lease",
      FREE_LEASE,
      { type: "terminate", processAlive: true },
      "illegalTransition",
    ],
  ])("rejects %s", (_, from, event, code) => {
    const step = reduceLease(from, event);
    expect(step.ok ? null : step.rejection.code).toBe(code);
  });

  it("kills only the verified process recorded at quarantine (I-E6)", () => {
    const step = must(reduceLease(quarantined, { type: "terminate", processAlive: true }));
    expect(step.effects[0]).toEqual({ type: "killVerifiedProcessTree", process: proc });
    const gone = must(reduceLease(quarantined, { type: "terminate", processAlive: false }));
    expect(types(gone.effects)).not.toContain("killVerifiedProcessTree");
  });
});

import { describe, expect, it } from "vitest";
import { must, types } from "./test-support.ts";
import {
  END_ACCEPTED,
  END_NOT_SENT,
  END_UNKNOWN_NO_RECEIPT,
  ended,
  evidence,
  id,
  inFlight,
  plus,
  type Row,
  running,
  started,
  starting,
  stopping,
  threadId,
  turn,
  unresolved,
} from "./turn.fixtures.ts";
import {
  createTurn,
  reduceTurn,
  type TurnCreateInput,
  type TurnEvent,
  type TurnState,
} from "./turn.ts";

/** What the user's own choice about an unconfirmed message always does. */
const LET_GO = ["killProviderJob", "bumpGeneration", "clearThreadHold"];

// Rows T9b, T23–T31, §10.4 and the additions recorded in NOTES.md.
const rows: Row[] = [
  {
    row: "T23",
    from: unresolved(),
    event: { type: "reconciled", evidence, outcome: "completed" },
    to: { status: "completed", delivery: "accepted", endReason: "reconciled" },
    effects: plus(END_ACCEPTED, "clearThreadHold"),
  },
  {
    row: "T23 by digest",
    from: unresolved({ runtime: { generation: 1, sessionId: "s1" } }),
    event: {
      type: "reconciled",
      evidence: { generation: 1, sessionId: "s1", inputDigest: "d1" },
      outcome: "interrupted",
    },
    to: { status: "interrupted", delivery: "accepted" },
    effects: plus(END_ACCEPTED, "clearThreadHold"),
  },
  {
    row: "T24",
    from: unresolved(),
    event: { type: "reconciledAbsent", evidence },
    to: { status: "cancelled", delivery: "notSent" },
    effects: END_NOT_SENT,
  },
  {
    row: "T25",
    from: unresolved(),
    event: { type: "resolve", choice: "retry" },
    to: { status: "abandoned", delivery: "unknown" },
    effects: [...END_UNKNOWN_NO_RECEIPT, ...LET_GO, "createRetryTurn"],
  },
  {
    row: "T26",
    from: unresolved(),
    event: { type: "resolve", choice: "markDelivered" },
    to: { status: "interrupted", delivery: "accepted", endReason: "resolvedByUser" },
    effects: plus(END_ACCEPTED, ...LET_GO),
  },
  {
    row: "T27",
    from: unresolved(),
    event: { type: "resolve", choice: "discard" },
    to: { status: "abandoned" },
    effects: [...END_UNKNOWN_NO_RECEIPT, ...LET_GO, "dispatchNextQueueEntry"],
  },
  // The provider was only slow: its session says so itself.
  {
    row: "T29",
    from: unresolved({ runtime: { generation: 1, sessionId: "s1" } }),
    event: started,
    to: { status: "running", delivery: "accepted", runtime: running().runtime },
    effects: ["clearThreadHold"],
  },
  {
    row: "T29 after a Stop",
    from: unresolved({ stopRequested: true, stopBy: "user" }),
    event: { type: "providerActivity", generation: 1 },
    to: { status: "stopping", delivery: "accepted" },
    effects: ["clearThreadHold", "sendInterrupt", "armTimer"],
  },
  {
    row: "T30",
    from: unresolved(),
    event: ended("completed"),
    to: { status: "completed", delivery: "accepted", endReason: "completed" },
    effects: plus(END_ACCEPTED, "clearThreadHold"),
  },
  {
    row: "T31",
    from: unresolved(),
    event: { type: "startRejected", generation: 1, errorKind: "auth", provesNotAccepted: true },
    to: { status: "failed", delivery: "notSent", errorKind: "auth" },
    effects: plus(END_NOT_SENT, "clearThreadHold"),
  },
  // Other activity made the turn active; the start reply names it afterwards.
  {
    row: "T9b",
    from: running({ runtime: { generation: 1, sessionId: "s1" } }),
    event: started,
    to: { status: "running", runtime: running().runtime },
    effects: [],
  },
  {
    row: "T9b while stopping",
    from: stopping({ runtime: { generation: 1, sessionId: "s1" } }),
    event: started,
    to: { status: "stopping", runtime: running().runtime },
    effects: ["sendInterrupt"],
  },
  // T28 / §10.4
  {
    row: "§10.4 queued",
    from: turn(),
    event: { type: "engineRecovered", providerAlive: false },
    to: { status: "queued" },
    effects: ["setThreadHold"],
  },
  {
    row: "§10.4 starting notSent",
    from: starting(),
    event: { type: "engineRecovered", providerAlive: false },
    to: { status: "queued", delivery: "notSent" },
    effects: ["setThreadHold"],
  },
  {
    row: "§10.4 starting inFlight",
    from: inFlight(),
    event: { type: "engineRecovered", providerAlive: false },
    to: { status: "unresolved", delivery: "unknown" },
    effects: ["setThreadHold", "addDeskEntry"],
  },
  {
    row: "§10.4 running gone",
    from: running(),
    event: { type: "engineRecovered", providerAlive: false },
    to: { status: "interrupted", endReason: "engineLost" },
    effects: [...END_ACCEPTED.slice(0, -1), "addDeskEntry"],
  },
  {
    row: "§10.4 stopping alive",
    from: stopping(),
    event: { type: "engineRecovered", providerAlive: true },
    to: { status: "interrupted", endReason: "engineLost" },
    effects: [...END_ACCEPTED.slice(0, -1), "addDeskEntry", "quarantineCheckout"],
  },
  {
    row: "§10.4 unresolved",
    from: unresolved(),
    event: { type: "engineRecovered", providerAlive: true },
    to: { status: "unresolved" },
    effects: [],
  },
  // Additions recorded in NOTES.md.
  {
    row: "starting notSent, process exits",
    from: starting(),
    event: { type: "processExited", generation: 1 },
    to: { status: "failed", errorKind: "crash" },
    effects: END_NOT_SENT,
  },
  {
    row: "stopping, process exits",
    from: stopping(),
    event: { type: "processExited", generation: 1 },
    to: { status: "interrupted", endReason: "processExited" },
    effects: plus(END_ACCEPTED, "bumpGeneration"),
  },
];

describe("turn machine T23–T31 and guards (lifecycle.md §2)", () => {
  it.each(rows)("$row", ({ from, event, to, effects }) => {
    const step = must(reduceTurn(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("a child turn advances its child task (§2.1 step 4)", () => {
    const step = must(reduceTurn(running({ isChild: true }), ended("completed")));
    expect(step.effects).toContainEqual({ type: "advanceChildTask", outcome: "completed" });
  });

  it("interrupts by providerTurnId (I-T6)", () => {
    const step = must(reduceTurn(running(), { type: "stop", by: "user" }));
    expect(step.effects[0]).toEqual({ type: "sendInterrupt", providerTurnId: "p1" });
  });

  it.each<[string, TurnState, TurnEvent]>([
    [
      "T23 with a different session",
      unresolved(),
      { type: "reconciled", evidence: { ...evidence, sessionId: "s2" }, outcome: "completed" },
    ],
    [
      "T23 with a different turn id",
      unresolved(),
      { type: "reconciled", evidence: { ...evidence, providerTurnId: "p9" }, outcome: "completed" },
    ],
    [
      "T24 for another generation's session",
      unresolved(),
      { type: "reconciledAbsent", evidence: { ...evidence, sessionId: "s0" } },
    ],
    ["T5 after bytes were written", inFlight(), { type: "billingRefused", kind: "auth" }],
    ["running → writeBegin", running(), { type: "writeBegin" }],
    ["resolve on a running turn", running(), { type: "resolve", choice: "retry" }],
    ["stop on a completed turn", running({ status: "completed" }), { type: "stop", by: "user" }],
  ])("rejects %s", (_, from, event) => {
    const step = reduceTurn(from, event);
    expect(step.ok).toBe(false);
  });

  it("drops events from an older runtime generation as a diagnostic", () => {
    const step = must(reduceTurn(running(), { type: "ended", generation: 0, status: "completed" }));
    expect(step.state).toEqual(running());
    expect(types(step.effects)).toEqual(["recordDiagnostic"]);
  });

  it("ignores a start reply that arrives after completion (I-T7)", () => {
    const done = must(reduceTurn(inFlight(), ended("completed"))).state;
    const late = must(reduceTurn(done, started));
    expect(late.state).toEqual(done);
    expect(late.effects).toEqual([]);
  });

  it("ignores a stale T_startAck once the turn is running", () => {
    const step = must(reduceTurn(running(), { type: "timer", name: "T_startAck" }));
    expect(step.state).toEqual(running());
  });
});

describe("T1: creating a turn", () => {
  const input = (o: Partial<TurnCreateInput> = {}): TurnCreateInput => ({
    id,
    threadId,
    origin: "user",
    inputDigest: "d1",
    generation: 1,
    isChild: false,
    gitCheckout: true,
    thread: { open: true, hasActiveTurn: false, hasHold: false, queueLength: 0 },
    billing: "subscription",
    paidGateOpen: true,
    ...o,
  });

  it("queues the turn with delivery notSent", () => {
    const step = must(createTurn(input()));
    expect(step.state).toMatchObject({
      status: "queued",
      delivery: "notSent",
      stopRequested: false,
    });
    expect(types(step.effects)).toEqual(["setActiveTurn", "acquireResources"]);
  });

  it.each<[string, Partial<TurnCreateInput>]>([
    [
      "thread archived",
      { thread: { open: false, hasActiveTurn: false, hasHold: false, queueLength: 0 } },
    ],
    [
      "active turn (I-T1)",
      { thread: { open: true, hasActiveTurn: true, hasHold: false, queueLength: 0 } },
    ],
    ["hold", { thread: { open: true, hasActiveTurn: false, hasHold: true, queueLength: 0 } }],
    [
      "queue not empty",
      { thread: { open: true, hasActiveTurn: false, hasHold: false, queueLength: 1 } },
    ],
    ["paid gate closed", { billing: "apiKey", paidGateOpen: false }],
  ])("refuses when %s", (_, o) => {
    const step = createTurn(input(o));
    expect(step.ok ? null : step.rejection.code).toBe("guardFailed");
  });

  it("lets the queue's own dispatch (Q4) and a retry (T25) past waiting entries", () => {
    const thread = { open: true, hasActiveTurn: false, hasHold: false, queueLength: 2 };
    expect(createTurn(input({ origin: "queue", thread })).ok).toBe(true);
    expect(createTurn(input({ origin: "retry", thread })).ok).toBe(true);
  });
});

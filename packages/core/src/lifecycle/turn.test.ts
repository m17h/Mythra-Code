import { describe, expect, it } from "vitest";
import { must, types } from "./test-support.ts";
import {
  END_ACCEPTED,
  END_NOT_SENT,
  END_QUEUED,
  ended,
  inFlight,
  plus,
  type Row,
  running,
  started,
  starting,
  stopping,
  turn,
} from "./turn.fixtures.ts";
import { reduceTurn } from "./turn.ts";

// Rows T2–T22 of lifecycle.md §2. T25–T28, T1 and the guards are in turn-resolve.test.ts.
const rows: Row[] = [
  {
    row: "T2",
    from: turn(),
    event: { type: "resources", leaseHeld: true, providerReady: true, dispatchGateOpen: true },
    to: { status: "starting" },
    effects: ["captureStartSnapshot", "openProviderSession", "checkBilling"],
  },
  {
    row: "T3 lease",
    from: turn(),
    event: { type: "resources", leaseHeld: false, providerReady: true, dispatchGateOpen: true },
    to: { status: "queued", waitingFor: "lease" },
    effects: [],
  },
  {
    row: "T3 sub-agent slot",
    from: turn(),
    event: {
      ...{ type: "resources", leaseHeld: true, providerReady: true, dispatchGateOpen: true },
      agentSlot: false,
    },
    to: { status: "queued", waitingFor: "agentSlot" },
    effects: [],
  },
  {
    row: "T3 gate",
    from: turn(),
    event: { type: "resources", leaseHeld: true, providerReady: true, dispatchGateOpen: false },
    to: { status: "queued", waitingFor: "dispatchGate" },
    effects: [],
  },
  // The hold a restart left goes with the turn it was about: it used to stay, and nothing could be
  // sent in the thread again.
  {
    row: "T4 stop",
    from: turn(),
    event: { type: "stop", by: "user" },
    to: { status: "cancelled", delivery: "notSent" },
    effects: plus(END_QUEUED, "clearThreadHold"),
  },
  {
    row: "T4 archived",
    from: turn(),
    event: { type: "threadArchived" },
    to: { status: "cancelled" },
    effects: plus(END_QUEUED, "clearThreadHold"),
  },
  {
    row: "T5",
    from: starting(),
    event: { type: "billingRefused", kind: "billingRefused" },
    to: { status: "failed", errorKind: "billingRefused", delivery: "notSent" },
    effects: END_NOT_SENT,
  },
  {
    row: "T6",
    from: starting(),
    event: { type: "writeBegin" },
    to: { status: "starting", delivery: "inFlight" },
    effects: ["sendToProvider", "armTimer"],
  },
  {
    row: "T7",
    from: starting(),
    event: { type: "stop", by: "user" },
    to: { status: "cancelled", delivery: "notSent" },
    effects: END_NOT_SENT,
  },
  {
    row: "T8",
    from: inFlight(),
    event: { type: "stop", by: "user" },
    to: { status: "starting", stopRequested: true },
    effects: [],
  },
  {
    row: "T9",
    from: inFlight(),
    event: started,
    to: {
      status: "running",
      delivery: "accepted",
      runtime: { generation: 1, sessionId: "s1", providerTurnId: "p1" },
    },
    effects: [],
  },
  {
    row: "T9 activity",
    from: inFlight(),
    event: { type: "providerActivity", generation: 1 },
    to: { status: "running", delivery: "accepted" },
    effects: [],
  },
  {
    row: "T10",
    from: inFlight({ stopRequested: true, stopBy: "user" }),
    event: started,
    to: { status: "stopping", delivery: "accepted" },
    effects: ["sendInterrupt", "armTimer"],
  },
  {
    row: "T11 completed",
    from: inFlight(),
    event: ended("completed"),
    to: { status: "completed", delivery: "accepted", endReason: "completed" },
    effects: END_ACCEPTED,
  },
  {
    row: "T11 failed",
    from: inFlight(),
    event: ended("failed", "usageLimit"),
    to: { status: "failed", delivery: "accepted", errorKind: "usageLimit" },
    effects: END_ACCEPTED,
  },
  {
    row: "T11 latched stop",
    from: inFlight({ stopRequested: true, stopBy: "user" }),
    event: ended("interrupted"),
    to: { status: "interrupted", endReason: "userStop" },
    effects: END_ACCEPTED,
  },
  {
    row: "T12 proven",
    from: inFlight(),
    event: { type: "startRejected", generation: 1, errorKind: "protocol", provesNotAccepted: true },
    to: { status: "failed", delivery: "notSent", errorKind: "protocol" },
    effects: END_NOT_SENT,
  },
  {
    row: "T12 unproven → T13",
    from: inFlight(),
    event: {
      type: "startRejected",
      generation: 1,
      errorKind: "protocol",
      provesNotAccepted: false,
    },
    to: { status: "unresolved", delivery: "unknown" },
    effects: ["setThreadHold", "addDeskEntry"],
  },
  {
    row: "T13 timer",
    from: inFlight(),
    event: { type: "timer", name: "T_startAck" },
    to: { status: "unresolved", delivery: "unknown" },
    effects: ["setThreadHold", "addDeskEntry"],
  },
  {
    row: "T13 transport",
    from: inFlight(),
    event: { type: "transportBroken", generation: 1 },
    to: { status: "unresolved", delivery: "unknown" },
    effects: ["setThreadHold", "addDeskEntry"],
  },
  {
    row: "T14",
    from: running(),
    event: { type: "stop", by: "user" },
    to: { status: "stopping", stopRequested: true, stopBy: "user" },
    effects: ["sendInterrupt", "armTimer", "cascadeStop"],
  },
  {
    row: "T15",
    from: running(),
    event: ended("completed"),
    to: { status: "completed", endReason: "completed" },
    effects: END_ACCEPTED,
  },
  {
    row: "T16",
    from: running(),
    event: ended("failed", "usageLimit"),
    to: { status: "failed", errorKind: "usageLimit", endReason: "providerError" },
    effects: END_ACCEPTED,
  },
  {
    row: "T17",
    from: running(),
    event: ended("interrupted"),
    to: { status: "interrupted", endReason: "providerError" },
    effects: END_ACCEPTED,
  },
  {
    row: "T18",
    from: running(),
    event: { type: "processExited", generation: 1 },
    to: { status: "failed", errorKind: "crash", endReason: "processExited" },
    effects: plus(END_ACCEPTED, "bumpGeneration"),
  },
  {
    row: "T19 user",
    from: stopping(),
    event: ended("interrupted"),
    to: { status: "interrupted", endReason: "userStop" },
    effects: END_ACCEPTED,
  },
  {
    row: "T19 parent",
    from: stopping({ stopBy: "parent" }),
    event: ended("interrupted"),
    to: { status: "interrupted", endReason: "parentStop" },
    effects: END_ACCEPTED,
  },
  {
    row: "T20",
    from: stopping(),
    event: ended("completed"),
    to: { status: "completed" },
    effects: END_ACCEPTED,
  },
  {
    row: "T21",
    from: stopping(),
    event: { type: "timer", name: "T_stopGrace" },
    to: { status: "interrupted", endReason: "forcedStop" },
    effects: plus(END_ACCEPTED, "killProviderJob", "bumpGeneration"),
  },
  {
    row: "T22",
    from: stopping(),
    event: { type: "stop", by: "user" },
    to: { status: "stopping" },
    effects: [],
  },
];

describe("turn machine T2–T22 (lifecycle.md §2)", () => {
  it.each(rows)("$row", ({ from, event, to, effects }) => {
    const step = must(reduceTurn(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });
});

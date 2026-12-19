// Invariant tests: enumerate every reachable state of the turn, request and queue machines and check
// the invariants lifecycle.md lists (§2.2, §3, §4.5, §5).
import { type Binding, makeId, type RequestAnswer } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { DELIVERY_EDGES } from "./delivery.ts";
import { bindingDiff, type QueueEntryState, type QueueEvent, reduceQueueEntry } from "./queue.ts";
import { type RequestEvent, type RequestState, reduceRequest } from "./request.ts";
import { explore, types } from "./test-support.ts";
import { isTerminalTurn, reduceTurn, type TurnEvent, type TurnState } from "./turn.ts";

// ── Turns ──────────────────────────────────────────────────────────────────────────────────────

const evidence = { generation: 1, sessionId: "s1", providerTurnId: "p1" };
const TURN_EVENTS: TurnEvent[] = [
  { type: "resources", leaseHeld: true, providerReady: true, dispatchGateOpen: true },
  { type: "resources", leaseHeld: false, providerReady: true, dispatchGateOpen: true },
  { type: "stop", by: "user" },
  { type: "stop", by: "parent" },
  { type: "threadArchived" },
  { type: "billingRefused", kind: "auth" },
  { type: "writeBegin" },
  { type: "started", generation: 1, providerTurnId: "p1" },
  { type: "providerActivity", generation: 1 },
  { type: "ended", generation: 1, status: "completed" },
  { type: "ended", generation: 1, status: "failed", errorKind: "usageLimit" },
  { type: "ended", generation: 1, status: "interrupted" },
  { type: "ended", generation: 0, status: "completed" },
  { type: "startRejected", generation: 1, errorKind: "protocol", provesNotAccepted: true },
  { type: "startRejected", generation: 1, errorKind: "protocol", provesNotAccepted: false },
  { type: "transportBroken", generation: 1 },
  { type: "processExited", generation: 1 },
  { type: "timer", name: "T_startAck" },
  { type: "timer", name: "T_stopGrace" },
  { type: "reconciled", evidence, outcome: "completed" },
  {
    type: "reconciled",
    evidence: { generation: 1, sessionId: "s1", inputDigest: "d1" },
    outcome: "interrupted",
  },
  { type: "reconciledAbsent", evidence },
  { type: "resolve", choice: "retry" },
  { type: "resolve", choice: "markDelivered" },
  { type: "resolve", choice: "discard" },
  { type: "engineRecovered", providerAlive: false },
  { type: "engineRecovered", providerAlive: true },
];
const seedTurn = (isChild: boolean): TurnState => ({
  id: makeId("TurnId", "t1"),
  threadId: makeId("ThreadId", "th1"),
  origin: "user",
  status: "queued",
  delivery: "notSent",
  stopRequested: false,
  runtime: { generation: 1, sessionId: "s1" },
  inputDigest: "d1",
  isChild,
  gitCheckout: true,
});
const turns = explore([seedTurn(false), seedTurn(true)], () => TURN_EVENTS, reduceTurn);
const turnEdges = turns.edges.flatMap((x) =>
  x.step.ok ? [{ ...x, to: x.step.state, fx: x.step.effects }] : [],
);

describe("turn invariants over every reachable state", () => {
  it("reaches every status in the table", () => {
    const seen = new Set(turns.states.map((s) => s.status));
    expect([...seen].sort()).toEqual([
      "abandoned",
      "cancelled",
      "completed",
      "failed",
      "interrupted",
      "queued",
      "running",
      "starting",
      "stopping",
      "unresolved",
    ]);
  });

  it("keeps delivery consistent with status; inFlight only while starting (I-D3, I-T8)", () => {
    for (const s of turns.states) {
      if (s.status === "queued") expect(s.delivery).toBe("notSent");
      if (s.status === "running" || s.status === "stopping") expect(s.delivery).toBe("accepted");
      if (s.status === "unresolved") expect(s.delivery).toBe("unknown");
      if (s.delivery === "inFlight") expect(s.status).toBe("starting");
    }
  });

  it("I-T2: nothing with delivery ≠ notSent is ever sent again", () => {
    for (const e of turnEdges) {
      if (e.from.delivery !== "notSent") expect(types(e.fx)).not.toContain("sendToProvider");
    }
  });

  it("I-T4: a latched stop is never lost (never running with a stop requested)", () => {
    for (const s of turns.states) expect(s.status === "running" && s.stopRequested).toBe(false);
    for (const e of turnEdges) if (e.from.stopRequested) expect(e.to.stopRequested).toBe(true);
  });

  it("I-T5: every terminal transition runs §2.1", () => {
    for (const e of turnEdges) {
      if (isTerminalTurn(e.from.status) || !isTerminalTurn(e.to.status)) continue;
      const fx = types(e.fx);
      for (const step of [
        "settleOpenItems",
        "expireOpenRequests",
        "leaveWriterGroup",
        "clearActiveTurn",
      ]) {
        expect(fx).toContain(step);
      }
      if (e.from.isChild) expect(fx).toContain("advanceChildTask");
    }
  });

  it("I-T6: an interrupt always names this turn's providerTurnId", () => {
    for (const e of turnEdges) {
      for (const f of e.fx) {
        if (f.type === "sendInterrupt") expect(f.providerTurnId).toBe(e.to.runtime.providerTurnId);
      }
    }
  });

  it("I-T7: terminal states are absorbing", () => {
    for (const e of turnEdges) if (isTerminalTurn(e.from.status)) expect(e.to).toEqual(e.from);
  });

  it("I-D1: delivery only moves along the monotonic edges", () => {
    for (const e of turnEdges) {
      if (e.from.delivery === e.to.delivery) continue;
      expect(DELIVERY_EDGES.has(`${e.from.delivery}>${e.to.delivery}`)).toBe(true);
    }
  });

  it("I-D2: entering delivery unknown always holds the thread", () => {
    for (const e of turnEdges) {
      if (e.to.delivery !== "unknown" || e.from.delivery === "unknown") continue;
      expect(e.fx).toContainEqual({ type: "setThreadHold", reason: "deliveryUnknown" });
    }
  });

  it("I-E5: recovery never sends, retries or advances the queue", () => {
    for (const e of turnEdges) {
      if (e.event.type !== "engineRecovered") continue;
      const fx = types(e.fx);
      for (const f of ["sendToProvider", "createRetryTurn", "dispatchNextQueueEntry"])
        expect(fx).not.toContain(f);
    }
  });
});

// ── Requests ───────────────────────────────────────────────────────────────────────────────────

const answer: RequestAnswer = { kind: "approval", optionId: "allow" };
const REQUEST_EVENTS: RequestEvent[] = [
  { type: "answer", expectRev: 0, currentGeneration: 2, by: "desk", at: "t", answer },
  {
    type: "answer",
    expectRev: 0,
    currentGeneration: 2,
    by: "phone",
    at: "u",
    answer: { kind: "approval", optionId: "deny" },
  },
  { type: "answer", expectRev: 0, currentGeneration: 3, by: "late", at: "v", answer },
  { type: "turnEnded" },
  { type: "providerWithdrew" },
  { type: "runtimeChanged" },
  { type: "respondSucceeded" },
  { type: "respondFailed" },
  { type: "engineRecovered" },
];
const requestSeeds: RequestState[] = (
  ["approval", "question", "childLaunch", "runControl"] as const
).map((kind) => ({
  id: makeId("RequestId", "r1"),
  turnId: makeId("TurnId", "t1"),
  kind,
  runtimeGeneration: 2,
  rev: 0,
  state: "open",
}));
const requests = explore(requestSeeds, () => REQUEST_EVENTS, reduceRequest);

describe("request invariants over every reachable state", () => {
  it("I-R1/I-R2: a request is claimed at most once and the claim never changes", () => {
    for (const e of requests.edges) {
      if (!e.step.ok || e.from.claim === undefined) continue;
      expect(e.step.state.claim).toEqual(e.from.claim);
    }
    for (const s of requests.states)
      if (s.state !== "open" && s.state !== "expired") expect(s.claim).toBeDefined();
  });

  it("I-R3: an answer from another runtime generation never lands", () => {
    for (const e of requests.edges) {
      if (e.event.type === "answer" && e.event.currentGeneration !== e.from.runtimeGeneration) {
        expect(e.step.ok).toBe(false);
      }
    }
  });

  it("R7: an undelivered answer is never retried", () => {
    for (const e of requests.edges) {
      if (e.from.state === "undelivered" && e.step.ok) {
        expect(types(e.step.effects)).not.toContain("respondToProvider");
      }
    }
  });
});

// ── Queue entries ──────────────────────────────────────────────────────────────────────────────

const binding: Binding = {
  provider: "codex",
  model: "gpt-6",
  effort: null,
  permissionMode: "auto",
  accessLevel: "ask",
  authFingerprint: "fp",
  billing: "apiKey",
  checkoutId: null,
  checkoutIdentity: null,
  isolated: false,
};
const other: Binding = { ...binding, model: "gpt-7" };
const queueEvents = (s: QueueEntryState): QueueEvent[] => [
  { type: "dispatch", isHead: true, threadHasActiveTurn: false, threadHasHold: false },
  { type: "dispatch", isHead: false, threadHasActiveTurn: false, threadHasHold: false },
  {
    type: "revalidated",
    currentBinding: binding,
    priorTurnStatus: "completed",
    reachedBudgetId: null,
  },
  {
    type: "revalidated",
    currentBinding: other,
    priorTurnStatus: "completed",
    reachedBudgetId: null,
  },
  {
    type: "revalidated",
    currentBinding: binding,
    priorTurnStatus: "failed",
    reachedBudgetId: null,
  },
  {
    type: "revalidated",
    currentBinding: binding,
    priorTurnStatus: "completed",
    reachedBudgetId: "b1",
  },
  {
    type: "release",
    expectRev: s.rev,
    currentBinding: other,
    activeTurnId: makeId("TurnId", "t9"),
  },
  { type: "release", expectRev: s.rev, currentBinding: other, activeTurnId: null },
  { type: "allowOnce", expectRev: s.rev },
  { type: "remove", expectRev: s.rev },
  { type: "engineRecovered", cleanShutdown: false, threadHadNonTerminalTurn: true },
  { type: "engineRecovered", cleanShutdown: true, threadHadNonTerminalTurn: true },
];
const queue = explore<QueueEntryState, QueueEvent, unknown>(
  [
    {
      id: makeId("QueueEntryId", "q1"),
      threadId: makeId("ThreadId", "th1"),
      rev: 0,
      position: 0,
      binding,
      requires: { afterTurnId: makeId("TurnId", "t0"), status: "completed" },
      state: "pending",
    },
  ],
  queueEvents,
  reduceQueueEntry,
);

describe("queue invariants over every reachable state", () => {
  const into = (state: QueueEntryState["state"]) =>
    queue.edges.filter((e) => e.step.ok && e.step.state.state === state && e.from.state !== state);

  it("I-Q1/I-Q2: dispatch only with the bound context and after the prior turn completed", () => {
    const dispatched = into("dispatched");
    expect(dispatched.length).toBeGreaterThan(0);
    for (const e of dispatched) {
      if (e.event.type !== "revalidated") throw new Error("dispatched without revalidation");
      expect(bindingDiff(e.from.binding, e.event.currentBinding)).toBeNull();
      // A released entry follows no ended turn: the release accepted how those came out (Q8).
      if (e.from.requires.afterTurnId !== null) expect(e.event.priorTurnStatus).toBe("completed");
    }
  });

  it("I-Q3: held entries leave `held` only by an explicit user action", () => {
    for (const e of queue.edges) {
      if (e.from.state !== "held" || !e.step.ok || e.step.state.state === "held") continue;
      expect(["release", "allowOnce", "remove"]).toContain(e.event.type);
    }
  });

  it("I-Q4: only the head of the queue starts dispatching", () => {
    for (const e of into("dispatching"))
      expect(e.event).toMatchObject({ type: "dispatch", isHead: true });
  });
});

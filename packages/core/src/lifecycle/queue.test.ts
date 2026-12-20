import { type Binding, makeId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { type BudgetEvent, type BudgetState, reduceBudget } from "./budget.ts";
import {
  bindingDiff,
  dispatchGate,
  type EnqueueInput,
  enqueue,
  type QueueEntryState,
  type QueueEvent,
  reduceQueueEntry,
} from "./queue.ts";
import { must, types } from "./test-support.ts";

const binding: Binding = {
  provider: "codex",
  model: "gpt-6",
  effort: "high",
  permissionMode: "auto",
  accessLevel: "autoEdit",
  authFingerprint: "fp1",
  billing: "subscription",
  checkoutId: makeId("CheckoutId", "c1"),
  checkoutIdentity: "c:/repo#1",
  isolated: false,
};
const prior = makeId("TurnId", "t0");
const entry = (o: Partial<QueueEntryState> = {}): QueueEntryState => ({
  id: makeId("QueueEntryId", "q1"),
  threadId: makeId("ThreadId", "th1"),
  rev: 3,
  position: 0,
  binding,
  requires: { afterTurnId: prior, status: "completed" },
  state: "pending",
  ...o,
});
const revalidated = (
  o: Partial<Extract<QueueEvent, { type: "revalidated" }>> = {},
): QueueEvent => ({
  type: "revalidated",
  currentBinding: binding,
  priorTurnStatus: "completed",
  reachedBudgetId: null,
  ...o,
});
const dispatch: QueueEvent = {
  type: "dispatch",
  isHead: true,
  threadHasActiveTurn: false,
  threadHasHold: false,
};
const apiKey = { ...binding, billing: "apiKey" as const };
const running = makeId("TurnId", "t1");
const steering = (o: Partial<QueueEntryState> = {}) =>
  entry({ state: "dispatching", steerTurnId: running, ...o });
const steer: QueueEvent = { type: "steer", expectRev: 3, turnId: running, turnBinding: binding };

interface Row {
  row: string;
  from: QueueEntryState;
  event: QueueEvent;
  // `undefined` = the key must be absent.
  to: { [K in keyof QueueEntryState]?: QueueEntryState[K] | undefined };
  effects: string[];
}

const rows: Row[] = [
  {
    row: "Q2 edit",
    from: entry(),
    event: { type: "edit", expectRev: 3 },
    to: { state: "pending" },
    effects: [],
  },
  {
    row: "Q2 move (held)",
    from: entry({ state: "held", hold: { reason: "engineRestart" } }),
    event: { type: "move", expectRev: 3, position: 4 },
    to: { state: "held", position: 4 },
    effects: [],
  },
  {
    row: "Q3",
    from: entry(),
    event: dispatch,
    to: { state: "dispatching" },
    effects: ["revalidate"],
  },
  {
    row: "Q4",
    from: entry({ state: "dispatching" }),
    event: revalidated(),
    to: { state: "dispatched" },
    effects: ["createTurn"],
  },
  {
    row: "Q4 allowOnce consumed",
    from: entry({ state: "dispatching", binding: apiKey, allowOnce: true }),
    event: revalidated({ currentBinding: apiKey, reachedBudgetId: "b1" }),
    to: { state: "dispatched", allowOnce: undefined },
    effects: ["createTurn"],
  },
  {
    row: "Q5",
    from: entry({ state: "dispatching" }),
    event: revalidated({ currentBinding: { ...binding, model: "gpt-7" } }),
    to: {
      state: "held",
      hold: { reason: "contextChanged", diff: { model: { queued: "gpt-6", current: "gpt-7" } } },
    },
    effects: ["addDeskEntry"],
  },
  {
    row: "Q6",
    from: entry({ state: "dispatching" }),
    event: revalidated({ priorTurnStatus: "failed" }),
    to: { state: "held", hold: { reason: "priorTurnNotCompleted" } },
    effects: ["addDeskEntry"],
  },
  {
    row: "Q7",
    from: entry({ state: "dispatching", binding: apiKey }),
    event: revalidated({ currentBinding: apiKey, reachedBudgetId: "b1" }),
    to: { state: "held", hold: { reason: "spendingLimit", budgetId: "b1" } },
    effects: ["addDeskEntry"],
  },
  {
    row: "Q8",
    from: entry({ state: "held", hold: { reason: "contextChanged" } }),
    event: { type: "release", expectRev: 3, currentBinding: apiKey, activeTurnId: null },
    to: {
      state: "pending",
      binding: apiKey,
      hold: undefined,
      requires: { afterTurnId: null, status: "completed" },
    },
    effects: [],
  },
  {
    row: "Q8 while a turn is active",
    from: entry({ state: "held", hold: { reason: "engineRestart" } }),
    event: {
      type: "release",
      expectRev: 3,
      currentBinding: binding,
      activeTurnId: makeId("TurnId", "t6"),
    },
    to: {
      state: "pending",
      requires: { afterTurnId: makeId("TurnId", "t6"), status: "completed" },
    },
    effects: [],
  },
  {
    row: "Q9",
    from: entry({ state: "held", hold: { reason: "spendingLimit", budgetId: "b1" } }),
    event: { type: "allowOnce", expectRev: 3 },
    to: { state: "pending", allowOnce: true },
    effects: [],
  },
  {
    row: "Q10",
    from: entry(),
    event: { type: "remove", expectRev: 3 },
    to: { state: "removed" },
    effects: [],
  },
  {
    row: "Q11",
    from: entry(),
    event: { type: "engineRecovered", cleanShutdown: false, threadHadNonTerminalTurn: true },
    to: { state: "held", hold: { reason: "engineRestart" } },
    effects: [],
  },
  {
    row: "Q12",
    from: entry(),
    event: { type: "engineRecovered", cleanShutdown: true, threadHadNonTerminalTurn: true },
    to: { state: "pending" },
    effects: [],
  },
  {
    row: "Q13 steer claims the entry for the running turn",
    from: entry(),
    event: steer,
    to: { state: "dispatching", steerTurnId: running },
    effects: ["steer"],
  },
  {
    row: "Q14 steer taken",
    from: steering(),
    event: { type: "steerOutcome", outcome: "accepted" },
    to: { state: "dispatched", steerTurnId: undefined },
    effects: ["addUserItem"],
  },
  {
    row: "Q15 steer refused: still queued",
    from: steering(),
    event: { type: "steerOutcome", outcome: "refused" },
    to: { state: "pending", steerTurnId: undefined },
    effects: [],
  },
  {
    row: "Q16 steer never confirmed: held, never resent",
    from: steering(),
    event: { type: "steerOutcome", outcome: "unknown" },
    to: { state: "held", hold: { reason: "deliveryUnknown" }, steerTurnId: undefined },
    effects: ["addDeskEntry"],
  },
  {
    row: "Q17 send now on an idle thread",
    from: entry(),
    event: { type: "sendNow", expectRev: 3, threadHasActiveTurn: false, threadHasHold: false },
    to: { state: "dispatching", requires: { afterTurnId: null, status: "completed" } },
    effects: ["revalidate"],
  },
  {
    row: "§10.4 steering: the steer may have been written",
    from: steering(),
    event: { type: "engineRecovered", cleanShutdown: true, threadHadNonTerminalTurn: true },
    to: { state: "held", hold: { reason: "deliveryUnknown" }, steerTurnId: undefined },
    effects: [],
  },
  {
    row: "§10.4 dispatching",
    from: entry({ state: "dispatching" }),
    event: { type: "engineRecovered", cleanShutdown: false, threadHadNonTerminalTurn: false },
    to: { state: "pending" },
    effects: [],
  },
];

describe("queue entries (lifecycle.md §4)", () => {
  it.each(rows)("$row", ({ from, event, to, effects }) => {
    const step = must(reduceQueueEntry(from, event));
    const present = Object.fromEntries(Object.entries(to).filter(([, v]) => v !== undefined));
    expect(step.state).toMatchObject(present);
    for (const [k, v] of Object.entries(to))
      if (v === undefined) expect(step.state).not.toHaveProperty(k);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[string, QueueEntryState, QueueEvent, string]>([
    ["Q3 not head", entry(), { ...dispatch, isHead: false } as QueueEvent, "guardFailed"],
    ["Q3 thread hold", entry(), { ...dispatch, threadHasHold: true } as QueueEvent, "guardFailed"],
    [
      "Q3 active turn",
      entry(),
      { ...dispatch, threadHasActiveTurn: true } as QueueEvent,
      "guardFailed",
    ],
    ["Q2 stale rev", entry(), { type: "edit", expectRev: 2 }, "REVISION_CONFLICT"],
    [
      "Q8 on pending",
      entry(),
      { type: "release", expectRev: 3, currentBinding: binding, activeTurnId: null },
      "illegalTransition",
    ],
    [
      "Q9 on a context hold",
      entry({ state: "held", hold: { reason: "contextChanged" } }),
      { type: "allowOnce", expectRev: 3 },
      "illegalTransition",
    ],
    ["Q13 stale rev", entry(), { ...steer, expectRev: 2 } as QueueEvent, "REVISION_CONFLICT"],
    [
      "Q13 queued with other settings",
      entry(),
      { ...steer, turnBinding: { ...binding, model: "gpt-7" } } as QueueEvent,
      "guardFailed",
    ],
    ["Q13 twice", steering(), steer, "illegalTransition"],
    ["Q10 while steering", steering(), { type: "remove", expectRev: 3 }, "illegalTransition"],
    ["Q4 while steering", steering(), revalidated(), "illegalTransition"],
    [
      "Q17 with a turn running",
      entry(),
      { type: "sendNow", expectRev: 3, threadHasActiveTurn: true, threadHasHold: false },
      "guardFailed",
    ],
    [
      "Q10 after dispatch",
      entry({ state: "dispatched" }),
      { type: "remove", expectRev: 3 },
      "illegalTransition",
    ],
  ])("rejects %s", (_, from, event, code) => {
    const step = reduceQueueEntry(from, event);
    expect(step.ok ? null : step.rejection.code).toBe(code);
  });

  const input = (o: Partial<EnqueueInput> = {}): EnqueueInput => ({
    id: makeId("QueueEntryId", "q2"),
    threadId: makeId("ThreadId", "th1"),
    position: 1,
    binding,
    afterTurnId: prior,
    thread: { hasActiveTurn: true, hasHold: false, queueLength: 0 },
    reachedBudgetId: null,
    ...o,
  });

  it("Q1 captures the binding and appends", () => {
    const step = must(enqueue(input()));
    expect(step.state).toMatchObject({ state: "pending", binding, position: 1 });
  });

  it("Q1b holds an idle apiKey send when a budget is reached", () => {
    const idle = { hasActiveTurn: false, hasHold: false, queueLength: 0 };
    const step = must(enqueue(input({ thread: idle, binding: apiKey, reachedBudgetId: "b1" })));
    expect(step.state).toMatchObject({
      state: "held",
      hold: { reason: "spendingLimit", budgetId: "b1" },
    });
    expect(enqueue(input({ thread: idle })).ok).toBe(false); // goes straight to T1
  });

  // Found live (M1.9): after an engine crash interrupted the turn, releasing the held entry put
  // the interrupted turn into `requires`, so Q6 held it again and it could never be sent.
  it("Q8 then Q4: a released entry dispatches after an interrupted or failed turn", () => {
    for (const reason of ["engineRestart", "priorTurnNotCompleted"] as const) {
      const released = must(
        reduceQueueEntry(entry({ state: "held", hold: { reason } }), {
          type: "release",
          expectRev: 3,
          currentBinding: binding,
          activeTurnId: null,
        }),
      ).state;
      const offered = must(reduceQueueEntry(released, dispatch)).state;
      for (const priorTurnStatus of ["interrupted", "failed"] as const) {
        const step = must(reduceQueueEntry(offered, revalidated({ priorTurnStatus })));
        expect(step.state.state).toBe("dispatched");
      }
    }
  });

  it("diffs only the keys that changed", () => {
    expect(bindingDiff(binding, { ...binding })).toBeNull();
    expect(
      bindingDiff(binding, { ...binding, checkoutIdentity: "d:/x#2", isolated: true }),
    ).toEqual({
      checkoutIdentity: { queued: "c:/repo#1", current: "d:/x#2" },
      isolated: { queued: false, current: true },
    });
  });

  it("closes the dispatch gate without holding anything (§4.3)", () => {
    expect(dispatchGate({ engine: "ready", diskFull: false, providerReady: true })).toEqual({
      open: true,
    });
    expect(dispatchGate({ engine: "draining", diskFull: false, providerReady: true }).open).toBe(
      false,
    );
    expect(dispatchGate({ engine: "ready", diskFull: true, providerReady: true }).open).toBe(false);
    expect(dispatchGate({ engine: "ready", diskFull: false, providerReady: false }).open).toBe(
      false,
    );
  });
});

describe("spending budgets (lifecycle.md §4.4)", () => {
  const b = (o: Partial<BudgetState> = {}): BudgetState => ({
    id: "b1",
    state: "ok",
    limitUsd: 10,
    spentUsd: 0,
    warnedThisPeriod: false,
    ...o,
  });
  it.each<[string, BudgetState, BudgetEvent, BudgetState["state"], string[]]>([
    [
      "off → set",
      b({ state: "off", limitUsd: null, spentUsd: 9 }),
      { type: "set", limitUsd: 10 },
      "warning",
      [],
    ],
    [
      "off → set reached",
      b({ state: "off", limitUsd: null, spentUsd: 12 }),
      { type: "set", limitUsd: 10 },
      "reached",
      ["closePaidGate"],
    ],
    ["ok → warning", b(), { type: "spend", spentUsd: 8 }, "warning", ["budgetNotice"]],
    [
      "ok → warning, already warned",
      b({ warnedThisPeriod: true }),
      { type: "spend", spentUsd: 8 },
      "warning",
      [],
    ],
    ["ok → reached", b(), { type: "spend", spentUsd: 10 }, "reached", ["closePaidGate"]],
    [
      "warning → reached",
      b({ state: "warning", spentUsd: 8 }),
      { type: "spend", spentUsd: 11 },
      "reached",
      ["closePaidGate"],
    ],
    [
      "reached → period rolls",
      b({ state: "reached", spentUsd: 11 }),
      { type: "periodRolled", spentUsd: 0 },
      "ok",
      ["openPaidGate"],
    ],
    [
      "reached → limit raised",
      b({ state: "reached", spentUsd: 11 }),
      { type: "set", limitUsd: 13 },
      "warning",
      ["openPaidGate"],
    ],
    [
      "any → off",
      b({ state: "reached", spentUsd: 11 }),
      { type: "set", limitUsd: null },
      "off",
      ["openPaidGate"],
    ],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceBudget(from, event));
    expect(step.state.state).toBe(to);
    expect(types(step.effects)).toEqual(effects);
  });
});

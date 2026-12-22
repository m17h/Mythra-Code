import { makeId, type RequestAnswer } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { openRequest, type RequestEvent, type RequestState, reduceRequest } from "./request.ts";
import { must, types } from "./test-support.ts";

const answer: RequestAnswer = { kind: "approval", optionId: "allow" };
const req = (o: Partial<RequestState> = {}): RequestState => ({
  id: makeId("RequestId", "r1"),
  turnId: makeId("TurnId", "t1"),
  kind: "approval",
  runtimeGeneration: 2,
  rev: 0,
  state: "open",
  ...o,
});
const claim = { by: "morgan", at: "2026-12-19T10:00:00Z", answer };
const answerEvent = (o: Partial<Extract<RequestEvent, { type: "answer" }>> = {}): RequestEvent => ({
  type: "answer",
  expectRev: 0,
  currentGeneration: 2,
  by: "morgan",
  at: "2026-12-19T10:00:00Z",
  answer,
  ...o,
});

interface Row {
  row: string;
  from: RequestState;
  event: RequestEvent;
  to: Partial<RequestState>;
  effects: string[];
}
const rows: Row[] = [
  {
    row: "R3 provider request",
    from: req(),
    event: answerEvent(),
    to: { state: "claimed", claim },
    effects: ["removeDeskEntry", "respondToProvider"],
  },
  {
    row: "R3+R6 child launch",
    from: req({ kind: "childLaunch" }),
    event: answerEvent(),
    to: { state: "answered", claim },
    effects: ["removeDeskEntry", "applyEngineAnswer"],
  },
  {
    row: "R3+R6 run control",
    from: req({ kind: "runControl" }),
    event: answerEvent(),
    to: { state: "answered" },
    effects: ["removeDeskEntry", "applyEngineAnswer"],
  },
  {
    row: "R5 turn ended",
    from: req(),
    event: { type: "turnEnded" },
    to: { state: "expired", expiredReason: "turnEnded" },
    effects: ["removeDeskEntry"],
  },
  {
    row: "R5 withdrew",
    from: req(),
    event: { type: "providerWithdrew" },
    to: { state: "expired", expiredReason: "providerWithdrew" },
    effects: ["removeDeskEntry"],
  },
  {
    row: "R5 runtime changed",
    from: req(),
    event: { type: "runtimeChanged" },
    to: { state: "expired", expiredReason: "runtimeChanged" },
    effects: ["removeDeskEntry"],
  },
  {
    row: "R6",
    from: req({ state: "claimed", claim }),
    event: { type: "respondSucceeded" },
    to: { state: "answered", claim },
    effects: [],
  },
  {
    row: "R7",
    from: req({ state: "claimed", claim }),
    event: { type: "respondFailed" },
    to: { state: "undelivered", claim },
    effects: ["showUndeliveredNotice"],
  },
  {
    row: "R8",
    from: req({ state: "claimed", claim }),
    event: { type: "turnEnded" },
    to: { state: "undelivered", claim },
    effects: [],
  },
  {
    row: "§10.4 open",
    from: req(),
    event: { type: "engineRecovered" },
    to: { state: "expired" },
    effects: ["removeDeskEntry"],
  },
  {
    row: "§10.4 open, for a paid launch that still waits",
    from: req({ kind: "childLaunch" }),
    event: { type: "engineRecovered", launchWaits: true },
    to: { state: "open" },
    effects: [],
  },
  {
    row: "§10.4 claimed",
    from: req({ state: "claimed", claim }),
    event: { type: "engineRecovered" },
    to: { state: "undelivered" },
    effects: [],
  },
];

describe("requests (lifecycle.md §5)", () => {
  it.each(rows)("$row", ({ from, event, to, effects }) => {
    const step = must(reduceRequest(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("R1 opens on a running or stopping turn, flushing text first", () => {
    const base = {
      id: makeId("RequestId", "r1"),
      turnId: makeId("TurnId", "t1"),
      runtimeGeneration: 2,
    };
    const step = must(openRequest({ ...base, kind: "question", turnStatus: "stopping" }));
    expect(step.state.state).toBe("open");
    expect(types(step.effects)).toEqual(["flushText", "addDeskEntry", "notify"]);
    expect(openRequest({ ...base, kind: "question", turnStatus: "completed" }).ok).toBe(false);
  });

  it("R9 routes a sub-agent's request to its parent agent: no Desk entry, no notification", () => {
    const base = {
      id: makeId("RequestId", "r1"),
      turnId: makeId("TurnId", "t1"),
      runtimeGeneration: 2,
    };
    const step = must(
      openRequest({ ...base, kind: "approval", turnStatus: "running", routed: true }),
    );
    expect(step.state.state).toBe("open");
    expect(types(step.effects)).toEqual(["flushText", "routeToParent"]);
  });

  it("R2 denies an unknown kind and shows it (I-R4)", () => {
    const base = {
      id: makeId("RequestId", "r1"),
      turnId: makeId("TurnId", "t1"),
      runtimeGeneration: 2,
    };
    const step = must(openRequest({ ...base, kind: null, turnStatus: "running" }));
    expect(step.state).toMatchObject({ state: "expired", expiredReason: "unsupportedDenied" });
    expect(types(step.effects)).toEqual(["denyToProvider", "showItem"]);
  });

  it.each<[string, RequestState, RequestEvent, string]>([
    [
      "R4 second answer",
      req({ state: "claimed", claim }),
      answerEvent({ by: "phone" }),
      "REQUEST_ALREADY_CLAIMED",
    ],
    [
      "R4 after answered",
      req({ state: "answered", claim }),
      answerEvent(),
      "REQUEST_ALREADY_CLAIMED",
    ],
    ["R4 after expiry", req({ state: "expired" }), answerEvent(), "REQUEST_EXPIRED"],
    ["older generation (I-R3)", req(), answerEvent({ currentGeneration: 3 }), "REQUEST_EXPIRED"],
    ["stale expectRev", req(), answerEvent({ expectRev: 5 }), "REVISION_CONFLICT"],
    ["R6 on open", req(), { type: "respondSucceeded" }, "illegalTransition"],
  ])("rejects %s", (_, from, event, code) => {
    const step = reduceRequest(from, event);
    expect(step.ok ? null : step.rejection.code).toBe(code);
  });

  it("names the winning claim when a second answer loses (R4)", () => {
    const step = reduceRequest(req({ state: "claimed", claim }), answerEvent({ by: "phone" }));
    expect(step.ok ? null : step.rejection.detail).toBe("morgan@2026-12-19T10:00:00Z");
  });
});

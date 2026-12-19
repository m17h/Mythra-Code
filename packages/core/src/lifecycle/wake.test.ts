import { makeId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { must, types } from "./test-support.ts";
import { chooseWakeRoute, planWake, reduceWake, type WakeEvent, type WakeState } from "./wake.ts";

describe("parent wakes (subagents.md §4)", () => {
  const ids = [makeId("ChildTaskId", "a1"), makeId("ChildTaskId", "b2")] as const;
  const wake = (status: WakeState["status"], o: Partial<WakeState> = {}): WakeState => ({
    status,
    generation: 1,
    taskIds: [...ids],
    ...o,
  });

  it("claims every pending task into one wake, and waits while one is open", () => {
    const pending = ids.map((id) => ({ id, wakePolicy: "always" as const }));
    expect(planWake(pending, false, false)).toEqual(ids);
    expect(planWake(pending, true, false)).toBeNull();
    expect(planWake([{ id: ids[0], wakePolicy: "whenIdle" }], false, true)).toBeNull();
  });

  it.each<[string, Parameters<typeof chooseWakeRoute>[0], "always" | "whenIdle", string]>([
    [
      "running, steerable",
      { archived: false, running: true, sessionAlive: true, midTurnSafe: true },
      "always",
      "steer",
    ],
    [
      "running, not steerable",
      { archived: false, running: true, sessionAlive: true, midTurnSafe: false },
      "always",
      "queueHead",
    ],
    [
      "running, a whenIdle task",
      { archived: false, running: true, sessionAlive: true, midTurnSafe: true },
      "whenIdle",
      "queueHead",
    ],
    [
      "idle, session alive",
      { archived: false, running: false, sessionAlive: true, midTurnSafe: true },
      "always",
      "newTurn",
    ],
    [
      "idle, session closed",
      { archived: false, running: false, sessionAlive: false, midTurnSafe: true },
      "always",
      "resumeThenNewTurn",
    ],
    [
      "parent archived",
      { archived: true, running: false, sessionAlive: false, midTurnSafe: true },
      "always",
      "supersede",
    ],
  ])("routes %s → %s", (_, parent, wakePolicy, route) => {
    expect(chooseWakeRoute(parent, [{ id: ids[0], wakePolicy }])).toBe(route);
  });

  it.each<[string, WakeState, WakeEvent, Partial<WakeState>, string[]]>([
    [
      "dispatch by steer",
      wake("planned"),
      { type: "dispatch", route: "steer" },
      { status: "dispatched", via: "steer" },
      ["deliverWake"],
    ],
    [
      "steer mismatch falls back to the queue",
      wake("dispatched", { via: "steer" }),
      { type: "steerRejected" },
      { status: "dispatched", via: "newRun" },
      ["deliverWake"],
    ],
    [
      "accepted",
      wake("dispatched"),
      { type: "accepted" },
      { status: "accepted" },
      ["markTasksDelivered", "replan"],
    ],
    ["held (F14)", wake("planned"), { type: "hold" }, { status: "held" }, ["addDeskEntry"]],
    [
      "acknowledge removes a task",
      wake("planned"),
      { type: "acknowledged", taskId: ids[0] },
      { status: "planned", taskIds: [ids[1]] },
      [],
    ],
    [
      "acknowledge empties → superseded",
      wake("planned", { taskIds: [ids[0]] }),
      { type: "acknowledged", taskId: ids[0] },
      { status: "superseded", taskIds: [] },
      ["replan"],
    ],
    [
      "Deliver",
      wake("held"),
      { type: "deliver", route: "newTurn" },
      { status: "dispatched" },
      ["removeDeskEntry", "deliverWake"],
    ],
    [
      "Dismiss",
      wake("held"),
      { type: "dismiss" },
      { status: "superseded" },
      ["removeDeskEntry", "disposeTasks"],
    ],
    [
      "parent archived",
      wake("planned"),
      { type: "parentArchived" },
      { status: "superseded" },
      ["disposeTasks"],
    ],
    [
      "restart: planned → held",
      wake("planned"),
      { type: "engineRecovered" },
      { status: "held" },
      ["addDeskEntry"],
    ],
    [
      "F15 restart: dispatched → deliveryUnknown",
      wake("dispatched"),
      { type: "engineRecovered" },
      { status: "deliveryUnknown" },
      [],
    ],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceWake(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("never replays a wake whose delivery is unknown", () => {
    expect(reduceWake(wake("deliveryUnknown"), { type: "dispatch", route: "newTurn" }).ok).toBe(
      false,
    );
    expect(reduceWake(wake("deliveryUnknown"), { type: "deliver", route: "newTurn" }).ok).toBe(
      false,
    );
  });
});

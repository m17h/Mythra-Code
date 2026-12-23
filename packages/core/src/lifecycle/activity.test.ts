import { describe, expect, it } from "vitest";
import { type ActivityInput, deriveActivity } from "./activity.ts";

describe("thread activity (lifecycle.md §11)", () => {
  const none: ActivityInput = {
    activeTurn: null,
    openRequest: false,
    childAwaitingLaunchApproval: false,
    threadHold: false,
    headQueueEntryHeld: false,
    liveCheckRun: false,
    activeChildren: false,
  };
  it.each<[Partial<ActivityInput>, string]>([
    [{ activeTurn: "unresolved", openRequest: true }, "unresolved"],
    [{ activeTurn: "running", openRequest: true }, "waitingOnYou"],
    [{ childAwaitingLaunchApproval: true, threadHold: true }, "waitingOnYou"],
    [{ activeTurn: "running", threadHold: true }, "held"],
    [{ headQueueEntryHeld: true }, "held"],
    [{ activeTurn: "stopping" }, "stopping"],
    [{ activeTurn: "running", liveCheckRun: true }, "running"],
    [{ activeTurn: "starting" }, "starting"],
    [{ activeTurn: "queued" }, "queued"],
    [{ liveCheckRun: true, activeChildren: true }, "checking"],
    [{ activeChildren: true }, "waitingChildren"],
    [{}, "idle"],
  ])("%o → %s", (o, want) => {
    expect(deriveActivity({ ...none, ...o })).toBe(want);
  });
});

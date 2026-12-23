import { makeId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { planWake } from "./wake.ts";

describe("parent wakes (subagents.md §4)", () => {
  const ids = [makeId("ChildTaskId", "a1"), makeId("ChildTaskId", "b2")] as const;

  it("claims every pending task into one wake, and waits while one is open", () => {
    const pending = ids.map((id) => ({ id, wakePolicy: "always" as const }));
    expect(planWake(pending, false, false)).toEqual(ids);
    expect(planWake(pending, true, false)).toBeNull();
    expect(planWake([{ id: ids[0], wakePolicy: "whenIdle" }], false, true)).toBeNull();
  });
});

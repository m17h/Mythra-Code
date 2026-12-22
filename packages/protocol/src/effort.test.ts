// The rule every new thread's effort follows (decisions/0017, F14).
import { expect, it } from "vitest";
import { startingEffort } from "./effort.ts";

it("starts on the effort asked for, else the nearest the model has, else the model's own", () => {
  expect(startingEffort("medium", ["low", "medium", "high"])).toBe("medium");
  expect(startingEffort("max", ["low", "medium", "high"])).toBe("high");
  expect(startingEffort("minimal", ["medium", "high"])).toBe("medium");
  // As near on both sides: the lower one, whatever order the provider lists them in.
  expect(startingEffort("medium", ["high", "low"])).toBe("low");
  // No levels, or a level nothing here can be compared with: the model decides.
  expect(startingEffort("medium", [])).toBeNull();
  expect(startingEffort("medium", ["turbo"])).toBeNull();
  expect(startingEffort("turbo", ["low", "high"])).toBeNull();
});

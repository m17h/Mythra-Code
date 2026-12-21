// Plan limits per account (M3.38): a snapshot keys an extra account's window apart from the user's
// own sign-in's, under the id the engine's deltas use, so neither overwrites the other.
import { expect, it } from "vitest";
import { entityIdOf } from "./store.ts";

it("keys an extra account's plan window apart from the user's own, as the engine does", () => {
  expect(entityIdOf("providerLimit", { provider: "claude", window: "5h" })).toBe("claude:5h");
  expect(
    entityIdOf("providerLimit", { provider: "claude", window: "5h", account: "k7q2m9xa" }),
  ).toBe("claude@k7q2m9xa:5h");
});

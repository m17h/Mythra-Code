// The scripted fake provider passes the adapter contract suite: once with steering, and once
// without, so both ways a mid-turn result is delivered (steer, or a send after the turn) run.
import { describe, it } from "vitest";
import { runContractSuite } from "../contract/suite.ts";
import { CONTRACT_SCRIPTS, fakeContractHarness } from "./scenarios.ts";
import type { FakeScript } from "./script.ts";

runContractSuite(fakeContractHarness(), { describe, it });

const withoutSteer = Object.fromEntries(
  Object.entries(CONTRACT_SCRIPTS).map(([k, s]): [string, FakeScript] => [
    k,
    { ...s, caps: { steer: false } },
  ]),
);
runContractSuite(
  { ...fakeContractHarness(withoutSteer), name: "fake without steer" },
  { describe, it },
);

// The Claude adapter passes the provider contract suite through the real Agent SDK, against the
// fake CLI replaying recorded fixtures (plain answer, approval, interrupted tool) and synthetic
// scenarios for the rest.
import { runContractSuite } from "@mythra/provider-kit";
import { describe, it } from "vitest";
import { claudeContractHarness } from "./fake/harness.ts";

runContractSuite(claudeContractHarness(), { describe, it });

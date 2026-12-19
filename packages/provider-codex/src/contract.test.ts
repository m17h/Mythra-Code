// The Codex adapter passes provider-kit's contract suite against a fake app-server that replays
// the recorded fixtures (stream, approval, Stop mid-tool) and hand-written Codex frames for the
// scenarios a cheap recording can't produce.
import { runContractSuite } from "@mythra/provider-kit";
import { afterAll, describe, it } from "vitest";
import { codexContractHarness, FakeCodex } from "./testing/fake-script.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

runContractSuite(codexContractHarness(fake), { describe, it });

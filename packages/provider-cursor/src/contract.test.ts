// The Cursor adapter passes provider-kit's contract suite against a fake `cursor-agent acp` that
// replays the fixtures (stream, approval, Stop mid-tool, usage limit) and hand-written ACP frames
// for the scenarios the fixtures don't cover.
import { runContractSuite } from "@mythra/provider-kit";
import { afterAll, describe, it } from "vitest";
import { cursorContractHarness, FakeCursor } from "./testing/fake-script.ts";

const fake = new FakeCursor();
afterAll(() => fake.cleanup());

runContractSuite(cursorContractHarness(fake), { describe, it });

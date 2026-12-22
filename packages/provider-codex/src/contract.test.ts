// The Codex adapter passes provider-kit's contract suite against a fake app-server that replays
// recordings of the installed Codex, handshake and all: real turns on the user's sign-in, and the
// moments a cheap turn can't show from a loopback (scripts/record-*.ts).
import { runContractSuite } from "@mythra/provider-kit";
import { afterAll, describe, it } from "vitest";
import { codexContractHarness, FakeCodex } from "./testing/fake-script.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

runContractSuite(codexContractHarness(fake), { describe, it });

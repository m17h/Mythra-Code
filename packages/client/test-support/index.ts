// @mythra/client/test-support: an in-memory engine that speaks the client protocol, plus valid
// entity builders. For tests in this package and any other that needs an engine on the wire.
export * from "./builders.ts";
export { FakeEngine } from "./fake-engine.ts";
export { FAKE_CAPABILITIES, FakeRpcError } from "./fake-rpc.ts";
export { connectToFake, waitFor } from "./harness.ts";

// @mythra/client/test-support: an in-memory engine that speaks the client protocol, plus valid
// entity builders. For tests in this package and any other that needs an engine on the wire.
export * from "./builders.ts";
export {
  type CommandContext,
  FakeEngine,
  type FakeEngineOptions,
  type Handler,
} from "./fake-engine.ts";
export { FAKE_CAPABILITIES, FakeRpcError } from "./fake-rpc.ts";
export { type ServerSocket, socketPair } from "./fake-socket.ts";
export { type Change, World } from "./fake-world.ts";
export { connectToFake, type FakeConnection, itemOf, settle, waitFor } from "./harness.ts";

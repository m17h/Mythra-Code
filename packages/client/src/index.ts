// @mythra/client: the engine connection, typed calls, topic subscriptions and the client store,
// shared by the desktop UI and the phone view. Framework-agnostic; React binds to `client.store`
// with useSyncExternalStore.

export { readBlob, readBlobText } from "./blobs.ts";
export type { CallArgs, CallOptions, CallResult } from "./calls.ts";
export {
  type BootstrapOptions,
  type ConnectOptions,
  connect,
  type MythraClient,
} from "./client.ts";
export { CallError } from "./errors.ts";
export { detectTextLinks, type TextLink } from "./links.ts";
export { topicKey } from "./normalize.ts";
export * from "./selectors.ts";
export type { SocketFactory, SocketLike } from "./socket.ts";
export type {
  ClientState,
  EntityOf,
} from "./store.ts";
export type { TopicSubscription } from "./subscriptions.ts";
export { utf8Length, utf8Suffix } from "./utf8.ts";

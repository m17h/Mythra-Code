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
  type TopicParams,
  type TopicParamsMap,
} from "./client.ts";
export type {
  BackoffOptions,
  ConnectionPhase,
  ConnectionStatus,
  HelloAuth,
} from "./connection.ts";
export { CallError, type ClientErrorCode } from "./errors.ts";
export { detectTextLinks, type TextLink } from "./links.ts";
export { topicKey } from "./normalize.ts";
export * from "./selectors.ts";
export { defaultSocketFactory, type SocketFactory, type SocketLike } from "./socket.ts";
export type {
  ClientState,
  EntityOf,
  EntityTables,
  ItemPaging,
  OutputBuffer,
  TopicPhase,
  TopicStatus,
} from "./store.ts";
export { SINGLETON_ID } from "./store.ts";
export type { TopicSubscription } from "./subscriptions.ts";
export { type ClientLogger, type Lenient, UNKNOWN, type Unknown } from "./tolerant.ts";
export { dropUtf8Prefix, utf8Length, utf8Suffix } from "./utf8.ts";

/** Package name; apps/web's skeleton imports it to prove the workspace wiring. */
export const packageName = "@mythra/client";

// Engine bootstrap: singleton lock, state folder, loopback HTTP, engine.json, tickets, shutdown.
// The WebSocket server (M1.5) attaches to `RunningEngine.http.server` and redeems tickets.
export { readEngineJson, removeEngineJsonIfOurs, writeEngineJson } from "./engine-json.ts";
export {
  type Auth,
  createEngineHttpServer,
  type EngineHttpServer,
  type Handler,
  readJson,
  sendJson,
} from "./http.ts";
export { acquireEngineLock, type LockResult } from "./lock.ts";
export { createFileLog, type Log } from "./log.ts";
export { type EnginePaths, enginePaths, resolveHome } from "./paths.ts";
export { type SecureDir, secureDirWith } from "./secure-dir.ts";
export { createShutdown, type Shutdown, type ShutdownHook } from "./shutdown.ts";
export {
  EXIT_LOCKED,
  EXIT_START_FAILED,
  type RunningEngine,
  type StartOptions,
  type StartResult,
  startEngine,
} from "./start.ts";
export { createTicketStore, TICKET_TTL_MS, type TicketStore } from "./tickets.ts";

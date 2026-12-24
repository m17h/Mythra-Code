// Engine bootstrap: singleton lock, state folder, loopback HTTP, engine.json, tickets, shutdown.
// The WebSocket server (M1.5) attaches to `RunningEngine.http.server` and redeems tickets.
export type {
  Auth,
  EngineHttpServer,
  Handler,
} from "./http.ts";
export { createFileLog, type Log } from "./log.ts";
export { useLoginEnv } from "./login-env.ts";
export { type EnginePaths, enginePaths, resolveHome } from "./paths.ts";
export { type SecureDir, secureDirWith } from "./secure-dir.ts";
export { createShutdown, type Shutdown } from "./shutdown.ts";
export {
  EXIT_LOCKED,
  EXIT_START_FAILED,
  type RunningEngine,
  startEngine,
} from "./start.ts";

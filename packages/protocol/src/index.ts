// @mythra/protocol: the wire contract between the engine and every client (docs/spec/protocol.md).

/** Package name; the skeleton packages import it to prove the workspace wiring. */
export const packageName = "@mythra/protocol";
export * from "./disk.ts";
export * from "./downgrade/index.ts";
export * from "./effort.ts";
export * from "./entities/index.ts";
export * from "./errors.ts";
export * from "./github-name.ts";
export * from "./http.ts";
export * from "./ids.ts";
export { ProjectConfigFile } from "./methods/agent-config.ts";
export * from "./methods/cleanup.ts";
export type {
  CommandSpec,
  ExpectRev,
  MethodSpec,
  QuerySpec,
  StreamSpec,
} from "./methods/define.ts";
export { DISK_CLEAN_MAX } from "./methods/disk.ts";
export { ProjectGitHub } from "./methods/projects.ts";
export { ThreadCheckoutChoice } from "./methods/threads.ts";
export * from "./models.ts";
export * from "./primitives.ts";
export * from "./registry.ts";
export * from "./rpc.ts";
export * from "./shell.ts";
export * from "./subscriptions.ts";
export * from "./topics.ts";
export * from "./verdicts.ts";
export * from "./version.ts";

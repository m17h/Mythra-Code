// @mythra/relay: Agent Relay detection plus skills and instructions resolution (PLAN.md section 3).
// Read-only: it never writes to the Relay library, Relay's files or any skill folder.

export { BUILTIN_SKILL, detectRelay } from "./detect.ts";
export type { Provider, RelayEnv } from "./env.ts";
export { PROVIDERS, relayConfigDir } from "./env.ts";
export type { InstructionSource } from "./instructions.ts";
export { resolveInstructions } from "./instructions.ts";
export { isWithin, sameName, samePath } from "./paths.ts";
export type { SeenSkill, WhatThisAgentSees } from "./sees.ts";
export { buildWhatThisAgentSees } from "./sees.ts";
export type { SkillRootKind } from "./skills.ts";
export type { Runner, SyncReport } from "./sync.ts";
export { syncNow } from "./sync.ts";
export type { RelayWatcher } from "./watch.ts";
export { onRelayChange } from "./watch.ts";

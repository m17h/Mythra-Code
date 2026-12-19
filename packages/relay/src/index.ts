// @mythra/relay: Agent Relay detection plus skills and instructions resolution (PLAN.md section 3).
// Read-only: it never writes to the Relay library, Relay's files or any skill folder.
export const packageName = "@mythra/relay";

export type {
  Invocation,
  LibraryOptions,
  LinkRecord,
  ManualMode,
  RelayAgentSettings,
  RelayConfig,
  RelayLibrary,
} from "./config.ts";
export { readRelayConfig, readRelayLibrary, relaySettingsChanges } from "./config.ts";
export type { DeployedSkill, DeploymentStatus, HelperRoot, RelayDetection } from "./detect.ts";
export { BUILTIN_MARKER, BUILTIN_SKILL, detectRelay } from "./detect.ts";
export type { Provider, RelayEnv } from "./env.ts";
export { defaultRelayEnv, PROVIDERS, relayConfigDir } from "./env.ts";
export type {
  InstructionLayer,
  InstructionSource,
  InstructionsResolution,
  ResolveInstructionsOptions,
} from "./instructions.ts";
export { INJECT_FILE_CAP, INJECT_TOTAL_CAP, resolveInstructions } from "./instructions.ts";
export type { ProblemKind, ScanProblem } from "./scan.ts";
export type { SeenSkill, SkillLoad, WhatThisAgentSees } from "./sees.ts";
export { buildWhatThisAgentSees } from "./sees.ts";
export type {
  RelayOrigin,
  ResolvedSkill,
  ResolveSkillsOptions,
  SkillIndexEntry,
  SkillLocation,
  SkillResolution,
  SkillRoot,
  SkillRootKind,
} from "./skills.ts";
export { resolveSkills, skillsIndexFor } from "./skills.ts";
export type { Runner, RunResult, SyncReport } from "./sync.ts";
export { SYNC_TIMEOUT_MS, syncNow } from "./sync.ts";
export type { RelayChange, RelayWatcher, RelayWatchOptions } from "./watch.ts";
export { onRelayChange } from "./watch.ts";

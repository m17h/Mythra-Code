// @mythra/project-config: a project's agent setup (PLAN.md M3.17, M3.18).
// - Instructions: the layered view of AGENTS.md / CLAUDE.md (global layers come from @mythra/relay,
//   read-only), safe edits, and linking CLAUDE.md to AGENTS.md.
// - Agent configuration: `.mythra/project.json`, built-in presets, and the merge with provenance.
// A library the engine calls; it keeps no state and never runs a provider.
export const packageName = "@mythra/project-config";

export { ownAccessAfter } from "./access.ts";
export type {
  ConfigPatch,
  ConfigUpdateResult,
  JsonObject,
  Migration,
  ProjectConfigRead,
  SectionProblem,
} from "./config-file.ts";
export {
  applyPatch,
  MIGRATIONS,
  migrateConfig,
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_VERSION,
  readProjectConfig,
  updateProjectConfig,
} from "./config-file.ts";
export type { DiscoverOptions } from "./instructions.ts";
export {
  CODEX_PROJECT_DOC_CAP,
  discoverInstructions,
  leadsOutside,
  readInstructionFile,
  writeInstructionFile,
} from "./instructions.ts";
export { ownLimitsAfter } from "./limits.ts";
export type { ResolveInput } from "./resolve.ts";
export { BUILTIN_DEFAULTS, BUILTIN_PRESETS, resolveAgentConfig } from "./resolve.ts";
export type { LinkOptions, LinkResolution, LinkResult, SyncFiles } from "./sync.ts";
export { claudeImports, linkInstructions, readSyncFiles } from "./sync.ts";
export type { Eol, TextFile, WriteResult } from "./textfile.ts";
export { revisionOf, TEXT_FILE_CAP } from "./textfile.ts";

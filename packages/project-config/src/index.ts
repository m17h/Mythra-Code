// @mythra/project-config: a project's agent setup (PLAN.md M3.17, M3.18).
// - Instructions: the layered view of AGENTS.md / CLAUDE.md (global layers come from @mythra/relay,
//   read-only), safe edits, and linking CLAUDE.md to AGENTS.md.

export { ownAccessAfter } from "./access.ts";
export {
  readProjectConfig,
  updateProjectConfig,
} from "./config-file.ts";
export {
  discoverInstructions,
  leadsOutside,
  readInstructionFile,
  writeInstructionFile,
} from "./instructions.ts";
export { ownLimitsAfter } from "./limits.ts";
export { BUILTIN_DEFAULTS, BUILTIN_PRESETS, resolveAgentConfig } from "./resolve.ts";
export { linkInstructions } from "./sync.ts";
export type { WriteResult } from "./textfile.ts";

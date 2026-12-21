// @mythra/exec: Run sessions, the optional terminal, link detection and the checks runner.
// A library: it imports @mythra/git and @mythra/protocol only, and every process it starts goes
// through an injected `Spawner` (the engine passes the `mythra-spawn` Job Object wrapper).

export { type StrippedText, stripAnsi } from "./ansi.ts";
export {
  type CheckInputs,
  COMMAND_KEY,
  computeInputHashes,
  type InputCheck,
  reachableScripts,
  referencedScripts,
  verifyInputHashes,
} from "./checks/definition.ts";
export { checkFreshness, type FreshnessNow, type FreshnessResult } from "./checks/freshness.ts";
export type { CheckRunOutcome } from "./checks/line.ts";
export {
  editedScripts,
  MAX_PIN_BYTES,
  type Pin,
  type PinnedCommand,
  type ReadFiles,
  scriptPins,
} from "./checks/pins.ts";
export {
  type ReproductionRecord,
  type ReproductionRequest,
  runReproduction,
} from "./checks/reproduce.ts";
export {
  type CheckRunRecord,
  type CheckRunRequest,
  runCheck,
} from "./checks/runner.ts";
export {
  type CheckSuggestion,
  detectPackageManager,
  type PackageManager,
  scriptCommand,
  suggestChecks,
} from "./checks/suggest.ts";
export { type ProbeOptions, probeEnv, probeToolchain, toolsFor } from "./checks/toolchain.ts";
export {
  detectLinks,
  type LinkContext,
  LinkDetector,
  type LinkDetectorOptions,
  type LinkSpan,
} from "./links.ts";
export { OutputBuffer, type OutputBufferOptions } from "./output.ts";
export {
  type RunEvent,
  RunSessionManager,
  type RunSessionManagerOptions,
  type RunState,
  type RunStatus,
  type StartRunOptions,
} from "./run-session.ts";
export {
  type CommandSpec,
  createJobSpawner,
  createNodeSpawner,
  type Env,
  type ExitInfo,
  type JobSpawnerOptions,
  resolveCommand,
  type SpawnedProcess,
  type Spawner,
  type SpawnRequest,
} from "./spawner.ts";
export {
  defaultShell,
  loadNodePty,
  type OpenTerminalOptions,
  type PtyLoader,
  type PtyModule,
  type PtyProcess,
  type TerminalEvent,
  TerminalManager,
  type TerminalManagerOptions,
  type TerminalState,
  type TerminalStatus,
  TerminalUnavailableError,
} from "./terminal.ts";

// @mythra/exec: Run sessions, the optional terminal, link detection and the checks runner.
// A library: it imports @mythra/git and @mythra/protocol only, and every process it starts goes
// through an injected `Spawner` (the engine passes the `mythra-spawn` Job Object wrapper).

export { stripAnsi } from "./ansi.ts";
export { computeInputHashes } from "./checks/definition.ts";
export {
  editedScripts,
  MAX_PIN_BYTES,
  type Pin,
  type ReadFiles,
  scriptPins,
} from "./checks/pins.ts";
export {
  type ReproductionRecord,
  runReproduction,
} from "./checks/reproduce.ts";
export { runCheck } from "./checks/runner.ts";
export {
  detectPackageManager,
  inputsFor,
  scriptCommand,
  suggestChecks,
} from "./checks/suggest.ts";
export { HiddenTerminals } from "./hidden-terminal.ts";
export type { PtyLoader } from "./node-pty.ts";
export { OutputBuffer } from "./output.ts";
export {
  RunSessionManager,
  type RunState,
} from "./run-session.ts";
export {
  createJobSpawner,
  createNodeSpawner,
  type Env,
  type ExitInfo,
  type Spawner,
} from "./spawner.ts";
export {
  type TerminalEvent,
  TerminalManager,
  TerminalUnavailableError,
} from "./terminal.ts";

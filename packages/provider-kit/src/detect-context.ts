// What an adapter is given to look at its provider, and to sign the user in: the environment and the
// ways to run its program. The account it's for is in the environment (accounts.ts).
import type { BillingChoice } from "@mythra/protocol";
import type { OpenHiddenTerminal } from "./hidden-terminal.ts";
import type { ProcessLauncher } from "./process/spawn.ts";

export interface DetectContext {
  /** The engine's environment; adapters read it, never mutate it. */
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  homeDir: string;
  launcher: ProcessLauncher;
  /** Opens a terminal nobody sees. Absent: this engine has none. */
  terminal?: OpenHiddenTerminal;
  signal?: AbortSignal;
  /**
   * The user's billing choice for this provider (settings), when it offers one (`billingOptions`).
   * Absent: the user's sign-in. Never inferred from the environment.
   */
  billing?: BillingChoice;
  /**
   * How long the program may take to answer `--version`, when the adapter's own limit is too short:
   * the first start after an update waits for the virus scanner. quirk: PLATFORM-049
   */
  startMs?: number;
}

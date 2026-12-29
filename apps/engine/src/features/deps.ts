// What the engine's features are made with (`createFeaturePorts`). Whatever reaches the network, the
// keychain or the user's own programs is given here, so tests leave it out.
import type { Env, Spawner } from "@mythra/exec";
import type { Git } from "@mythra/git";
import type { PricingTable } from "@mythra/usage";
import type { SignInOptions } from "./account-signin.ts";
import type { GitHubDeps } from "./github.ts";
import type { Launcher } from "./host-open.ts";
import type { ProgramUpdatesDeps } from "./program-updates.ts";
import type { ProviderKeysDeps } from "./provider-keys.ts";
import type { RelayFeatureOptions } from "./relay.ts";
import type { TerminalOptions } from "./terminal.ts";
import type { UsageHistoryOptions } from "./usage-history.ts";
import type { VoiceDeps } from "./voice.ts";

export interface FeatureDeps {
  /** The engine's data folder; output spill files go under `outputs/`. */
  dataDir: string;
  /** Starts Run commands. The app passes mythra-spawn's Job Object spawner (Stop kills the tree). */
  spawner: Spawner;
  /** The base environment for Run commands and terminals (default: the engine's own). */
  env?: Env | undefined;
  /** How long Stop waits after a polite stop before it kills the tree. */
  stopGraceMs?: number | undefined;
  terminal?: TerminalOptions | undefined;
  /** The app passes `keyringBackend()`; tests `memoryBackend()`. */
  voice: VoiceDeps;
  /** The keys Claude and Codex can bill, one keychain entry each (none: no key commands for them). */
  providerKeys?: ProviderKeysDeps | undefined;
  /** Mythra's sign-in to GitHub (decisions/0017). Off when absent, so tests never reach GitHub. */
  github?: GitHubDeps | undefined;
  /**
   * Updating Claude Code and Codex (Settings › Updates). Off when absent, so tests never look at
   * the installed ones or ask the network.
   */
  programUpdates?: ProgramUpdatesDeps | undefined;
  relay?: Omit<RelayFeatureOptions, "disabledSkills"> | undefined;
  /** The user's time zone for daily and monthly budgets (default: the system's). */
  timeZone?: string | undefined;
  /** Prices for cost estimates, limits and title models (default: the bundled table). */
  pricing?: (() => PricingTable) | undefined;
  /** Git for check runs' snapshots and second opinions (default: the `git` on PATH). */
  git?: Git | undefined;
  /** The Find run command's model turn time limit (default 90 s). */
  findTimeoutMs?: number | undefined;
  /** A worktree setup command's time limit (default 15 minutes). */
  worktreeSetupTimeoutMs?: number | undefined;
  /** Where second opinions read their copies (default: beside `dataDir`, never inside it). */
  reviewsDir?: string | undefined;
  /** A generated title call's time limit (default 30 s). */
  titleTimeoutMs?: number | undefined;
  /** Starts the browser or editor for `host.open*` (default: a detached child, no shell). */
  launcher?: Launcher | undefined;
  /**
   * The usage history (decisions/0012): reads the provider programs' own logs. Off when absent,
   * so tests never read the real ones; the app and `pnpm dev:ui --real-usage` turn it on.
   */
  usageHistory?: UsageHistoryOptions | undefined;
  /** Signing in to a provider (M3.38, U2): compose's `providersChanged`. */
  accounts?:
    | (Pick<SignInOptions, "changed"> & Partial<Pick<SignInOptions, "launcher">>)
    | undefined;
}

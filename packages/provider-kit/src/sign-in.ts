// Signing in to a provider again from Mythra (U2): the provider's own subscription sign-in, for the
// user's own sign-in and for an extra account alike. The context says which one: its environment is
// the one that sign-in's sessions run in, so the new sign-in lands where they read it. Never an
// API-key login, and never a logout. Cancelling one leaves the sign-in that was there as it was: an
// adapter whose provider would clear it first needs another way (CODEX-084).
import type { DetectContext } from "./detect-context.ts";

/** The provider's own login command, run in a terminal the user can open. It opens the browser. */
export interface TerminalSignIn {
  kind: "terminal";
  file: string;
  args: string[];
  /** The whole environment of the command, already built. */
  env: Record<string, string>;
  /** What it has printed (no colours) says it can't go on without the user. */
  needsUser?(output: string): boolean;
  /** Why it failed, from what it printed, when the text says. */
  explain?(output: string): string | null;
}

/** A sign-in the adapter runs itself, with a page the engine opens in the user's browser. */
export interface BrowserSignIn {
  kind: "browser";
  /** Resolves once it's over. An aborted `signal` ends it, and changes nothing. */
  run(o: {
    signal: AbortSignal;
    /** The page to sign in on. */
    onUrl(url: string): void;
  }): Promise<{ ok: true } | { ok: false; problem: string }>;
}

export type SignIn = TerminalSignIn | BrowserSignIn;

export interface SignInSupport {
  /** Works out how to sign in. Starts nothing the user would see. */
  prepare(ctx: DetectContext): Promise<SignIn>;
  /**
   * A sign-in just finished: nothing that starts from here on may use the one before. Work already
   * running is left to finish.
   */
  renewed?(ctx: DetectContext): Promise<void>;
}

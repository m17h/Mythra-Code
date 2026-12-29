// More than one sign-in per provider (decisions/0013, PLAN.md M3.38). The user's own sign-in
// (`~/.claude`, `~/.codex`) is always the first account, `main`: Mythra never signs it out, and signs
// it in again only when the user asks. Each extra account is the provider's own sign-in in a folder
// only Mythra uses.
// Accounts are never switched automatically: a thread moves to another account only when the user
// asks (`thread.continueOnAccount`). `ProviderAccount` (what detection found) is in engine.ts.
import { z } from "zod";
import { OutputId, TerminalId } from "../ids.ts";
import { Iso } from "../primitives.ts";

/** The user's own sign-in. Always present, never removed. */
export const MAIN_ACCOUNT = "main";

/** `main`, or the short id of an extra account (it names the account's folder). */
export const AccountId = z.string().regex(/^[a-z0-9]{1,32}$/);
export type AccountId = z.infer<typeof AccountId>;

export const AccountName = z.string().trim().min(1).max(40);

/** An extra account as Settings keeps it (`settings.providers.<id>.accounts`). */
export const AccountRecord = z.object({ id: AccountId, name: AccountName });
export type AccountRecord = z.infer<typeof AccountRecord>;

/**
 * A sign-in the user started (`accounts.signIn`), from their click until they close it
 * (`accounts.cancelSignIn`). The engine keeps it in memory: a restart forgets it.
 */
export const SignInRun = z.object({
  id: TerminalId,
  accountId: AccountId,
  /**
   * `starting`: the provider's login is starting. `browser`: the user signs in there. `checking`: the
   * login finished, and the engine looks at what it left. `done`: signed in, by a detection made
   * after the login finished. `failed`: it didn't go through, and `problem` says why.
   */
  state: z.enum(["starting", "browser", "checking", "done", "failed"]),
  startedAt: Iso,
  /** Once it's `done` or `failed`. */
  endedAt: Iso.optional(),
  /** Who is signed in now, as the provider says it (an address, or the plan). With `done`. */
  who: z.string().optional(),
  problem: z.string().optional(),
  /**
   * The provider's login runs in a terminal: its text, on the `output` topic. `terminal.input` and
   * `terminal.resize` take the run's `id`.
   */
  outputId: OutputId.optional(),
  /** The page to sign in on, for a login without a terminal. */
  url: z.string().optional(),
  /** It can't go on by itself: no browser opened, or it asks for something. */
  needsUser: z.boolean().optional(),
});
export type SignInRun = z.infer<typeof SignInRun>;

/**
 * How a thread's conversation reaches another account when the user moves it there (M3.38).
 * `transcript`: the provider's own session file is copied into the other account's folder and
 * resumed. `briefing`: the provider can't carry a session between sign-ins, so the new session
 * starts from Hand off's briefing (M3.7). Either way the prompt cache starts over.
 */
export const AccountCarry = z.object({
  from: AccountId,
  to: AccountId,
  via: z.enum(["transcript", "briefing"]),
  /** The briefing the new session starts from (also the fallback when a transcript won't resume). */
  briefing: z.string(),
});
export type AccountCarry = z.infer<typeof AccountCarry>;

// More than one sign-in per provider (decisions/0013, PLAN.md M3.38). The user's own sign-in
// (`~/.claude`, `~/.codex`) is always the first account, `main`, and Mythra never changes it or
// signs it out. Each extra account is the provider's own sign-in in a folder only Mythra uses.
// Accounts are never switched automatically: a thread moves to another account only when the user
// asks (`thread.continueOnAccount`). `ProviderAccount` (what detection found) is in engine.ts.
import { z } from "zod";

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

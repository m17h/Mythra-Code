// More than one Claude and Codex sign-in (M3.38, decisions/0013): add, name, remove and sign in
// extra accounts, choose the default, and move a thread to another account when the user asks.
// Nothing here switches an account by itself.
import { z } from "zod";
import { AccountId, AccountName } from "../entities/accounts.ts";
import { TerminalId, ThreadId, TurnId } from "../ids.ts";
import { Empty, ProviderId } from "../primitives.ts";
import { command, none, req } from "./define.ts";

const Dimension = z.int().min(1).max(10_000);

export const accountCommands = {
  /**
   * Adds an extra account: an empty folder only Mythra uses, with the user's settings shared into
   * it read-only and no sign-in yet. INVALID_PARAMS for a provider that has no accounts.
   */
  "accounts.add": command(
    "host",
    req("settings"),
    z.object({ provider: ProviderId, name: AccountName }),
    z.object({ accountId: AccountId }),
  ),
  /** Renames any account, the user's own sign-in included. */
  "accounts.rename": command(
    "host",
    req("settings"),
    z.object({ provider: ProviderId, accountId: AccountId, name: AccountName }),
    Empty,
  ),
  /** The account new threads of this provider use. Threads already made keep theirs. */
  "accounts.setDefault": command(
    "host",
    req("settings"),
    z.object({ provider: ProviderId, accountId: AccountId }),
    Empty,
  ),
  /**
   * Removes an extra account and deletes its folder, and nothing else: never the user's own sign-in
   * (INVALID_PARAMS), never a folder it links to. INVALID_STATE while a session runs on it.
   */
  "accounts.remove": command(
    "host",
    req("settings"),
    z.object({ provider: ProviderId, accountId: AccountId }),
    Empty,
  ),
  /**
   * Starts the provider's own subscription sign-in for one of its accounts, the user's own (`main`)
   * included, also while it's signed in. For a provider with `capabilities.signIn`. It opens the
   * user's browser; how it goes is `ProviderInfo.signIns`. Mythra never sees a password, never offers
   * an API-key login here and never changes who pays. One at a time per provider: another one that
   * still waits is cancelled. `cols` and `rows` size the terminal, for a login that runs in one.
   */
  "accounts.signIn": command(
    "host",
    none,
    z.object({ provider: ProviderId, accountId: AccountId, cols: Dimension, rows: Dimension }),
    z.object({ signInId: TerminalId }),
  ),
  /**
   * Cancels a sign-in that waits for the user, which leaves the sign-in there was as it is, or
   * closes one that failed. One that's done, or already being checked, isn't touched.
   */
  "accounts.cancelSignIn": command("host", none, z.object({ signInId: TerminalId }), Empty),
  /**
   * The user moves an idle thread to another sign-in of its provider (decisions/0013): never
   * automatic. Its conversation goes along (`Thread.carry`), and with `continue` a turn asks the
   * agent to pick up where it stopped. INVALID_STATE when that account isn't signed in, bills a
   * key, or is at its plan limit.
   */
  "thread.continueOnAccount": command(
    "send",
    req("thread"),
    z.object({ threadId: ThreadId, accountId: AccountId, continue: z.boolean() }),
    z.object({ turnId: TurnId.nullable() }),
  ),
} as const;

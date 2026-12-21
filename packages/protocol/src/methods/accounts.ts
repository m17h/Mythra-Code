// More than one Claude and Codex sign-in (M3.38, decisions/0013): add, name, remove and sign in
// extra accounts, choose the default, and move a thread to another account when the user asks.
// Nothing here switches an account by itself.
import { z } from "zod";
import { AccountId, AccountName } from "../entities/accounts.ts";
import { OutputId, TerminalId, ThreadId, TurnId } from "../ids.ts";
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
   * Starts the provider's own sign-in for an extra account in a terminal (`terminal.input`,
   * `terminal.resize`, `terminal.close` drive it; its text is on the `output` topic). Mythra never
   * sees a password and never offers an API-key login here. The account is detected again when
   * the sign-in exits.
   */
  "accounts.signIn": command(
    "host",
    none,
    z.object({ provider: ProviderId, accountId: AccountId, cols: Dimension, rows: Dimension }),
    z.object({ terminalId: TerminalId, outputId: OutputId }),
  ),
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

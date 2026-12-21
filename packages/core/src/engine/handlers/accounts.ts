// Accounts in Settings (M3.38, decisions/0013): add, rename, choose the default, remove. The list
// lives in settings (`settings.providers.<id>.accounts`); the folders are the provider port's. The
// user's own sign-in is always there and is never removed, and removing an extra account deletes
// its folder and nothing else.
import { createHash } from "node:crypto";
import {
  type AccountRecord,
  MAIN_ACCOUNT,
  type ProviderId,
  type Settings,
  type ThreadId,
} from "@mythra/protocol";
import { publishProviders } from "../billing-choice.ts";
import type { EngineCore } from "../core.ts";
import { checkRev, EngineError, invalidState } from "../errors.ts";
import { accountLists } from "../provider-accounts.ts";
import { loadSettings, parseDocs } from "../rows.ts";
import { putSettings, type Tx } from "../tx.ts";
import { continueOnAccount } from "./account-move.ts";
import { type HandlerCtx, type HandlerTable, onGlobal } from "./context.ts";

/** Enough for "Work", "Personal" and a spare; each one is a signed-in provider process. */
export const MAX_EXTRA_ACCOUNTS = 8;

type ProviderSettings = NonNullable<Settings["providers"][ProviderId]>;

function port(ctx: HandlerCtx, provider: ProviderId) {
  const p = ctx.core.ports.providers.accounts;
  if (!p?.supports(provider)) {
    throw new EngineError("INVALID_PARAMS", "This provider runs one sign-in only.");
  }
  return p;
}

function withProvider(
  s: Settings,
  provider: ProviderId,
  fn: (p: ProviderSettings) => ProviderSettings,
): Settings {
  const cur = s.providers[provider] ?? { isolated: false };
  return { ...s, providers: { ...s.providers, [provider]: fn(cur) } };
}

function records(s: Settings, provider: ProviderId): AccountRecord[] {
  return s.providers[provider]?.accounts ?? [];
}

function requireAccount(s: Settings, provider: ProviderId, id: string): void {
  if (id !== MAIN_ACCOUNT && !records(s, provider).some((a) => a.id === id)) {
    throw new EngineError("NOT_FOUND", "That account isn't there any more.");
  }
}

function refuseDuplicate(s: Settings, provider: ProviderId, name: string, except?: string) {
  const main = s.providers[provider]?.mainAccountName ?? "Main";
  const taken = [
    ...(except === MAIN_ACCOUNT ? [] : [main]),
    ...records(s, provider)
      .filter((a) => a.id !== except)
      .map((a) => a.name),
  ];
  if (taken.some((n) => n.toLowerCase() === name.toLowerCase())) {
    throw new EngineError("INVALID_PARAMS", `There's already an account called ${name}.`);
  }
}

/** After commit: the port learns the list, the providers topic shows it, an account is detected. */
function applied(core: EngineCore, tx: Tx, next: Settings, provider: ProviderId, detect?: string) {
  tx.afterCommit(() => {
    core.ports.providers.accounts?.set(accountLists(next));
    void (async () => {
      if (detect) await core.ports.providers.accounts?.refresh(provider, detect);
      await publishProviders(core);
    })().catch((err) => core.log("accounts: publishing a change failed", err));
  });
}

/** A turn running on the account would lose its process with the folder. */
async function refuseBusy(core: EngineCore, provider: ProviderId, id: string): Promise<void> {
  const rows = await core.store.all<{ doc: string }>(
    "SELECT doc FROM turns WHERE status IN ('starting', 'running', 'stopping')",
  );
  const busy = parseDocs<{ threadId: ThreadId; binding: { provider: string; account?: string } }>(
    rows,
  ).some((t) => t.binding.provider === provider && t.binding.account === id);
  if (busy) throw invalidState("busy", "A turn is running on this account. Stop it first.");
}

export const accountHandlers: HandlerTable = {
  "accounts.add": (ctx, a: { provider: ProviderId; name: string }) =>
    onGlobal(ctx, async (tx, at) => {
      const accounts = port(ctx, a.provider);
      const { settings, stored } = await loadSettings(ctx.core.store, ctx.core.worktreeRoots);
      checkRev(settings.rev, ctx.expectRev);
      const list = records(settings, a.provider);
      if (list.length >= MAX_EXTRA_ACCOUNTS) {
        throw invalidState("full", `Mythra keeps up to ${MAX_EXTRA_ACCOUNTS} extra accounts.`);
      }
      const name = a.name.trim();
      refuseDuplicate(settings, a.provider, name);
      // From the command id, so a retried command names the same folder.
      const id = createHash("sha256").update(ctx.cmd.id).digest("hex").slice(0, 10);
      accounts.prepare(a.provider, id);
      const next = putSettings(
        tx,
        withProvider(settings, a.provider, (p) => ({ ...p, accounts: [...list, { id, name }] })),
        stored,
        ctx.core.hostId,
        at,
      );
      tx.result = { accountId: id };
      applied(ctx.core, tx, next, a.provider, id);
    }),

  "accounts.rename": (ctx, a: { provider: ProviderId; accountId: string; name: string }) =>
    onGlobal(ctx, async (tx, at) => {
      port(ctx, a.provider);
      const { settings, stored } = await loadSettings(ctx.core.store, ctx.core.worktreeRoots);
      checkRev(settings.rev, ctx.expectRev);
      requireAccount(settings, a.provider, a.accountId);
      const name = a.name.trim();
      refuseDuplicate(settings, a.provider, name, a.accountId);
      const renamed = withProvider(settings, a.provider, (p) =>
        a.accountId === MAIN_ACCOUNT
          ? { ...p, mainAccountName: name }
          : {
              ...p,
              accounts: (p.accounts ?? []).map((x) => (x.id === a.accountId ? { ...x, name } : x)),
            },
      );
      const next = putSettings(tx, renamed, stored, ctx.core.hostId, at);
      applied(ctx.core, tx, next, a.provider);
    }),

  "accounts.setDefault": (ctx, a: { provider: ProviderId; accountId: string }) =>
    onGlobal(ctx, async (tx, at) => {
      port(ctx, a.provider);
      const { settings, stored } = await loadSettings(ctx.core.store, ctx.core.worktreeRoots);
      checkRev(settings.rev, ctx.expectRev);
      requireAccount(settings, a.provider, a.accountId);
      const chosen = withProvider(settings, a.provider, ({ defaultAccount: _d, ...p }) =>
        a.accountId === MAIN_ACCOUNT ? p : { ...p, defaultAccount: a.accountId },
      );
      const next = putSettings(tx, chosen, stored, ctx.core.hostId, at);
      applied(ctx.core, tx, next, a.provider);
    }),

  "accounts.remove": (ctx, a: { provider: ProviderId; accountId: string }) =>
    onGlobal(ctx, async (tx, at) => {
      const accounts = port(ctx, a.provider);
      if (a.accountId === MAIN_ACCOUNT) {
        throw new EngineError("INVALID_PARAMS", "Your own sign-in stays; Mythra never removes it.");
      }
      const { settings, stored } = await loadSettings(ctx.core.store, ctx.core.worktreeRoots);
      checkRev(settings.rev, ctx.expectRev);
      requireAccount(settings, a.provider, a.accountId);
      await refuseBusy(ctx.core, a.provider, a.accountId);
      const removed = withProvider(settings, a.provider, ({ defaultAccount, ...p }) => ({
        ...p,
        ...(defaultAccount && defaultAccount !== a.accountId ? { defaultAccount } : {}),
        accounts: (p.accounts ?? []).filter((x) => x.id !== a.accountId),
      }));
      const next = putSettings(tx, removed, stored, ctx.core.hostId, at);
      const core = ctx.core;
      tx.afterCommit(() => {
        accounts.set(accountLists(next));
        void accounts
          .remove(a.provider, a.accountId)
          .catch((err) => core.log("accounts: deleting a removed account's folder failed", err))
          .then(() => publishProviders(core))
          .catch((err) => core.log("accounts: publishing a removal failed", err));
      });
    }),

  "thread.continueOnAccount": (
    ctx,
    a: { threadId: string; accountId: string; continue: boolean },
  ) => continueOnAccount(ctx, a),
};

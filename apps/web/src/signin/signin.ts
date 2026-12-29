// Signing in to a provider from anywhere in the app (U2): Settings, the first-run setup, a turn the
// provider refused, the composer. `useSignIn` is the button's side of it. The click starts it
// (`accounts.signIn`) and one dialog shows how it goes (SignInHost); nothing else ever starts one.
import type { EntityOf, MythraClient } from "@mythra/client";
import { MAIN } from "../composer/accounts.ts";
import { providerName } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { newValue } from "../data/value.ts";
import { callFailure } from "../settings/data.ts";

export type Provider = EntityOf<"provider">;
export type SignInRun = NonNullable<Provider["signIns"]>[number];

/** The sign-in the dialog is about. */
export interface Asked {
  provider: Provider["id"];
  accountId: string;
  /** The engine's id for it, once it answered. */
  runId?: string;
  /** It didn't even start, and why. */
  refused?: string;
}

export const asked = newValue<Asked | null>(null);

export function begin(client: MythraClient, provider: Provider["id"], accountId: string): void {
  if (provider === "unknown") return;
  const mine: Asked = { provider, accountId };
  asked.set(mine);
  client.call("accounts.signIn", { provider, accountId, cols: 80, rows: 16 }).then(
    ({ result }) => {
      // Closed before the engine answered: nobody waits for it.
      if (asked.get() !== mine) return cancel(client, result.signInId);
      asked.set({ ...mine, runId: result.signInId });
    },
    (err) => asked.get() === mine && asked.set({ ...mine, refused: callFailure(err) }),
  );
}

/** Ends one that waits, or puts away one that failed. The engine leaves any other alone. */
export function cancel(client: MythraClient, signInId: string): void {
  void client.call("accounts.cancelSignIn", { signInId: signInId as never }).catch(() => {});
}

/** Whether this provider can be signed in from here, and the click that does it. */
export function useSignIn(provider: Provider | undefined) {
  const client = useClient();
  const allowed = useCanCall("accounts.signIn");
  return {
    offered: provider?.capabilities.signIn === true,
    allowed,
    signIn: (accountId: string = MAIN) => {
      if (provider) begin(client, provider.id, accountId);
    },
  };
}

/** An account's last sign-in from here, if there was one since the engine started. */
export const lastRun = (p: Provider | undefined, accountId: string): SignInRun | undefined =>
  p?.signIns?.find((r) => r.accountId === accountId);

/** Who an account is signed in as, in the provider's words; undefined when it isn't, or a key pays. */
export function signedInAs(p: Provider, accountId: string): string | undefined {
  const a = p.accounts?.find((x) => x.id === accountId) ?? p;
  if (a.status !== "ready" || a.auth.billing === "apiKey") return undefined;
  return ("email" in a && a.email) || a.auth.label || undefined;
}

export const isSignedOut = (p: Provider, accountId: string): boolean =>
  (p.accounts?.find((x) => x.id === accountId) ?? p).status === "signedOut";

/** "Claude Code", or "Claude Code (Work)" when it has more than one account. */
export function signInName(p: Provider, accountId: string): string {
  const account = (p.accounts?.length ?? 0) > 1 && p.accounts?.find((a) => a.id === accountId);
  return account ? `${providerName(p)} (${account.name})` : providerName(p);
}

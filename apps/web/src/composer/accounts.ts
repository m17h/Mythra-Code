// Which of a provider's sign-ins a thread is on, and which it could continue on (M3.38,
// decisions/0013). Read from what the engine reports: `ProviderInfo.accounts` and the plan limits on
// the usage topic. An offer is only ever a button the user clicks; nothing here switches anything.
import type { EntityOf } from "@mythra/client";

type Provider = EntityOf<"provider">;
export type Account = NonNullable<Provider["accounts"]>[number];
/** A plan-limit window as the usage topic has it (`providerLimit`). */
interface Limit {
  readonly provider: string;
  readonly usedPercent: number | null;
  readonly resetsAt?: string | null | undefined;
  readonly account?: string | undefined;
}

export const MAIN = "main";

/** The accounts a provider can run, when it has more than one; else none to show. */
export function accountsToShow(provider: Provider | undefined): readonly Account[] {
  const list = provider?.accounts ?? [];
  return list.length > 1 ? list : [];
}

/** The account a binding is on: its own, else (a new thread) the provider's default. */
export function accountOf(provider: Provider | undefined, chosen: string | undefined) {
  const list = provider?.accounts ?? [];
  const id = chosen ?? list.find((a) => a.default)?.id ?? MAIN;
  return { id, account: list.find((a) => a.id === id) };
}

/** Whether an account reported a window full that hasn't reset yet. */
export function atLimit(
  limits: Iterable<Limit>,
  provider: string,
  account: string,
  now: number,
): boolean {
  for (const l of limits) {
    if (l.provider !== provider || (l.account ?? MAIN) !== account) continue;
    if (l.usedPercent === null || l.usedPercent < 100) continue;
    if (!l.resetsAt || Date.parse(l.resetsAt) > now) return true;
  }
  return false;
}

/** Why an account can't take a thread now, in words; undefined when it can. */
export function cannotTake(
  a: Account,
  limits: Iterable<Limit>,
  provider: string,
  now: number,
): string | undefined {
  if (a.status !== "ready") return "Not signed in. Sign it in under Settings › Providers.";
  if (a.auth.billing !== "subscription") return "An API key pays for it.";
  if (atLimit(limits, provider, a.id, now)) return "At its plan limit too.";
  return undefined;
}

/**
 * The accounts a thread stopped on `from` could continue on: the provider's other signed-in
 * accounts on a plan that has room. An account at its own limit is never offered.
 */
export function continueTargets(
  provider: Provider | undefined,
  from: string,
  limits: Iterable<Limit>,
  now: number,
): Account[] {
  if (!provider) return [];
  const all = [...limits];
  return (provider.accounts ?? []).filter(
    (a) => a.id !== from && cannotTake(a, all, String(provider.id), now) === undefined,
  );
}

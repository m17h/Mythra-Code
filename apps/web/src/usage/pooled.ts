// Plan limits pooled across a provider's accounts (M3.38). With two or more signed-in accounts on a
// plan, the provider's row shows each window pooled: capacity adds up (two accounts make 200%),
// what's left or used is their sum, the meter is scaled to the pooled capacity, and the reset
// shown is the soonest. A window only some accounts report pools only those, and says so. This is
// display only: pooling never moves a thread to another account (decisions/0013). Pure, so it is
// tested alone.
import { NEAR_PERCENT, type Share, type UsageShow } from "./shown.ts";

const MAIN = "main";

/** A plan window as the usage topic has it (`providerLimit`). */
export interface PoolLimit {
  readonly provider: string;
  readonly window: string;
  readonly usedPercent: number | null;
  readonly resetsAt?: string | undefined;
  readonly account?: string | undefined;
}

/** One window, pooled over the accounts that report it. */
export interface Pooled {
  readonly window: string;
  /** The accounts it pools, in the pool's order. */
  readonly accounts: readonly string[];
  /** Fewer accounts report it than the pool has. */
  readonly partial: boolean;
  /** 100 per account it pools. */
  readonly capacity: number;
  /** The accounts' used percentages, added up (each 0 to 100). */
  readonly used: number;
  /** The soonest upcoming reset among them; none when no reset is ahead. */
  readonly resetsAt: string | undefined;
}

/** A signed-in account as the pool sees it. */
export interface PoolAccount {
  readonly id: string;
  /** Who it's signed in as, when the provider says. */
  readonly email?: string | undefined;
}

/**
 * The accounts that bring room of their own: two folders signed in as the same person share one
 * plan, so only the first of them counts (by email, case aside). An account without one counts.
 */
export function distinctSignIns<A extends PoolAccount>(accounts: readonly A[]): A[] {
  const seen = new Set<string>();
  return accounts.filter((a) => {
    const who = a.email?.trim().toLowerCase();
    if (!who) return true;
    if (seen.has(who)) return false;
    seen.add(who);
    return true;
  });
}

/** What `planAccounts` reads of a provider. */
export interface PlanProvider {
  readonly accounts?: readonly PlanAccount[] | undefined;
}
interface PlanAccount extends PoolAccount {
  readonly name: string;
  readonly status: string;
  readonly auth: { readonly billing: string };
}

/** A provider's accounts signed in on a plan, so they have plan limits to pool; one per person. */
export function planAccounts<A extends PlanAccount>(p: {
  readonly accounts?: readonly A[] | undefined;
}): A[] {
  return distinctSignIns(
    (p.accounts ?? []).filter((a) => a.status === "ready" && a.auth.billing === "subscription"),
  );
}

const accountOf = (l: PoolLimit) => l.account ?? MAIN;
const clamp = (n: number) => Math.min(100, Math.max(0, n));

/** The provider's windows pooled over `accounts` (the signed-in plan accounts, in order). */
export function poolWindows(
  limits: readonly PoolLimit[],
  provider: string,
  accounts: readonly string[],
  now: number,
): Pooled[] {
  const byWindow = new Map<string, PoolLimit[]>();
  for (const l of limits) {
    if (l.provider !== provider || l.usedPercent === null) continue;
    if (!accounts.includes(accountOf(l))) continue;
    const list = byWindow.get(l.window) ?? [];
    list.push(l);
    byWindow.set(l.window, list);
  }
  return [...byWindow].map(([window, list]) => {
    const pooled = accounts.filter((a) => list.some((l) => accountOf(l) === a));
    const ahead = list
      .map((l) => (l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN))
      .filter((t) => Number.isFinite(t) && t > now);
    return {
      window,
      accounts: pooled,
      partial: pooled.length < accounts.length,
      capacity: 100 * pooled.length,
      used: list.reduce((n, l) => n + clamp(l.usedPercent ?? 0), 0),
      resetsAt: ahead.length ? new Date(Math.min(...ahead)).toISOString() : undefined,
    };
  });
}

/** "150% left of 200%" or "50% of 200% used"; the meter is scaled to the pooled capacity. */
export function pooledShare(p: Pooled, show: UsageShow): Share {
  const used = Math.round(p.used);
  const left = Math.max(0, p.capacity - used);
  const usedShare = p.capacity > 0 ? (used / p.capacity) * 100 : 0;
  const near = usedShare >= NEAR_PERCENT;
  return show === "used"
    ? { text: `${used}% of ${p.capacity}% used`, fill: clamp(usedShare), near }
    : { text: `${left}% left of ${p.capacity}%`, fill: clamp(100 - usedShare), near };
}

// What the sidebar's Usage row and its card say (decisions/0017, F2): each signed-in plan's 5-hour
// and weekly limits, and what was billed to API keys today. The row shows the one the user pinned,
// else the tightest 5-hour limit, else the tightest weekly one, else today's API spend, else nothing.
// In a thread it follows the thread's own provider instead, until the user picks another there.
// Plan use costs nothing by the token, so its $0 is never shown as spend. Only what the engine
// reports. Pure, so it is tested alone.
import { API_SPEND_PIN, type UsageSummary } from "@mythra/protocol";
import { spentUsd } from "./math.ts";
import { type PlanProvider, type PoolLimit, planAccounts } from "./pooled.ts";
import { resetText, type Share, type UsageShow, windowShare } from "./shown.ts";

export { API_SPEND_PIN };

/** The windows the card offers, in order. A plan that doesn't report one has no line for it. */
const WINDOWS = [
  { window: "5h", label: "5-hour" },
  { window: "weekly", label: "Weekly" },
] as const;

export interface PlanLine {
  /** The limit's entity id, which is what a pin keeps. */
  readonly id: string;
  readonly window: (typeof WINDOWS)[number]["window"];
  readonly label: string;
  readonly usedPercent: number;
  /** Its text is "at limit" once it's all used. */
  readonly share: Share;
  readonly reset: string | null;
}

/** One sign-in on a plan, with the limits it reports. */
export interface PlanGroup {
  readonly provider: string;
  readonly accountId: string;
  /** The account's name, when the provider has more than one signed in. */
  readonly account: string | undefined;
  readonly asOf: readonly (string | undefined)[];
  readonly lines: readonly PlanLine[];
}

export interface FooterProvider extends PlanProvider {
  readonly id: string;
}
type Limit = PoolLimit & {
  readonly reset?: boolean | undefined;
  readonly asOf?: string | undefined;
};

export function planGroups(
  limits: readonly Limit[],
  providers: readonly FooterProvider[],
  show: UsageShow,
  now: number,
): PlanGroup[] {
  return providers.flatMap((p) => {
    const signedIn = planAccounts(p);
    const accounts = signedIn.length > 0 ? signedIn : [{ id: "main", name: undefined }];
    return accounts.flatMap((a) => {
      const own = limits.filter((l) => l.provider === p.id && (l.account ?? "main") === a.id);
      const found = WINDOWS.flatMap(({ window, label }) => {
        const l = own.find((x) => x.window === window);
        if (!l || l.usedPercent === null) return [];
        const share = windowShare(l, show);
        const line: PlanLine = {
          id: `${p.id}${l.account ? `@${l.account}` : ""}:${window}`,
          window,
          label,
          usedPercent: l.usedPercent,
          share: l.usedPercent >= 100 ? { ...share, text: "at limit" } : share,
          reset: resetText(l, now),
        };
        return [{ line, asOf: l.asOf }];
      });
      if (found.length === 0) return [];
      const account = accounts.length > 1 ? a.name : undefined;
      const lines = found.map((f) => f.line);
      return [{ provider: p.id, accountId: a.id, account, asOf: found.map((f) => f.asOf), lines }];
    });
  });
}

/**
 * Dollars billed to API keys today; null for none or an unknown price. Mixed billing is "unknown"
 * and its dollars already leave plan use out. A cloud account's bill is not an API key's.
 */
export function apiSpend(
  today: Pick<UsageSummary["today"], "billing" | "estimatedCostUsd"> | undefined,
): number | null {
  const usd = today && today.billing !== "cloud" ? spentUsd(today) : null;
  return usd !== null && usd > 0 ? usd : null;
}

export type Figure =
  | { readonly kind: "plan"; readonly group: PlanGroup; readonly line: PlanLine }
  | { readonly kind: "api"; readonly usd: number }
  /** The thread's provider reports no plan limit: said, never shown as $0. */
  | { readonly kind: "none"; readonly provider: string };

type PlanFigure = Extract<Figure, { kind: "plan" }>;
/** A figure with something to say. */
type Reported = Exclude<Figure, { kind: "none" }>;

const planFigures = (groups: readonly PlanGroup[]): PlanFigure[] =>
  groups.flatMap((group) => group.lines.map((line) => ({ kind: "plan" as const, group, line })));

/** The most used 5-hour limit, or the most used weekly one when there's no 5-hour limit. */
function tightest(all: readonly PlanFigure[]): PlanFigure | null {
  for (const { window } of WINDOWS) {
    const [first, ...rest] = all.filter((f) => f.line.window === window);
    if (first) {
      return rest.reduce((a, b) => (b.line.usedPercent > a.line.usedPercent ? b : a), first);
    }
  }
  return null;
}

/** The figure `id` names, while it's reported. */
function named(all: readonly PlanFigure[], usd: number | null, id: string | null): Reported | null {
  if (id === API_SPEND_PIN) return usd === null ? null : { kind: "api", usd };
  return all.find((f) => f.line.id === id) ?? null;
}

/** The one figure the row shows off a thread. A pin that's no longer reported falls back to the default. */
export function footerFigure(
  groups: readonly PlanGroup[],
  usd: number | null,
  pinned: string | null,
): Reported | null {
  const all = planFigures(groups);
  return (
    named(all, usd, pinned) ??
    tightest(all) ??
    (usd === null ? null : { kind: "api" as const, usd })
  );
}

/** What the row reads of the thread on screen. */
export interface FooterThread {
  readonly provider: string;
  /** The sign-in it runs on; absent for the user's own. */
  readonly account?: string | undefined;
  readonly billing: string;
}

/**
 * The figure in a thread: what the user picked there, else its own provider's, on the account it runs
 * on. A pin on that provider says which window; a pin on another one waits until the user is off the
 * thread. With no plan limit, a thread billed to a key shows API spend, and any other says there's none.
 */
export function threadFigure(
  groups: readonly PlanGroup[],
  usd: number | null,
  thread: FooterThread,
  pinned: string | null,
  picked: string | null,
): Figure {
  const all = planFigures(groups);
  const pick = named(all, usd, picked);
  if (pick) return pick;
  const provider = all.filter((f) => f.group.provider === thread.provider);
  const account = provider.filter((f) => f.group.accountId === (thread.account ?? "main"));
  // One person's two folders list as one account, so a plan thread may be on the one left out. A
  // thread billed to a key doesn't use another account's plan.
  const own = account.length > 0 || thread.billing === "apiKey" ? account : provider;
  const window = provider.find((f) => f.line.id === pinned)?.line.window;
  const plan = tightest(own.filter((f) => f.line.window === window)) ?? tightest(own);
  if (plan) return plan;
  if (thread.billing === "apiKey" && usd !== null) return { kind: "api", usd };
  return { kind: "none", provider: thread.provider };
}

// What the sidebar's Usage row and its card say (decisions/0025): each signed-in plan's 5-hour, weekly
// and monthly limits, the credits left on a provider's key, and what was billed to API keys today. The
// row shows the one the user pinned, everywhere. Without a pin, or while the pinned one isn't reported,
// it follows the provider of the thread the user is in: its 5-hour limit, else weekly, else monthly, else
// its credits, else today's API spend. Before there's one to follow, it's the tightest limit of all.
// Plan use costs nothing by the token, so its $0 is never shown as spend. Only what the engine reports.
// Pure, so it is tested alone.
import { API_SPEND_PIN, creditsPin, type UsageSummary } from "@mythra/protocol";
import { type Credits, formatUsd, spentUsd } from "./math.ts";
import { type PlanProvider, type PoolLimit, planAccounts } from "./pooled.ts";
import {
  creditsLabel,
  creditsReset,
  creditsShare,
  resetText,
  type Share,
  type UsageShow,
  windowShare,
} from "./shown.ts";

export { API_SPEND_PIN };

/**
 * The windows the card offers, in the order the row prefers them. A plan that doesn't report one has no
 * line for it, and any other window (one model's week) is for the Usage page.
 */
const WINDOWS = [
  { window: "5h", label: "5-hour" },
  { window: "weekly", label: "Weekly" },
  { window: "monthly", label: "Monthly" },
] as const;

interface Line {
  /** What a pin keeps: the limit's entity id, or `creditsPin`'s. */
  readonly id: string;
  readonly label: string;
  /** Short enough for the row: "62% left", "at limit", "$4.20 left". */
  readonly share: Share;
  readonly reset: string | null;
}
interface PlanLine extends Line {
  readonly window: (typeof WINDOWS)[number]["window"];
  readonly usedPercent: number;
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

/** The credits left on a provider's key. */
export interface CreditsGroup {
  readonly provider: string;
  readonly asOf: readonly string[];
  /** Null until the engine has read them the first time; a failed read is a line that says so. */
  readonly line: Line | null;
  /** There's a number: the last read didn't fail. */
  readonly known: boolean;
}

export interface FooterProvider extends PlanProvider {
  readonly id: string;
  readonly status?: string;
  readonly capabilities?: { readonly credits?: boolean | undefined };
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

/** One group per ready provider that reports credits (`capabilities.credits`), as on the Usage page. */
export function creditsGroups(
  credits: readonly Credits[],
  providers: readonly FooterProvider[],
  show: UsageShow,
): CreditsGroup[] {
  return providers
    .filter((p) => p.status === "ready" && p.capabilities?.credits === true)
    .map((p) => {
      const c = credits.find((x) => x.provider === p.id);
      if (!c) return { provider: p.id, asOf: [], line: null, known: false };
      const line = {
        id: creditsPin(p.id),
        label: creditsLabel(c),
        share: { ...creditsShare(c, show), text: shortCredits(c, show) },
        reset: creditsReset(c),
      };
      return { provider: p.id, asOf: [c.readAt], line, known: c.remainingUsd !== null };
    });
}

/** The Usage page's words without "of $20.00": the meter says how much of it that is. */
function shortCredits(c: Credits, show: UsageShow): string {
  if (c.remainingUsd !== null && show === "used" && c.totalUsd) {
    return `${formatUsd(Math.max(0, c.totalUsd - c.remainingUsd))} used`;
  }
  return creditsShare({ ...c, totalUsd: undefined }, show).text;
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

/** Everything the row can show, which is what the card lists. */
export interface Reported {
  readonly plans: readonly PlanGroup[];
  readonly credits: readonly CreditsGroup[];
  /** `apiSpend`'s. */
  readonly usd: number | null;
}

export type Figure =
  | { readonly kind: "plan"; readonly group: PlanGroup; readonly line: PlanLine }
  | {
      readonly kind: "credits";
      readonly provider: string;
      readonly line: Line;
      readonly known: boolean;
    }
  | { readonly kind: "api"; readonly usd: number }
  /** The provider reports nothing: said, never shown as $0. */
  | { readonly kind: "none"; readonly provider: string };

type PlanFigure = Extract<Figure, { kind: "plan" }>;
type CreditsFigure = Extract<Figure, { kind: "credits" }>;

const planFigures = (groups: readonly PlanGroup[]): PlanFigure[] =>
  groups.flatMap((group) => group.lines.map((line) => ({ kind: "plan" as const, group, line })));
const creditsFigures = (groups: readonly CreditsGroup[]): CreditsFigure[] =>
  groups.flatMap(({ provider, line, known }) =>
    line ? [{ kind: "credits" as const, provider, line, known }] : [],
  );
const apiFigure = (usd: number | null): Figure | null =>
  usd === null ? null : { kind: "api", usd };

/** What a pin on this figure keeps; null for one that can't be pinned. */
export function pinOf(f: Figure | null | undefined): string | null {
  if (!f || f.kind === "none") return null;
  return f.kind === "api" ? API_SPEND_PIN : f.line.id;
}

/** The most used 5-hour limit, or without any the most used weekly one, or the monthly one. */
function tightest(all: readonly PlanFigure[]): PlanFigure | null {
  for (const { window } of WINDOWS) {
    const [first, ...rest] = all.filter((f) => f.line.window === window);
    if (first) {
      return rest.reduce((a, b) => (b.line.usedPercent > a.line.usedPercent ? b : a), first);
    }
  }
  return null;
}

/** The figure a pin names, while it's reported. */
export function pinnedFigure(r: Reported, pin: string | null): Figure | null {
  if (pin === null) return null;
  if (pin === API_SPEND_PIN) return apiFigure(r.usd);
  const all = [...planFigures(r.plans), ...creditsFigures(r.credits)];
  return all.find((f) => f.line.id === pin) ?? null;
}

/** What the row follows: the provider a thread runs on, or a new one would. */
export interface Followed {
  readonly provider: string;
  /** The sign-in it runs on; absent for the user's own. */
  readonly account?: string | undefined;
  readonly billing: string;
}

/**
 * What the row shows without a pin: the followed provider's figure, on the account it runs on, or that
 * it has none. With nothing to follow yet, the tightest limit of all, or null without any. Undefined
 * while the followed provider's credits are read the first time.
 */
export function automaticFigure(r: Reported, followed: Followed | null): Figure | null | undefined {
  const plans = planFigures(r.plans);
  const credits = creditsFigures(r.credits);
  if (!followed) {
    // A read that failed comes after anything with a number.
    const known = credits.find((f) => f.known);
    return tightest(plans) ?? known ?? apiFigure(r.usd) ?? credits[0] ?? null;
  }
  const { provider, billing } = followed;
  const all = plans.filter((f) => f.group.provider === provider);
  const account = all.filter((f) => f.group.accountId === (followed.account ?? "main"));
  // One person's two folders list as one account, so a plan thread may be on the one left out. A
  // thread billed to a key doesn't use another account's plan.
  const plan = tightest(account.length > 0 || billing === "apiKey" ? account : all);
  if (plan) return plan;
  if (r.credits.some((c) => c.provider === provider)) {
    return credits.find((f) => f.provider === provider);
  }
  return (billing === "apiKey" ? apiFigure(r.usd) : null) ?? { kind: "none", provider };
}

/** What `lineage` reads of a thread. */
interface Lined {
  readonly lineage: { readonly kind: string; readonly parentThreadId?: string };
}

/**
 * A thread and the threads that started it, nearest first: a sub-agent's, its parent, and so on. The
 * last is the one the user started, or one the engine hasn't sent yet.
 */
export function lineOf(threads: ReadonlyMap<string, Lined>, id: string): string[] {
  const line = [id];
  for (;;) {
    const up = threads.get(line.at(-1) ?? "")?.lineage;
    if (up?.kind !== "child" || !up.parentThreadId || line.includes(up.parentThreadId)) return line;
    line.push(up.parentThreadId);
  }
}

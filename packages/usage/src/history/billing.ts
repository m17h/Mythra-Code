// Who paid for each request in the usage history (M3.36), so the history can show what API keys
// spent apart from what plans used. Mythra knows its own runs' billing: a run on a plan is
// `subscription`; any other is billed by the token (`apiKey`), as `spentUsd` and the cost basis
// count it, and so are its sub-agents (M3.37). A provider program's own sessions outside Mythra
// count as their log says where it names the credential (Claude Code's does), and otherwise as
// `subscription`, except for a provider that bills only a key.
import type { Billing, UsageHistorySource } from "@mythra/protocol";

export type HistoryBilling = "subscription" | "apiKey";

/** Providers that bill nothing but an API key's credits, wherever they run (decisions/0010). */
const KEY_ONLY: ReadonlySet<string> = new Set(["openrouter"]);

/**
 * What a provider's logs say about who paid outside Mythra (M3.37): Claude Code's name the
 * credential of each session; Codex's name the plan when there is one, and a session without one
 * can still be a plan's, so they never say a key paid; OpenRouter bills only a key.
 */
const OUTSIDE: Readonly<Record<string, NonNullable<UsageHistorySource["outside"]>>> = {
  // quirk: CLAUDE-079
  claude: "logged",
  // quirk: CODEX-066
  codex: "plan",
  openrouter: "key",
};

export function outsideBilling(provider: string): UsageHistorySource["outside"] {
  return OUTSIDE[provider];
}

/** Who paid for a logged request that isn't one of Mythra's runs, when its log doesn't say. */
export function loggedBilling(provider: string): HistoryBilling {
  return KEY_ONLY.has(provider) ? "apiKey" : "subscription";
}

/** A Mythra run's billing, as the history splits it: a plan, or billed by the token. */
export function runBilling(billing: Billing): HistoryBilling {
  return billing === "subscription" ? "subscription" : "apiKey";
}

/** A Mythra turn that ran in a provider session the logs hold. */
export interface SessionTurn {
  /** Epoch ms it started. */
  readonly start: number;
  readonly billing: HistoryBilling;
  readonly thread: string | null;
  /** The account it ran on (M3.38); null for the user's own sign-in. */
  readonly account: string | null;
}

/**
 * The Mythra turn a logged request of its session belongs to: the last one that started at or
 * before it. A request comes after its turn starts, and a background sub-agent's can come after the
 * turn ends, until the next one starts. A request logged before every turn belongs to the first.
 * `turns` is sorted by start and never empty.
 */
export function turnAt(turns: readonly SessionTurn[], at: number): SessionTurn | undefined {
  let lo = 0;
  let hi = turns.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((turns[mid]?.start ?? 0) <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return turns[found];
}

/**
 * Whether every turn of a session has one billing, one thread and one account, so no request needs
 * a lookup. A conversation carried to another account (M3.38) keeps its session, so it isn't.
 */
export function uniform(turns: readonly SessionTurn[]): boolean {
  const first = turns[0];
  return turns.every(
    (t) =>
      t.billing === first?.billing && t.thread === first?.thread && t.account === first?.account,
  );
}

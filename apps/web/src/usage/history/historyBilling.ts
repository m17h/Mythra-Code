// The usage history's billing filter (M3.36): everything, plan use, or what API keys were billed.
// Use billed to a key is money spent, estimated from the pricing table; plan use priced at API
// rates is an equivalent and never spend. Wherever a cost shows, its words say which it is. Outside
// Mythra, a session counts as its logs say who paid, and as plan use where they don't (M3.37).
import type { UsageHistoryBilling } from "@mythra/protocol";

export const BILLINGS: readonly { value: UsageHistoryBilling; label: string }[] = [
  { value: "all", label: "All" },
  { value: "subscription", label: "Subscription" },
  { value: "apiKey", label: "API key" },
];

export interface CostWords {
  /** The first tile, the cost chart and its table. */
  title: string;
  /** Under the first tile's figure. */
  sub: string;
  /** The breakdown's cost column. */
  column: string;
  /** The line under the filters: what the figures are. */
  basis: string;
  /** When nothing in the range matches. */
  empty: string;
}

const WORDS: Record<UsageHistoryBilling, CostWords> = {
  all: {
    title: "Estimated cost",
    sub: "At API prices, plans included",
    column: "Est. cost",
    basis:
      "Use billed to an API key is money spent. Plan use is priced at what it would cost on a key; it isn't money spent.",
    empty: "No AI usage on this computer in this range.",
  },
  apiKey: {
    title: "Spent on API keys",
    sub: "Estimated at API prices",
    column: "Spent",
    basis:
      "Money billed by the token: Mythra's runs on an API key and the sub-agents they start, sessions whose logs say a key paid, and every request to a provider that bills only a key.",
    empty: "Nothing was billed to an API key in this range.",
  },
  subscription: {
    title: "Equivalent API cost",
    sub: "Not money spent",
    column: "Equivalent",
    basis:
      "Use your plans cover, priced at what it would cost on an API key; it isn't money spent. Use outside Mythra counts here unless its logs say a key paid; each provider's line below says whether they do.",
    empty: "No plan use in this range.",
  },
};

/** The words for the billing an answer covers; a value from a newer engine reads as everything. */
export function costWords(billing: string | undefined): CostWords {
  return billing === "apiKey" || billing === "subscription" ? WORDS[billing] : WORDS.all;
}

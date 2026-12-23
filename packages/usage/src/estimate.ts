// Provider usage events → usage records → an estimated cost per record. A record is one usage
// report, usually one per turn; it mirrors the `usage_records` table in core's store schema.
import type { Billing, ProviderId } from "@mythra/protocol";
import { costUsd, findPrice, type PriceEntry, type PricingTable } from "./pricing.ts";

/**
 * Token counts in the estimator's convention, which adapters must report in:
 * - `inputTokens` is **uncached** input only: no cache reads, no cache writes. (OpenAI and Codex
 *   count cached tokens inside `input_tokens`; their adapter subtracts them.)
 * - `cachedInputTokens` are cache reads.
 * - `outputTokens` already include reasoning; `reasoningTokens` is informational and never priced.
 * - Cache writes are optional until provider-kit's `TokenUsage` carries them; without them a write
 *   is counted as plain input by whoever folded it in.
 */
export interface UsageTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly cacheWriteLongTokens?: number | undefined;
}

export interface UsageRecord extends UsageTokens {
  readonly id: string;
  /** ISO instant the usage was reported. */
  readonly at: string;
  readonly provider: ProviderId;
  readonly model: string;
  readonly billing: Billing;
  readonly projectId: string | null;
  readonly threadId: string | null;
  readonly turnId: string | null;
}

/**
 * - `estimated`: money actually billed to an API key (or a cloud account), estimated from the table.
 * - `equivalent`: subscription usage priced as if it were API usage. Not money spent; the UI labels
 *   it "equivalent".
 * - `unknown`: the table has no price for the model. Shown as "unknown", never $0.
 */
export type CostBasis = "estimated" | "equivalent" | "unknown";

export interface RecordCost {
  readonly usd: number | null;
  readonly basis: CostBasis;
  readonly price: PriceEntry | null;
}

export function basisFor(billing: Billing): Exclude<CostBasis, "unknown"> {
  return billing === "subscription" ? "equivalent" : "estimated";
}

export function estimateRecord(r: UsageRecord, table: PricingTable): RecordCost {
  const price = findPrice(table, r.provider, r.model, new Date(r.at));
  if (!price) return { usd: null, basis: "unknown", price: null };
  return { usd: costUsd(r, price), basis: basisFor(r.billing), price };
}

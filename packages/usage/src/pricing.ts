// The pricing table (pricing-table.json) and price lookup. Prices are USD per million tokens at the
// standard tier. A model the table doesn't know has no price: callers show "unknown", never $0.
import { ProviderId } from "@mythra/protocol";
import { z } from "zod";
import raw from "./pricing-table.json" with { type: "json" };

const Rate = z.number().min(0);
const DateOnly = z.iso.date();

export const PriceEntry = z.object({
  provider: ProviderId,
  model: z.string().min(1),
  label: z.string(),
  aliases: z.array(z.string()).optional(),
  /** Null = since the model launched. A date also says when the row's aliases moved to it. */
  effectiveFrom: DateOnly.nullable(),
  verifiedOn: DateOnly,
  /** True when the price couldn't be checked against the source. */
  estimate: z.boolean(),
  sourceUrl: z.url(),
  input: Rate,
  output: Rate,
  cacheRead: Rate,
  /** Short-TTL cache write (Claude 5m, OpenAI 30m). */
  cacheWrite: Rate,
  /** Long-TTL cache write (Claude 1h, OpenAI 12h). */
  cacheWriteLong: Rate.optional(),
  note: z.string().optional(),
});
export type PriceEntry = z.infer<typeof PriceEntry>;

export const PricingTable = z.object({
  tableDate: DateOnly,
  currency: z.literal("USD"),
  entries: z.array(PriceEntry),
});
export type PricingTable = z.infer<typeof PricingTable>;

/** The bundled table, validated once at load. */
export const PRICING_TABLE: PricingTable = PricingTable.parse(raw);

/**
 * Model ids as providers report them → the table's ids: lower case, no `[1m]`-style suffix, no
 * `anthropic/` or `openai/` routing prefix, no trailing snapshot date (`-20250514`, `-2026-08-01`).
 */
export function normalizeModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/^(anthropic|openai)\//, "")
    .replace(/-\d{8}$/, "")
    .replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

/**
 * The price in force at `at` for a provider's model, or null if the table doesn't know it. An entry
 * for the exact id (lower case) wins over the normalized one, so a routed id such as OpenRouter's
 * `openai/gpt-4o-2024-08-06` finds the entry made for it, which normalizing (to `gpt-4o`) would
 * miss. With several dated entries the latest one that started on or before `at` wins; usage older
 * than every entry gets the earliest.
 */
export function findPrice(
  table: PricingTable,
  provider: ProviderId,
  model: string,
  at: Date,
): PriceEntry | null {
  const day = at.toISOString().slice(0, 10);
  const named = (id: string) =>
    table.entries.filter(
      (e) => e.provider === provider && (e.model === id || e.aliases?.includes(id)),
    );
  const exact = named(model.trim().toLowerCase());
  const matches = (exact.length > 0 ? exact : named(normalizeModelId(model))).sort((a, b) =>
    (a.effectiveFrom ?? "").localeCompare(b.effectiveFrom ?? ""),
  );
  if (matches.length === 0) return null;
  let found = matches[0] ?? null;
  for (const e of matches) if ((e.effectiveFrom ?? "") <= day) found = e;
  return found;
}

/** Token counts in the estimator's convention (see `UsageTokens` in estimate.ts). */
export interface PricedTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens?: number | undefined;
  readonly cacheWriteLongTokens?: number | undefined;
}

export function costUsd(t: PricedTokens, p: PriceEntry): number {
  const micro =
    t.inputTokens * p.input +
    t.outputTokens * p.output +
    t.cachedInputTokens * p.cacheRead +
    (t.cacheWriteTokens ?? 0) * p.cacheWrite +
    (t.cacheWriteLongTokens ?? 0) * (p.cacheWriteLong ?? p.cacheWrite);
  return micro / 1_000_000;
}

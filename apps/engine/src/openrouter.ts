// OpenRouter in the engine (M3.25, decisions/0010): the key it shares with dictation (one keychain
// entry), the words Settings shows beside it, and its prices for cost estimates and spending limits.
import type { OpenRouterCatalog, OpenRouterKey } from "@mythra/provider-codex";
import { PRICING_TABLE, type PriceEntry, type PricingTable } from "@mythra/usage";
import { readOpenRouterKey, type SecretBackend } from "@mythra/voice";

const SHARED = "Dictation uses this key too. Removing it also turns dictation off.";
const REPLACES =
  "Dictation uses an OpenAI key now. Mythra keeps one key, so saving an OpenRouter key replaces " +
  "it, and dictation then uses OpenRouter.";
const CAN_SHARE = "Dictation can use this key too.";

/** The saved OpenRouter key, if the shared entry holds one, and what Settings says about it. */
export async function openRouterKey(backend: SecretBackend): Promise<OpenRouterKey> {
  const read = await readOpenRouterKey(backend);
  if (read.key) return { key: read.key, note: SHARED };
  return { key: null, note: read.dictation === "openai" ? REPLACES : CAN_SHARE };
}

const SOURCE = "https://openrouter.ai/models";

/** OpenRouter's list prices as pricing-table entries, matched by the exact model id. */
export function openRouterPrices(catalog: OpenRouterCatalog): PriceEntry[] {
  const verifiedOn = catalog.fetchedAt.slice(0, 10);
  return catalog.models.flatMap((m) =>
    m.price
      ? [
          {
            provider: "openrouter" as const,
            model: m.id.toLowerCase(),
            label: m.label,
            effectiveFrom: null,
            verifiedOn,
            // The listed price is the model's usual route; the provider that serves a request
            // can charge a little differently.
            estimate: true,
            sourceUrl: SOURCE,
            input: m.price.input,
            output: m.price.output,
            cacheRead: m.price.cacheRead,
            cacheWrite: m.price.cacheWrite,
          },
        ]
      : [],
  );
}

/** The bundled table plus OpenRouter's current prices, rebuilt only when its list changes. */
export function pricingWith(catalog: () => OpenRouterCatalog | null): () => PricingTable {
  let last: { from: OpenRouterCatalog | null; table: PricingTable } = {
    from: null,
    table: PRICING_TABLE,
  };
  return () => {
    const now = catalog();
    if (now === last.from) return last.table;
    const extra = now ? openRouterPrices(now) : [];
    last = {
      from: now,
      table: extra.length
        ? { ...PRICING_TABLE, entries: [...PRICING_TABLE.entries, ...extra] }
        : PRICING_TABLE,
    };
    return last.table;
  };
}

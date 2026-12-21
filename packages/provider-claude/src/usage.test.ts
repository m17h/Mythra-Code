// Cache reads were counted twice: inside `inputTokens` and again as `cachedInputTokens`, so every
// Claude estimate and API-key budget charged them once at the input price on top of the cache price.
import { describe, expect, it } from "vitest";
import { resultUsage } from "./usage.ts";

describe("resultUsage", () => {
  it("keeps cache reads out of inputTokens, from the per-result ledger and from usage", () => {
    const ledger = resultUsage({
      model_usage_since_last_result: {
        "claude-opus-5-5": {
          inputTokens: 100,
          cacheReadInputTokens: 5_000,
          cacheCreationInputTokens: 300,
          outputTokens: 40,
        },
      },
    });
    expect(ledger).toMatchObject({ inputTokens: 400, cachedInputTokens: 5_000, outputTokens: 40 });

    const plain = resultUsage({
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 5_000,
        cache_creation_input_tokens: 300,
        output_tokens: 40,
      },
    });
    expect(plain).toMatchObject({ inputTokens: 400, cachedInputTokens: 5_000, outputTokens: 40 });
  });
});

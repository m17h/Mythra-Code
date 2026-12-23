// What a turn used, from a provider that reports a session's running total.
import type { TokenUsage } from "@mythra/provider-kit";

const COUNTS = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
] as const satisfies readonly (keyof TokenUsage)[];

/**
 * What was used since the last total, `base` (none: all of `total`). A running total only grows, so
 * one that dropped in any count began again: all of it is new.
 * quirk: CODEX-079
 */
export function usedSince(total: TokenUsage, base: TokenUsage | null): TokenUsage {
  const reasoning = total.reasoningTokens;
  const began =
    !base ||
    COUNTS.some((k) => total[k] < base[k]) ||
    (reasoning !== undefined && reasoning < (base.reasoningTokens ?? 0));
  if (began) return total;
  return {
    inputTokens: total.inputTokens - base.inputTokens,
    outputTokens: total.outputTokens - base.outputTokens,
    cachedInputTokens: total.cachedInputTokens - base.cachedInputTokens,
    ...(reasoning === undefined
      ? {}
      : { reasoningTokens: reasoning - (base.reasoningTokens ?? 0) }),
    costUsdHint: null,
    scope: total.scope,
  };
}

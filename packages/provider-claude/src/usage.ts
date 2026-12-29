// Turning Claude's `result` messages into usage and turn failures.
import { resetTime, type TokenUsage, type TurnFailure } from "@mythra/provider-kit";

type Rec = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const obj = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

/**
 * One result's usage. `model_usage_since_last_result` covers exactly the calls since the previous
 * result on this process; `usage` can be cumulative on a kept process, and `total_cost_usd` is the
 * running total of the query. `inputTokens` follows the estimator's convention (packages/usage
 * `UsageTokens`): uncached input plus cache writes, never cache reads, which are `cachedInputTokens`.
 * quirk: CLAUDE-021
 */
export function resultUsage(result: Rec): TokenUsage {
  const perResult = obj(result.model_usage_since_last_result);
  const models = Object.values(perResult).map(obj);
  if (models.length > 0) {
    let input = 0;
    let output = 0;
    let cached = 0;
    let thinking = 0;
    let cost = 0;
    for (const m of models) {
      input += num(m.inputTokens) + num(m.cacheCreationInputTokens);
      output += num(m.outputTokens);
      cached += num(m.cacheReadInputTokens);
      thinking += num(m.thinkingTokens);
      cost += num(m.costUSD);
    }
    return {
      inputTokens: input,
      outputTokens: output,
      cachedInputTokens: cached,
      ...(thinking ? { reasoningTokens: thinking } : {}),
      costUsdHint: cost,
      scope: "turn",
    };
  }
  // No per-result ledger: `usage` is per turn on the observed paths, but the cost is cumulative.
  const u = obj(result.usage);
  const thinking = num(obj(u.output_tokens_details).thinking_tokens);
  return {
    inputTokens: num(u.input_tokens) + num(u.cache_creation_input_tokens),
    outputTokens: num(u.output_tokens),
    cachedInputTokens: num(u.cache_read_input_tokens),
    ...(thinking ? { reasoningTokens: thinking } : {}),
    costUsdHint: null,
    scope: "turn",
  };
}

export function addUsage(a: TokenUsage | null, b: TokenUsage): TokenUsage {
  if (!a) return b;
  const reasoning = (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    ...(reasoning ? { reasoningTokens: reasoning } : {}),
    costUsdHint:
      a.costUsdHint === null && b.costUsdHint === null
        ? null
        : (a.costUsdHint ?? 0) + (b.costUsdHint ?? 0),
    scope: "turn",
  };
}

/** What the turn saw before its result, for classifying a failure. */
export interface FailureContext {
  /** The last assistant `error` field (`rate_limit`, `authentication_failed`, ...). */
  assistantError: string | null;
  /** A `rejected` rate-limit event's reset, epoch seconds. */
  rejectedResetsAt: number | null;
  rejected: boolean;
}

/** What signing in again can fix: a sign-in that ended, was revoked, or isn't the right one. */
const AUTH_ERRORS = new Set([
  "authentication_failed",
  "oauth_org_not_allowed",
  "verification_required",
]);

/**
 * The CLI's own words for a sign-in it can't use ("Login expired · Please run /login", "OAuth token
 * revoked · Please run /login", "Not logged in"), for a result that carries no code.
 * quirk: CLAUDE-094
 */
const AUTH_TEXT = /please run \/login|^not logged in\b/i;

/**
 * The reason text of an error result: `result` if non-empty, else the string entries of
 * `errors[]`, else a generic message; never a stringified object.
 * quirk: CLAUDE-023
 */
function errorText(result: Rec): string {
  const r = typeof result.result === "string" ? result.result.trim() : "";
  if (r) return r;
  const errors = Array.isArray(result.errors)
    ? result.errors.filter((e): e is string => typeof e === "string" && e.trim() !== "")
    : [];
  return errors.length ? errors.join("\n") : "Claude Code ended the turn with an error.";
}

/** Classifies a failed result. */
export function classifyFailure(result: Rec, ctx: FailureContext): TurnFailure {
  const message = errorText(result);
  // A model newer than the CLI fails with a specific 400 naming the version it needs.
  // quirk: CLAUDE-024
  const update = message.match(/does not support this model; version (\d+\.\d+\.\d+)/i);
  if (update) {
    return {
      kind: "unknown",
      message: `This model needs Claude Code ${update[1]} or later. Update it in Settings › Updates, or pick another model.`,
    };
  }
  // Refused by name: it doesn't exist, or this account can't use it. No other model answered.
  // quirk: CLAUDE-087
  const refused = message.match(/issue with the selected model \(([^)]+)\)/i);
  if (refused || ctx.assistantError === "model_not_found") {
    return {
      kind: "unknown",
      message: `Claude refused ${refused?.[1] ?? "this model"}: it may not exist, or your account may not have access to it. Pick another model.`,
    };
  }
  // `rejected` means no continuation, whatever the grace flag says.
  // quirk: CLAUDE-045
  const terminal = typeof result.terminal_reason === "string" ? result.terminal_reason : "";
  if (
    ctx.assistantError === "rate_limit" ||
    ctx.rejected ||
    result.api_error_status === 429 ||
    terminal === "five_hour_line_reached" ||
    terminal === "blocking_limit"
  ) {
    const retryAt = resetTime(ctx.rejectedResetsAt);
    return { kind: "usageLimit", message, ...(retryAt ? { retryAt } : {}) };
  }
  if (ctx.assistantError && AUTH_ERRORS.has(ctx.assistantError)) return { kind: "auth", message };
  if (result.api_error_status === 401 || result.api_error_status === 403) {
    return { kind: "auth", message };
  }
  if (AUTH_TEXT.test(message)) return { kind: "auth", message };
  return { kind: "unknown", message };
}

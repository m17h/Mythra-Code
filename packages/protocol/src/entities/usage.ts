// Usage and spending limits (protocol.md §5.9).
import { z } from "zod";
import { ProjectId, ThreadId } from "../ids.ts";
import { Billing, Count, Iso, ProviderId } from "../primitives.ts";
import { AccountId } from "./accounts.ts";

export const UsageAmount = z.object({
  inputTokens: Count,
  outputTokens: Count,
  cachedInputTokens: Count,
  reasoningTokens: Count.optional(),
  /** Null = unknown price. */
  estimatedCostUsd: z.number().min(0).nullable(),
  billing: Billing,
});
export type UsageAmount = z.infer<typeof UsageAmount>;

export const UsageGroupKey = z.enum(["provider", "model", "project", "thread", "day"]);

export const UsageQuery = z.object({
  range: z.union([z.enum(["today", "7d", "30d", "month"]), z.object({ from: Iso, to: Iso })]),
  groupBy: z.array(UsageGroupKey),
  filter: z
    .object({
      provider: ProviderId.optional(),
      projectId: ProjectId.optional(),
      threadId: ThreadId.optional(),
    })
    .optional(),
});
export type UsageQuery = z.infer<typeof UsageQuery>;

export const UsageRow = z.object({
  keys: z.partialRecord(UsageGroupKey, z.string()),
  amount: UsageAmount,
  turns: Count,
});
export type UsageRow = z.infer<typeof UsageRow>;

export const UsageSummary = z.object({
  today: UsageAmount,
  month: UsageAmount,
  byProvider: z.partialRecord(ProviderId, UsageAmount),
  pricingTableDate: z.string(),
});
export type UsageSummary = z.infer<typeof UsageSummary>;

export const ProviderLimit = z.object({
  provider: ProviderId,
  /** "5h", "weekly", or one model's: "weekly Fable". */
  window: z.string(),
  usedPercent: z.number().min(0).nullable(),
  /** When the window starts over; with `reset`, when it last did. */
  resetsAt: Iso.optional(),
  source: z.literal("provider"),
  /**
   * When `usedPercent` was last known: the provider's last report of it (a read, or a push during a
   * turn), or the reset time of a `reset` window (M3.37). The engine keeps the last value across
   * restarts and billing switches, so it can be older than the page showing it. Absent from
   * engines before M3.37.
   */
  asOf: Iso.optional(),
  /**
   * The window's reset time passed after the provider last reported it: it started over, so
   * `usedPercent` is 0 until the provider reports it again (the engine reads right after). Absent:
   * it didn't.
   */
  reset: z.boolean().optional(),
  /**
   * The sign-in it belongs to, when the provider has more than one (M3.38): an extra account's id.
   * Absent: the user's own sign-in. Its entity id is then `<provider>@<account>:<window>`.
   */
  account: AccountId.optional(),
});
export type ProviderLimit = z.infer<typeof ProviderLimit>;

/**
 * The prepaid credits left on the key a provider bills, as the provider last reported them (M3.34,
 * OpenRouter's): read when the Usage page opens and after a turn on the provider ends. One per
 * provider whose `capabilities.credits` is true and whose key is ready.
 */
export const ProviderCredits = z.object({
  provider: ProviderId,
  /** USD left to spend. Null: the last read failed, so no number is shown ("unavailable"). */
  remainingUsd: z.number().min(0).nullable(),
  /** What bounds it: the key's own spending limit, or the account's balance. */
  bound: z.enum(["key", "account"]).optional(),
  /**
   * What `remainingUsd` is out of: the key's limit, or every credit bought on the account (M3.37),
   * so a client can say what's used. Absent: not reported.
   */
  totalUsd: z.number().min(0).optional(),
  /** When the key's limit starts over, when it's the bound and it does. */
  resets: z.enum(["daily", "weekly", "monthly"]).optional(),
  /** When the provider was asked. */
  readAt: Iso,
});
export type ProviderCredits = z.infer<typeof ProviderCredits>;

export const BudgetInput = z.object({
  id: z.string().optional(),
  scope: z.enum(["daily", "monthly", "thread"]),
  threadId: ThreadId.optional(),
  /** Null = off. */
  limitUsd: z.number().min(0).nullable(),
});
export type BudgetInput = z.infer<typeof BudgetInput>;

export const Budget = BudgetInput.extend({
  id: z.string(),
  spentUsd: z.number().min(0),
  state: z.enum(["off", "ok", "warning", "reached"]),
  periodStart: Iso,
  periodEnd: Iso.optional(),
});
export type Budget = z.infer<typeof Budget>;

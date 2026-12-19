// Usage and spending limits (protocol.md §5.9).
import { z } from "zod";
import { ProjectId, ThreadId } from "../ids.ts";
import { Billing, Count, Iso, ProviderId } from "../primitives.ts";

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
  /** "5h", "weekly". */
  window: z.string(),
  usedPercent: z.number().min(0).nullable(),
  resetsAt: Iso.optional(),
  source: z.literal("provider"),
});
export type ProviderLimit = z.infer<typeof ProviderLimit>;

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

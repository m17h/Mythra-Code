// The usage history (decisions/0012, protocol.md §5.9): every request the user's AI providers logged
// on this computer, read from their own logs plus Mythra's turns, with an estimated API cost. Read
// with `usage.history`; the scan behind it reports on the usage topic as `usageHistoryStatus`.
import { z } from "zod";
import { ProjectId } from "../ids.ts";
import { Count, Iso, ProviderId } from "../primitives.ts";

const Day = z.iso.date();
const Usd = z.number().min(0);

export const UsageHistoryPreset = z.enum([
  "today",
  "7d",
  "30d",
  "90d",
  "month",
  "lastMonth",
  "year",
  "all",
]);
export type UsageHistoryPreset = z.infer<typeof UsageHistoryPreset>;

export const UsageHistoryRange = z.union([
  z.object({ preset: UsageHistoryPreset }),
  /** Local calendar days in the query's time zone, both included. */
  z.object({ from: Day, to: Day }),
]);
export type UsageHistoryRange = z.infer<typeof UsageHistoryRange>;

export const UsageHistoryGrouping = z.enum(["day", "week", "month"]);
export type UsageHistoryGrouping = z.infer<typeof UsageHistoryGrouping>;

export const UsageHistoryQuery = z.object({
  range: UsageHistoryRange,
  /** Weeks start on Monday. A range is cut to whole days; its first and last group can be short. */
  groupBy: UsageHistoryGrouping,
  /** IANA time zone for days, weeks and months; the engine's own when absent. */
  timeZone: z.string().min(1).optional(),
});
export type UsageHistoryQuery = z.infer<typeof UsageHistoryQuery>;

export const UsageHistoryTokens = z.object({
  /** Uncached input. */
  input: Count,
  /** Output, reasoning included. */
  output: Count,
  cacheRead: Count,
  cacheWrite: Count,
  /** The part of `output` that was reasoning. */
  reasoning: Count,
});
export type UsageHistoryTokens = z.infer<typeof UsageHistoryTokens>;

/** Estimated API cost in USD by token kind. Reasoning is billed as output, so it's inside `output`. */
export const UsageHistoryCost = z.object({
  input: Usd,
  output: Usd,
  cacheRead: Usd,
  cacheWrite: Usd,
  reasoning: Usd,
});
export type UsageHistoryCost = z.infer<typeof UsageHistoryCost>;

export const UsageHistoryAmount = z.object({
  requests: Count,
  tokens: UsageHistoryTokens,
  cost: UsageHistoryCost,
  /** The estimate: input, output, cache read and cache write cost. Never includes unpriced tokens. */
  costUsd: Usd,
  /** Tokens of models the pricing table has no price for: counted, but not in the estimate. */
  unpricedTokens: Count,
});
export type UsageHistoryAmount = z.infer<typeof UsageHistoryAmount>;

export const UsageHistoryShare = z.object({ provider: ProviderId, amount: UsageHistoryAmount });
export type UsageHistoryShare = z.infer<typeof UsageHistoryShare>;

export const UsageHistoryBucket = z.object({
  /** The local day it starts on (`2026-12-21`), or the month (`2026-12`). */
  key: z.string(),
  start: Iso,
  /** Exclusive. */
  end: Iso,
  amount: UsageHistoryAmount,
  /** Each provider's part, for charts stacked by provider. */
  providers: z.array(UsageHistoryShare),
});
export type UsageHistoryBucket = z.infer<typeof UsageHistoryBucket>;

export const UsageHistoryModel = z.object({
  provider: ProviderId,
  model: z.string(),
  /** The pricing table's name for it; null when it has no price. */
  label: z.string().nullable(),
  amount: UsageHistoryAmount,
});
export type UsageHistoryModel = z.infer<typeof UsageHistoryModel>;

export const UsageHistoryProject = z.object({
  /** A Mythra project's name, else the checkout folder's; null for requests logged with no folder. */
  name: z.string().nullable(),
  projectId: ProjectId.nullable(),
  /** Its checkout folder; the project's worktrees, and folders of the same name, count with it. */
  path: z.string().nullable(),
  amount: UsageHistoryAmount,
});
export type UsageHistoryProject = z.infer<typeof UsageHistoryProject>;

/** Where a provider's numbers come from; independent of the range asked for. */
export const UsageHistorySource = z.object({
  provider: ProviderId,
  /**
   * `logs`: the provider program's own logs on this computer, with Mythra's turns they don't hold;
   * `mythra`: only the turns run in Mythra; `none`: no usage record on this computer at all.
   */
  record: z.enum(["logs", "mythra", "none"]),
  requests: Count,
  /** The oldest request on record. */
  since: Iso.nullable(),
});
export type UsageHistorySource = z.infer<typeof UsageHistorySource>;

export const UsageHistory = z.object({
  start: Iso,
  end: Iso,
  timeZone: z.string(),
  groupBy: UsageHistoryGrouping,
  total: UsageHistoryAmount,
  /** Every group in the range, empty ones included, oldest first. */
  buckets: z.array(UsageHistoryBucket),
  /** Largest estimate first, then most tokens. */
  providers: z.array(UsageHistoryShare),
  models: z.array(UsageHistoryModel),
  projects: z.array(UsageHistoryProject),
  sources: z.array(UsageHistorySource),
  pricingTableDate: z.string(),
});
export type UsageHistory = z.infer<typeof UsageHistory>;

/** The history scan (singleton; on the usage topic). */
export const UsageHistoryStatus = z.object({
  state: z.enum(["idle", "scanning"]),
  /** Logs the current (or last) scan reads, and how many it has read. */
  files: Count,
  filesDone: Count,
  /** Requests in the index. */
  requests: Count,
  /** When the last scan finished; null before the first. */
  scannedAt: Iso.nullable(),
  scanMs: Count.nullable(),
  /** Why the last scan stopped short, if it did. */
  error: z.string().nullable(),
});
export type UsageHistoryStatus = z.infer<typeof UsageHistoryStatus>;

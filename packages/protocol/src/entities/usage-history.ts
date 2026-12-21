// The usage history (decisions/0012, protocol.md §5.9): every request the user's AI providers logged
// on this computer, read from their own logs plus Mythra's turns, with an estimated API cost. Read
// with `usage.history`; the scan behind it reports on the usage topic as `usageHistoryStatus`.
import { z } from "zod";
import { ProjectId, ThreadId } from "../ids.ts";
import { Count, Iso, ProviderId } from "../primitives.ts";
import { AccountId } from "./accounts.ts";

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

/**
 * Which requests a history covers (M3.36). Every request is one of two: `apiKey`, billed by the
 * token (a Mythra run whose billing isn't a plan, or any request of a provider that bills only a
 * key), so its cost is money spent; or `subscription`, everything else, whose cost is what it would
 * have been on a key. A provider program's own sessions outside Mythra count as `subscription`
 * unless their provider bills only a key: their logs don't say who paid. The two add up to `all`.
 */
export const UsageHistoryBilling = z.enum(["all", "subscription", "apiKey"]);
export type UsageHistoryBilling = z.infer<typeof UsageHistoryBilling>;

export const UsageHistoryQuery = z.object({
  range: UsageHistoryRange,
  /** Weeks start on Monday. A range is cut to whole days; its first and last group can be short. */
  groupBy: UsageHistoryGrouping,
  /** IANA time zone for days, weeks and months; the engine's own when absent. */
  timeZone: z.string().min(1).optional(),
  /** Only the requests billed this way (M3.36); `all` when absent. */
  billing: UsageHistoryBilling.optional(),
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

/** One Mythra thread's requests (M3.36), from its provider's log or Mythra's own record. */
export const UsageHistoryThread = z.object({
  /** Null: requests in no Mythra thread (sessions outside Mythra, or Mythra work outside one). */
  threadId: ThreadId.nullable(),
  amount: UsageHistoryAmount,
});
export type UsageHistoryThread = z.infer<typeof UsageHistoryThread>;

/**
 * One account's requests (M3.38). `main` is the user's own sign-in. A request logged outside
 * Mythra counts as the account whose folder holds its log; one in a Mythra thread, as the account its
 * turn ran on. An account removed since keeps its id here; the providers topic no longer names it.
 */
export const UsageHistoryAccount = z.object({
  provider: ProviderId,
  account: AccountId,
  amount: UsageHistoryAmount,
});
export type UsageHistoryAccount = z.infer<typeof UsageHistoryAccount>;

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
  /**
   * Who paid for its use outside Mythra (M3.37). `logged`: its logs name the credential, so a session
   * counts as plan or key as they say, and as plan where they don't; `plan`: its logs don't say
   * whether a key paid, so that use counts as plan use; `key`: it bills only a key. Absent from
   * engines before M3.37.
   */
  outside: z.enum(["logged", "plan", "key"]).optional(),
});
export type UsageHistorySource = z.infer<typeof UsageHistorySource>;

export const UsageHistory = z.object({
  start: Iso,
  end: Iso,
  timeZone: z.string(),
  groupBy: UsageHistoryGrouping,
  /** The requests the figures cover, as asked (M3.36): only the costs of `apiKey` are spend. */
  billing: UsageHistoryBilling,
  total: UsageHistoryAmount,
  /** Every group in the range, empty ones included, oldest first. */
  buckets: z.array(UsageHistoryBucket),
  /** Largest estimate first, then most tokens. */
  providers: z.array(UsageHistoryShare),
  models: z.array(UsageHistoryModel),
  projects: z.array(UsageHistoryProject),
  threads: z.array(UsageHistoryThread),
  /** Per provider and account (M3.38), largest first. Absent from engines before M3.38. */
  accounts: z.array(UsageHistoryAccount).optional(),
  /** Independent of the range and the billing asked for. */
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

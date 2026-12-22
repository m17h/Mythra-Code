// Rollups: usage grouped by provider, model, project, thread, local day or local month, always
// split by billing source so estimated spend and subscription "equivalent" never mix in one row.
import type { Billing, UsageAmount, UsageQuery, UsageRow, UsageSummary } from "@mythra/protocol";
import { basisFor, type CostBasis, estimateRecord, type UsageRecord } from "./estimate.ts";
import { normalizeModelId, type PricingTable } from "./pricing.ts";
import {
  dayKey,
  dayPeriod,
  inPeriod,
  monthKey,
  monthPeriod,
  type Period,
  rangePeriod,
} from "./time.ts";

export type RollupKey = "provider" | "model" | "project" | "thread" | "day" | "month";

export interface Rollup {
  readonly keys: Partial<Record<RollupKey, string>>;
  readonly billing: Billing;
  readonly basis: Exclude<CostBasis, "unknown">;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
  /** Sum of the priced records. Null when any record in the row has no price. */
  readonly costUsd: number | null;
  /** Records the table couldn't price. */
  readonly unpricedRecords: number;
  /** Distinct turns (records without a turn id count once each). */
  readonly turns: number;
}

export interface RollupOptions {
  readonly table: PricingTable;
  readonly timeZone: string;
}

function keyOf(r: UsageRecord, k: RollupKey, timeZone: string): string {
  switch (k) {
    case "provider":
      return r.provider;
    case "model":
      return normalizeModelId(r.model);
    case "project":
      return r.projectId ?? "";
    case "thread":
      return r.threadId ?? "";
    case "day":
      return dayKey(new Date(r.at), timeZone);
    case "month":
      return monthKey(new Date(r.at), timeZone);
  }
}

interface Acc {
  keys: Partial<Record<RollupKey, string>>;
  billing: Billing;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  unpricedRecords: number;
  turnIds: Set<string>;
}

export function rollup(
  records: readonly UsageRecord[],
  groupBy: readonly RollupKey[],
  opts: RollupOptions,
): Rollup[] {
  const groups = new Map<string, Acc>();
  for (const r of records) {
    const keys: Partial<Record<RollupKey, string>> = {};
    for (const k of groupBy) keys[k] = keyOf(r, k, opts.timeZone);
    const id = JSON.stringify([r.billing, ...groupBy.map((k) => keys[k])]);
    let acc = groups.get(id);
    if (!acc) {
      acc = {
        keys,
        billing: r.billing,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        costUsd: 0,
        unpricedRecords: 0,
        turnIds: new Set(),
      };
      groups.set(id, acc);
    }
    acc.inputTokens += r.inputTokens;
    acc.outputTokens += r.outputTokens;
    acc.cachedInputTokens += r.cachedInputTokens;
    acc.reasoningTokens += r.reasoningTokens ?? 0;
    const cost = estimateRecord(r, opts.table);
    if (cost.usd === null) acc.unpricedRecords++;
    else acc.costUsd += cost.usd;
    acc.turnIds.add(r.turnId ?? `record:${r.id}`);
  }
  return [...groups.values()].map((a) => ({
    keys: a.keys,
    billing: a.billing,
    basis: basisFor(a.billing),
    inputTokens: a.inputTokens,
    outputTokens: a.outputTokens,
    cachedInputTokens: a.cachedInputTokens,
    reasoningTokens: a.reasoningTokens,
    costUsd: a.unpricedRecords > 0 ? null : a.costUsd,
    unpricedRecords: a.unpricedRecords,
    turns: a.turnIds.size,
  }));
}

export function toUsageAmount(r: Rollup): UsageAmount {
  return {
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    cachedInputTokens: r.cachedInputTokens,
    ...(r.reasoningTokens > 0 ? { reasoningTokens: r.reasoningTokens } : {}),
    estimatedCostUsd: r.costUsd,
    billing: r.billing,
  };
}

function within(records: readonly UsageRecord[], p: Period): UsageRecord[] {
  return records.filter((r) => inPeriod(new Date(r.at), p));
}

/** protocol `usage.query`. */
export function queryUsage(
  records: readonly UsageRecord[],
  query: UsageQuery,
  opts: RollupOptions & { readonly now: Date },
): { rows: UsageRow[]; pricingTableDate: string } {
  const f = query.filter;
  const picked = within(records, rangePeriod(query.range, opts.now, opts.timeZone)).filter(
    (r) =>
      (!f?.provider || r.provider === f.provider) &&
      (!f?.projectId || r.projectId === f.projectId) &&
      (!f?.threadId || r.threadId === f.threadId),
  );
  const rows = rollup(picked, query.groupBy, opts).map((r) => ({
    keys: r.keys,
    amount: toUsageAmount(r),
    turns: r.turns,
  }));
  return { rows, pricingTableDate: opts.table.tableDate };
}

/**
 * One amount over mixed billing. The protocol's `UsageAmount` has a single billing field, so: the
 * tokens cover everything, the dollars cover only real spend (non-subscription) unless everything
 * is subscription, and billing is the common source or "unknown" when mixed.
 */
function combine(rows: readonly Rollup[]): UsageAmount {
  const billings = new Set(rows.map((r) => r.billing));
  const allSubscription = billings.size === 1 && billings.has("subscription");
  const priced = rows.filter((r) => allSubscription || r.billing !== "subscription");
  const unpriced = priced.some((r) => r.costUsd === null);
  const sum = (f: (r: Rollup) => number) => rows.reduce((n, r) => n + f(r), 0);
  const reasoning = sum((r) => r.reasoningTokens);
  return {
    inputTokens: sum((r) => r.inputTokens),
    outputTokens: sum((r) => r.outputTokens),
    cachedInputTokens: sum((r) => r.cachedInputTokens),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
    estimatedCostUsd: unpriced ? null : priced.reduce((n, r) => n + (r.costUsd ?? 0), 0),
    billing: billings.size === 1 ? ([...billings][0] as Billing) : "unknown",
  };
}

/** All of these records as one amount; null when there are none. */
export function totalUsage(
  records: readonly UsageRecord[],
  opts: RollupOptions,
): UsageAmount | null {
  return records.length === 0 ? null : combine(rollup(records, [], opts));
}

/** protocol `UsageSummary` for the usage topic snapshot. */
export function summarize(
  records: readonly UsageRecord[],
  opts: RollupOptions & { readonly now: Date },
): UsageSummary {
  const month = within(records, monthPeriod(opts.now, opts.timeZone));
  const today = within(records, dayPeriod(opts.now, opts.timeZone));
  const byProvider: UsageSummary["byProvider"] = {};
  for (const p of new Set(month.map((r) => r.provider))) {
    byProvider[p] = combine(
      rollup(
        month.filter((r) => r.provider === p),
        [],
        opts,
      ),
    );
  }
  return {
    today: combine(rollup(today, [], opts)),
    month: combine(rollup(month, [], opts)),
    byProvider,
    pricingTableDate: opts.table.tableDate,
  };
}

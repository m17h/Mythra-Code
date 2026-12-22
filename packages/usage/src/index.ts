// @mythra/usage: the pricing table, usage cost estimates, day/month rollups in the user's time zone,
// and spending-limit evaluation for API-key billing.
export {
  basisFor,
  type CostBasis,
  estimateRecord,
  type RecordCost,
  turnTokens,
  type UsageRecord,
  type UsageTokens,
} from "./estimate.ts";
export * as history from "./history/index.ts";
export {
  type BudgetConfig,
  type BudgetSpendEvent,
  type BudgetStatus,
  budgetEvent,
  budgetHeadroom,
  budgetState,
  evaluateBudget,
  evaluateBudgets,
  type LimitOptions,
  reachedBudgetId,
  WARNING_FRACTION,
} from "./limits.ts";
export {
  costUsd,
  findPrice,
  normalizeModelId,
  PRICING_TABLE,
  type PricedTokens,
  PriceEntry,
  PricingTable,
} from "./pricing.ts";
export {
  queryUsage,
  type Rollup,
  type RollupKey,
  type RollupOptions,
  rollup,
  summarize,
  totalUsage,
  toUsageAmount,
} from "./rollup.ts";
export {
  dayKey,
  dayPeriod,
  inPeriod,
  localMidnight,
  monthKey,
  monthPeriod,
  type Period,
  type RangeInput,
  rangePeriod,
} from "./time.ts";

export const packageName = "@mythra/usage";

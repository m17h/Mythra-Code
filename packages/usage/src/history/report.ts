// Turns grouped usage-history rows into the `usage.history` answer: an estimated API cost for every
// token kind, priced on the date of each group, with models the table doesn't know kept apart as
// "no price" (never $0), and breakdowns by provider, model, project, Mythra thread and account. A
// billing filter keeps the requests one way of paying covers; the two ways add up to all of them.
import {
  type AccountId,
  MAIN_ACCOUNT,
  type ProjectId,
  type ProviderId,
  type ThreadId,
  type UsageHistory,
  type UsageHistoryAmount,
  type UsageHistoryBilling,
  type UsageHistoryGrouping,
  type UsageHistoryProject,
  type UsageHistoryShare,
  type UsageHistorySource,
} from "@mythra/protocol";
import { findPrice, type PriceEntry, type PricingTable } from "../pricing.ts";
import type { HistoryBilling } from "./billing.ts";
import type { BucketSpan } from "./range.ts";

/** Requests summed by group, bucket, provider, model and project, as the store returns them. */
export interface HistoryGroup {
  /** Index into the buckets. */
  readonly bucket: number;
  readonly provider: string;
  readonly model: string;
  /** The project folder key (a checkout's path), or null when the log named no folder. */
  readonly project: string | null;
  /** Who paid (billing.ts). */
  readonly billing: HistoryBilling;
  /** The Mythra thread the requests ran in; null outside one. */
  readonly thread: string | null;
  /** The account they ran on (M3.38); null or absent for the user's own sign-in. */
  readonly account?: string | null | undefined;
  readonly requests: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWriteLong: number;
  readonly reasoning: number;
}

export interface ProjectName {
  readonly name: string;
  readonly projectId: ProjectId | null;
}

export interface HistoryInput {
  readonly buckets: readonly BucketSpan[];
  readonly groups: readonly HistoryGroup[];
  readonly table: PricingTable;
  readonly timeZone: string;
  readonly groupBy: UsageHistoryGrouping;
  /** How a project folder key is shown: a Mythra project's name, else the folder's. */
  readonly projectName: (key: string) => ProjectName;
  readonly sources: readonly UsageHistorySource[];
  /** The requests to count; `all` when absent. */
  readonly billing?: UsageHistoryBilling | undefined;
}

/**
 * A price for a history row. Beyond the table's own lookup, a model OpenRouter routed is priced
 * by its maker's entry (`anthropic/claude-opus-5.5` as Claude's `claude-opus-5-5`), and OpenRouter's
 * `:free` variants cost nothing.
 */
export function historyPrice(
  table: PricingTable,
  provider: string,
  model: string,
  at: Date,
): PriceEntry | null {
  const direct = findPrice(table, provider as ProviderId, model, at);
  if (direct || provider !== "openrouter") return direct;
  const id = model.trim().toLowerCase();
  if (id.endsWith(":free")) return free(table, model);
  const slash = id.indexOf("/");
  const vendor = id.slice(0, slash);
  const rest = id.slice(slash + 1);
  if (vendor === "anthropic") return findPrice(table, "claude", rest.replace(/\./g, "-"), at);
  if (vendor === "openai") return findPrice(table, "codex", rest, at);
  return null;
}

function free(table: PricingTable, model: string): PriceEntry {
  return {
    provider: "openrouter",
    model,
    label: model,
    effectiveFrom: null,
    verifiedOn: table.tableDate,
    estimate: false,
    sourceUrl: "https://openrouter.ai/models",
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };
}

interface Acc {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  costReasoning: number;
  unpriced: number;
}

const acc = (): Acc => ({
  requests: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  costInput: 0,
  costOutput: 0,
  costCacheRead: 0,
  costCacheWrite: 0,
  costReasoning: 0,
  unpriced: 0,
});

/** One group's contribution: its tokens and, when priced, its cost by kind. */
function priced(g: HistoryGroup, p: PriceEntry | null): Acc {
  const a = acc();
  a.requests = g.requests;
  a.input = g.input;
  a.output = g.output;
  a.cacheRead = g.cacheRead;
  a.cacheWrite = g.cacheWrite + g.cacheWriteLong;
  a.reasoning = g.reasoning;
  if (!p) {
    a.unpriced = g.input + g.output + g.cacheRead + g.cacheWrite + g.cacheWriteLong;
    return a;
  }
  const m = 1_000_000;
  a.costInput = (g.input * p.input) / m;
  a.costOutput = (g.output * p.output) / m;
  a.costCacheRead = (g.cacheRead * p.cacheRead) / m;
  a.costCacheWrite =
    (g.cacheWrite * p.cacheWrite + g.cacheWriteLong * (p.cacheWriteLong ?? p.cacheWrite)) / m;
  a.costReasoning = (g.reasoning * p.output) / m;
  return a;
}

function add(into: Acc, a: Acc): void {
  for (const k of Object.keys(a) as (keyof Acc)[]) into[k] += a[k];
}

function amount(a: Acc): UsageHistoryAmount {
  const cost = {
    input: a.costInput,
    output: a.costOutput,
    cacheRead: a.costCacheRead,
    cacheWrite: a.costCacheWrite,
    reasoning: a.costReasoning,
  };
  return {
    requests: a.requests,
    tokens: {
      input: a.input,
      output: a.output,
      cacheRead: a.cacheRead,
      cacheWrite: a.cacheWrite,
      reasoning: a.reasoning,
    },
    cost,
    costUsd: cost.input + cost.output + cost.cacheRead + cost.cacheWrite,
    unpricedTokens: a.unpriced,
  };
}

const tokensOf = (a: UsageHistoryAmount) =>
  a.tokens.input + a.tokens.output + a.tokens.cacheRead + a.tokens.cacheWrite;
/** Largest estimate first, then most tokens. */
const byWeight = (x: { amount: UsageHistoryAmount }, y: { amount: UsageHistoryAmount }) =>
  y.amount.costUsd - x.amount.costUsd || tokensOf(y.amount) - tokensOf(x.amount);

function getOr<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let v = map.get(key);
  if (v === undefined) {
    v = make();
    map.set(key, v);
  }
  return v;
}

export function buildHistory(input: HistoryInput): UsageHistory {
  const { buckets, table } = input;
  const billing = input.billing ?? "all";
  const total = acc();
  const perBucket = buckets.map(() => ({ all: acc(), providers: new Map<string, Acc>() }));
  const providers = new Map<string, Acc>();
  const models = new Map<
    string,
    { provider: string; model: string; label: string | null; a: Acc }
  >();
  const projects = new Map<string, { name: ProjectName | null; path: string | null; a: Acc }>();
  /** By thread id; "" for requests outside a Mythra thread. */
  const threads = new Map<string, Acc>();
  const accounts = new Map<string, { provider: string; account: string; a: Acc }>();
  const prices = new Map<string, PriceEntry | null>();

  for (const g of input.groups) {
    const span = buckets[g.bucket];
    const b = perBucket[g.bucket];
    if (!span || !b || (billing !== "all" && g.billing !== billing)) continue;
    const priceKey = `${g.provider}\n${g.model}\n${span.start.toISOString().slice(0, 10)}`;
    const p = getOr(prices, priceKey, () => historyPrice(table, g.provider, g.model, span.start));
    const a = priced(g, p);
    add(total, a);
    add(b.all, a);
    add(getOr(b.providers, g.provider, acc), a);
    add(getOr(providers, g.provider, acc), a);
    // One row per priced model: an alias (`opus`) or a dated id adds up under the table's id. A
    // model OpenRouter routed keeps its own id, priced by its maker's entry.
    const id = p && p.provider === g.provider ? p.model : g.model;
    const m = getOr(models, `${g.provider}\n${id}`, () => ({
      provider: g.provider,
      model: id,
      label: p?.label ?? null,
      a: acc(),
    }));
    m.label ??= p?.label ?? null;
    add(m.a, a);
    // Projects of one name add up: a checkout and its worktrees, or the same project in two places.
    const name = g.project === null ? null : input.projectName(g.project);
    const key = name ? `${name.projectId ?? ""}\n${name.name.toLowerCase()}` : "";
    const proj = getOr(projects, key, () => ({ name, path: g.project, a: acc() }));
    if (name?.projectId && !proj.name?.projectId) proj.name = name;
    add(proj.a, a);
    add(getOr(threads, g.thread ?? "", acc), a);
    const account = g.account ?? MAIN_ACCOUNT;
    add(
      getOr(accounts, `${g.provider}\n${account}`, () => ({
        provider: g.provider,
        account,
        a: acc(),
      })).a,
      a,
    );
  }

  const shares = (m: Map<string, Acc>): UsageHistoryShare[] =>
    [...m]
      .map(([provider, a]) => ({ provider: provider as ProviderId, amount: amount(a) }))
      .sort(byWeight);

  return {
    start: (buckets[0]?.start ?? new Date(0)).toISOString(),
    end: (buckets[buckets.length - 1]?.end ?? new Date(0)).toISOString(),
    timeZone: input.timeZone,
    groupBy: input.groupBy,
    billing,
    total: amount(total),
    buckets: buckets.map((s, i) => ({
      key: s.key,
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      amount: amount(perBucket[i]?.all ?? acc()),
      providers: shares(perBucket[i]?.providers ?? new Map()),
    })),
    providers: shares(providers),
    models: [...models.values()]
      .map((m) => ({
        provider: m.provider as ProviderId,
        model: m.model,
        label: m.label,
        amount: amount(m.a),
      }))
      .sort(byWeight),
    projects: [...projects.values()]
      .map(
        (p): UsageHistoryProject => ({
          name: p.name?.name ?? null,
          projectId: p.name?.projectId ?? null,
          path: p.path,
          amount: amount(p.a),
        }),
      )
      .sort(byWeight),
    threads: [...threads]
      .map(([id, a]) => ({ threadId: id ? (id as ThreadId) : null, amount: amount(a) }))
      .sort(byWeight),
    accounts: [...accounts.values()]
      .map((x) => ({
        provider: x.provider as ProviderId,
        account: x.account as AccountId,
        amount: amount(x.a),
      }))
      .sort(byWeight),
    sources: [...input.sources],
    pricingTableDate: table.tableDate,
  };
}

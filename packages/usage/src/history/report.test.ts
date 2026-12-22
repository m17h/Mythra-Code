// The usage history's ranges and estimate (decisions/0012): groups follow the user's local days
// across DST and half-hour zones, any from–to works with no cap on how far back, and a model with
// no price shows its tokens as "no price", never as $0 inside the estimate. Subscription and API
// key split every request, so the two add up to all (M3.36).
import type { UsageHistoryAmount, UsageHistoryBilling } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { PRICING_TABLE, type PricingTable } from "../pricing.ts";
import { type SessionTurn, turnAt, uniform } from "./billing.ts";
import { bucketOf, historyBuckets, historyPeriod, MAX_BUCKETS } from "./range.ts";
import { buildHistory, type HistoryGroup } from "./report.ts";

const iso = (d: Date) => d.toISOString();

describe("ranges and groups", () => {
  it("keeps local days in New York across the March DST change", () => {
    const tz = "America/New_York";
    const now = new Date("2026-03-09T15:00:00Z");
    const days = historyBuckets(historyPeriod({ preset: "7d" }, now, tz, null), "day", tz);
    expect(days.map((d) => d.key)).toEqual([
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
    ]);
    const dst = days.find((d) => d.key === "2026-03-08");
    expect(dst && dst.end.getTime() - dst.start.getTime()).toBe(23 * 3_600_000);
    // 23:30 on Saturday the 7th in New York is already the 8th in UTC.
    expect(days[bucketOf(days, Date.parse("2026-03-08T04:30:00Z"))]?.key).toBe("2026-03-07");
    expect(days[bucketOf(days, Date.parse("2026-03-08T05:30:00Z"))]?.key).toBe("2026-03-08");
  });

  it("starts the day at local midnight in a half-hour zone", () => {
    const tz = "Asia/Kolkata";
    const days = historyBuckets(
      historyPeriod({ from: "2026-12-20", to: "2026-12-21" }, new Date(), tz, null),
      "day",
      tz,
    );
    expect(days.map((d) => [d.key, iso(d.start)])).toEqual([
      ["2026-12-20", "2026-12-19T18:30:00.000Z"],
      ["2026-12-21", "2026-12-20T18:30:00.000Z"],
    ]);
    expect(days[bucketOf(days, Date.parse("2026-12-20T18:45:00Z"))]?.key).toBe("2026-12-21");
  });

  it("covers a custom range day for day, any length, in weeks from Monday or months", () => {
    const tz = "UTC";
    const period = historyPeriod({ from: "2024-02-27", to: "2026-12-21" }, new Date(), tz, null);
    expect([iso(period.start), iso(period.end)]).toEqual([
      "2024-02-27T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
    ]);
    const weeks = historyBuckets(period, "week", tz);
    // Tuesday the 27th starts a short first week; every later one starts on a Monday.
    expect(weeks[0]).toMatchObject({ key: "2024-02-27", end: new Date("2024-03-04T00:00:00Z") });
    expect(weeks.slice(1).every((w) => w.start.getUTCDay() === 1)).toBe(true);
    const months = historyBuckets(period, "month", tz);
    expect([months[0]?.key, months.length, months.at(-1)?.key]).toEqual(["2024-02", 35, "2026-12"]);
    expect(historyBuckets(period, "day", tz)).toHaveLength(1029);
    expect(() =>
      historyPeriod({ from: "2026-12-21", to: "2026-12-20" }, new Date(), tz, null),
    ).toThrow(RangeError);
    const long = historyPeriod({ from: "2020-01-01", to: "2026-12-21" }, new Date(), tz, null);
    expect(() => historyBuckets(long, "day", tz)).toThrow(`more than ${MAX_BUCKETS}`);
  });

  it("resolves last month, this year and all time in the user's zone", () => {
    const tz = "Europe/Berlin";
    const now = new Date("2026-01-10T12:00:00Z");
    const last = historyPeriod({ preset: "lastMonth" }, now, tz, null);
    expect([iso(last.start), iso(last.end)]).toEqual([
      "2025-11-30T23:00:00.000Z",
      "2025-12-31T23:00:00.000Z",
    ]);
    expect(iso(historyPeriod({ preset: "year" }, now, tz, null).start)).toBe(
      "2025-12-31T23:00:00.000Z",
    );
    const all = historyPeriod({ preset: "all" }, now, tz, new Date("2024-06-05T22:30:00Z"));
    expect(iso(all.start)).toBe("2024-06-05T22:00:00.000Z");
    expect(iso(all.end)).toBe("2026-01-10T23:00:00.000Z");
  });
});

const g = (o: Partial<HistoryGroup>): HistoryGroup => ({
  bucket: 0,
  provider: "claude",
  model: "claude-opus-5-5",
  project: null,
  billing: "subscription",
  thread: null,
  requests: 1,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWriteLong: 0,
  reasoning: 0,
  ...o,
});

const table: PricingTable = {
  tableDate: "2026-12-19",
  currency: "USD",
  entries: [
    {
      provider: "claude",
      model: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      effectiveFrom: null,
      verifiedOn: "2026-12-19",
      estimate: false,
      sourceUrl: "https://example.com/pricing",
      input: 5,
      output: 25,
      cacheRead: 0.5,
      cacheWrite: 6.25,
      cacheWriteLong: 10,
    },
  ],
};

describe("the estimate", () => {
  const buckets = historyBuckets(
    historyPeriod({ preset: "today" }, new Date("2026-12-21T12:00:00Z"), "UTC", null),
    "day",
    "UTC",
  );
  const build = (groups: HistoryGroup[], t: PricingTable = table, billing?: UsageHistoryBilling) =>
    buildHistory({
      buckets,
      groups,
      table: t,
      timeZone: "UTC",
      groupBy: "day",
      projectName: (key) => ({ name: key.split("/").pop() ?? key, projectId: null }),
      sources: [],
      billing,
    });

  it("prices every token kind, reasoning inside output and long cache writes at their rate", () => {
    const h = build([
      g({
        input: 1_000_000,
        output: 1_000_000,
        reasoning: 400_000,
        cacheRead: 1_000_000,
        cacheWrite: 1_000_000,
        cacheWriteLong: 1_000_000,
      }),
    ]);
    expect(h.total.cost).toEqual({
      input: 5,
      output: 25,
      cacheRead: 0.5,
      cacheWrite: 16.25,
      reasoning: 10,
    });
    expect(h.total.costUsd).toBe(46.75);
    expect(h.total.tokens.cacheWrite).toBe(2_000_000);
  });

  it("keeps a model with no price out of the estimate and says so, never $0", () => {
    const h = build([
      g({ input: 1_000_000 }),
      g({ provider: "codex", model: "codex-auto-review", input: 700, output: 50 }),
    ]);
    expect(h.total.costUsd).toBe(5);
    expect(h.total.unpricedTokens).toBe(750);
    const unknown = h.models.find((m) => m.model === "codex-auto-review");
    expect(unknown).toMatchObject({ label: null, amount: { costUsd: 0, unpricedTokens: 750 } });
    expect(h.models.find((m) => m.model === "claude-opus-5-5")?.amount.unpricedTokens).toBe(0);
  });

  it("adds a model's alias and dated ids up under one row", () => {
    const h = build(
      [
        g({ model: "haiku", input: 1 }),
        g({ model: "claude-haiku-5-5", input: 2 }),
        g({ model: "claude-haiku-4-5-20251001", input: 4 }),
      ],
      PRICING_TABLE,
    );
    expect(h.models.map((m) => [m.model, m.amount.requests, m.amount.tokens.input])).toEqual([
      ["claude-haiku-4-5", 1, 4],
      ["claude-haiku-5-5", 2, 3],
    ]);
  });

  it("prices a model OpenRouter routed by its maker's entry, and its free variants at nothing", () => {
    const h = build(
      [
        g({ provider: "openrouter", model: "anthropic/claude-opus-5.5", input: 1_000_000 }),
        g({ provider: "openrouter", model: "openai/gpt-oss-120b:free", input: 1_000_000 }),
        g({ provider: "openrouter", model: "mistralai/unknown-model", input: 10 }),
      ],
      PRICING_TABLE,
    );
    const of = (m: string) => h.models.find((x) => x.model === m)?.amount;
    expect(of("anthropic/claude-opus-5.5")?.costUsd).toBeGreaterThan(0);
    expect(of("anthropic/claude-opus-5.5")?.unpricedTokens).toBe(0);
    expect(of("openai/gpt-oss-120b:free")).toMatchObject({ costUsd: 0, unpricedTokens: 0 });
    expect(of("mistralai/unknown-model")?.unpricedTokens).toBe(10);
  });

  it("adds a project's folders up under one name and keeps requests with no folder apart", () => {
    const h = build([
      g({ project: "/src/app", input: 10 }),
      g({ project: "/wt/app", input: 5, model: "claude-haiku-x" }),
      g({ project: null, input: 1 }),
    ]);
    expect(h.projects.map((p) => [p.name, p.amount.tokens.input])).toEqual([
      ["app", 15],
      [null, 1],
    ]);
  });

  it("splits every request into subscription or API key, and the two add up to all", () => {
    const groups = [
      g({ billing: "apiKey", thread: "thr_A", input: 1_000_000, cacheWriteLong: 2_000 }),
      g({ input: 3_000, output: 2_000, reasoning: 500, project: "/src/app" }),
      g({ billing: "apiKey", provider: "openrouter", model: "anthropic/claude-opus-5.5" }),
      g({ billing: "apiKey", provider: "codex", model: "codex-auto-review", input: 700 }),
      g({ thread: "thr_A", output: 1_000, cacheRead: 9_000 }),
    ];
    const all = build(groups, PRICING_TABLE);
    const key = build(groups, PRICING_TABLE, "apiKey");
    const plan = build(groups, PRICING_TABLE, "subscription");
    expect([all.billing, key.billing, plan.billing]).toEqual(["all", "apiKey", "subscription"]);
    /** Two amounts add up to a third: counts exactly, dollars to the billionth. */
    const addsUp = (x: UsageHistoryAmount, y: UsageHistoryAmount, sum: UsageHistoryAmount) => {
      expect(x.requests + y.requests).toBe(sum.requests);
      expect(x.unpricedTokens + y.unpricedTokens).toBe(sum.unpricedTokens);
      for (const k of Object.keys(sum.tokens) as (keyof typeof sum.tokens)[]) {
        expect(x.tokens[k] + y.tokens[k]).toBe(sum.tokens[k]);
        expect(x.cost[k] + y.cost[k]).toBeCloseTo(sum.cost[k], 9);
      }
      expect(x.costUsd + y.costUsd).toBeCloseTo(sum.costUsd, 9);
    };
    addsUp(key.total, plan.total, all.total);
    expect(key.total).toMatchObject({ requests: 3, unpricedTokens: 700 });
    expect(key.total.costUsd).toBeGreaterThan(plan.total.costUsd);
    expect(plan.total.requests).toBe(2);
    const zero = build([], PRICING_TABLE).total;
    const share = (h: typeof all, id: string) =>
      h.providers.find((p) => p.provider === id)?.amount ?? zero;
    for (const id of ["claude", "codex", "openrouter"]) {
      addsUp(share(key, id), share(plan, id), share(all, id));
    }
    // The thread breakdown follows the filter; requests outside a thread are one row.
    const threads = (h: typeof all) =>
      h.threads
        .map((t) => [t.threadId, t.amount.requests])
        .sort((a, b) => String(b[0]).localeCompare(String(a[0])));
    expect(threads(all)).toEqual([
      ["thr_A", 2],
      [null, 3],
    ]);
    expect(threads(key)).toEqual([
      ["thr_A", 1],
      [null, 2],
    ]);
    expect(threads(plan)).toEqual([
      ["thr_A", 1],
      [null, 1],
    ]);
  });

  it("gives a logged request the billing of the Mythra turn it ran in", () => {
    // A thread on the plan, switched to an API key for its third turn, in one provider session.
    const turns: SessionTurn[] = [
      { start: 1_000, billing: "subscription", thread: "thr_A", account: null },
      { start: 5_000, billing: "subscription", thread: "thr_A", account: null },
      { start: 9_000, billing: "apiKey", thread: "thr_A", account: null },
    ];
    expect(uniform(turns)).toBe(false);
    expect(uniform(turns.slice(0, 2))).toBe(true);
    expect(turnAt(turns, 9_000)?.billing).toBe("apiKey");
    // A background sub-agent's request after its turn ended, until the next turn starts.
    expect(turnAt(turns, 8_999)?.billing).toBe("subscription");
    expect(turnAt(turns, 60_000)?.billing).toBe("apiKey");
    // Logged before any turn started (clocks a hair apart): the first turn's.
    expect(turnAt(turns, 900)?.start).toBe(1_000);
  });

  it("counts a conversation carried to another account as the account each turn ran on", () => {
    // M3.38: the user moved the thread from their own sign-in to Work, keeping the session, so
    // both folders log its first requests. The turns say which account each request ran on.
    const turns: SessionTurn[] = [
      { start: 1_000, billing: "subscription", thread: "thr_A", account: null },
      { start: 9_000, billing: "subscription", thread: "thr_A", account: "k7q2m9xa" },
    ];
    expect(uniform(turns)).toBe(false);
    expect(turnAt(turns, 4_000)?.account).toBeNull();
    expect(turnAt(turns, 9_500)?.account).toBe("k7q2m9xa");
    const h = build([
      g({ input: 10 }),
      g({ account: "k7q2m9xa", input: 5 }),
      g({ account: "main", input: 1 }),
      g({ provider: "codex", model: "gpt-5.5", account: "p4w8n2cd", input: 2 }),
    ]);
    expect(h.accounts?.map((a) => [a.provider, a.account, a.amount.tokens.input])).toEqual([
      ["claude", "main", 11],
      ["claude", "k7q2m9xa", 5],
      ["codex", "p4w8n2cd", 2],
    ]);
  });
});

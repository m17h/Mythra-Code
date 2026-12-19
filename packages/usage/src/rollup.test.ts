// Rollups and the estimator on the fixture records. Guards: local-day and local-month bucketing in
// the user's zone (including a DST day), billing never mixing in one row, subscription usage priced
// as "equivalent", unknown prices staying null, one turn counted once, and cumulative usage reports.
import type { ThreadId } from "@mythra/protocol";
import type { TokenUsage } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { estimateRecord, turnTokens, type UsageRecord } from "./estimate.ts";
import fixture from "./fixtures/usage-records.json" with { type: "json" };
import { PRICING_TABLE } from "./pricing.ts";
import { queryUsage, rollup, summarize } from "./rollup.ts";
import { dayPeriod } from "./time.ts";

const records = fixture.records as readonly UsageRecord[];
const now = new Date("2026-12-19T20:00:00.000Z");
const LA = { table: PRICING_TABLE, timeZone: "America/Los_Angeles", now };
const UTC = { ...LA, timeZone: "UTC" };
const byId = (id: string) => records.find((r) => r.id === id) as UsageRecord;
const cost = (n: number | null | undefined) => (n == null ? n : Math.round(n * 1e6) / 1e6);

describe("estimateRecord", () => {
  it("labels API-key cost estimated, subscription equivalent, unlisted model unknown", () => {
    const api = estimateRecord(byId("r1"), PRICING_TABLE);
    const sub = estimateRecord(byId("r3"), PRICING_TABLE);
    const unknown = estimateRecord(byId("r4"), PRICING_TABLE);
    expect([api.basis, cost(api.usd)]).toEqual(["estimated", 1]);
    expect([sub.basis, cost(sub.usd)]).toEqual(["equivalent", 3.2]);
    expect([unknown.basis, unknown.usd]).toEqual(["unknown", null]);
  });
});

describe("rollup", () => {
  it("buckets days and months in the given zone", () => {
    const claude = records.filter((r) => r.provider === "claude");
    const days = (tz: string) =>
      Object.fromEntries(
        rollup(claude, ["day"], { ...LA, timeZone: tz }).map((r) => [r.keys.day, cost(r.costUsd)]),
      );
    expect(days("America/Los_Angeles")).toEqual({
      "2026-11-30": 3, // r5 + r7 (23:00 local on Nov 30)
      "2026-12-01": 1,
      "2026-12-18": 1, // r1 (23:30 local)
      "2026-12-19": 1.8,
    });
    expect(days("UTC")).toEqual({ "2026-11-30": 2, "2026-12-01": 2, "2026-12-19": 2.8 });

    const months = (tz: string) =>
      rollup(claude, ["month"], { ...LA, timeZone: tz }).map((r) => [
        r.keys.month,
        cost(r.costUsd),
      ]);
    expect(months("America/Los_Angeles")).toEqual([
      ["2026-12", 3.8],
      ["2026-11", 3],
    ]);
    expect(months("UTC")).toEqual([
      ["2026-12", 4.8],
      ["2026-11", 2],
    ]);
  });

  it("keeps billing sources apart and counts a turn's two reports as one turn", () => {
    const rows = rollup(records, ["thread"], LA);
    const t2 = rows.filter((r) => r.keys.thread === "t2");
    expect(t2.map((r) => [r.billing, r.basis, cost(r.costUsd), r.unpricedRecords])).toEqual([
      ["subscription", "equivalent", 3.2, 0],
      ["apiKey", "estimated", null, 1],
    ]);
    const t1 = rows.find((r) => r.keys.thread === "t1");
    expect([t1?.turns, cost(t1?.costUsd)]).toEqual([2, 2.8]);
  });
});

describe("queryUsage and summarize", () => {
  it("answers usage.query for today in the user's zone", () => {
    const { rows, pricingTableDate } = queryUsage(
      records,
      { range: "today", groupBy: ["provider", "model"] },
      LA,
    );
    expect(pricingTableDate).toBe("2026-12-19");
    expect(
      rows.map((r) => [r.keys.model, r.amount.billing, cost(r.amount.estimatedCostUsd)]),
    ).toEqual([
      ["claude-opus-5-5", "apiKey", 1.8], // "[1m]" and plain ids are one model
      ["gpt-6.2-sol", "subscription", 3.2],
      ["gpt-9-unreleased", "apiKey", null],
    ]);
  });

  it("filters by thread over a 30-day window", () => {
    const { rows } = queryUsage(
      records,
      { range: "30d", groupBy: ["day"], filter: { threadId: "t3" as ThreadId } },
      UTC,
    );
    expect(rows.map((r) => [r.keys.day, r.turns])).toEqual([
      ["2026-11-30", 1],
      ["2026-12-01", 2],
    ]);
  });

  it("summarizes spend without folding subscription equivalents into it", () => {
    const s = summarize(records, LA);
    expect(s.today.billing).toBe("unknown"); // apiKey and subscription mixed
    expect(s.today.estimatedCostUsd).toBeNull(); // r4's model has no price
    expect(s.today.inputTokens).toBe(1_205_000);
    expect([s.byProvider.claude?.billing, cost(s.byProvider.claude?.estimatedCostUsd)]).toEqual([
      "apiKey",
      3.8,
    ]);
    const subOnly = summarize(
      records.filter((r) => r.id === "r3"),
      LA,
    );
    expect([subOnly.month.billing, cost(subOnly.month.estimatedCostUsd)]).toEqual([
      "subscription",
      3.2,
    ]);
  });
});

describe("time zones", () => {
  it("gives the 23-hour local day when daylight saving starts", () => {
    const p = dayPeriod(new Date("2026-03-08T12:00:00.000Z"), "America/Los_Angeles");
    expect([p.start.toISOString(), p.end.toISOString()]).toEqual([
      "2026-03-08T08:00:00.000Z",
      "2026-03-09T07:00:00.000Z",
    ]);
  });
});

describe("turnTokens", () => {
  const usage = (over: Partial<TokenUsage>): TokenUsage => ({
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    costUsdHint: null,
    scope: "cumulative",
    ...over,
  });

  it("subtracts the previous cumulative total, and restarts when a counter drops", () => {
    const prev = { inputTokens: 100, outputTokens: 50, cachedInputTokens: 1000 };
    expect(
      turnTokens(usage({ inputTokens: 130, outputTokens: 80, cachedInputTokens: 1500 }), prev),
    ).toEqual({
      inputTokens: 30,
      outputTokens: 30,
      cachedInputTokens: 500,
    });
    const fresh = usage({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 2000 });
    expect(turnTokens(fresh, prev)).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 2000,
    });
    expect(turnTokens({ ...fresh, scope: "turn" }, prev).inputTokens).toBe(10);
  });
});

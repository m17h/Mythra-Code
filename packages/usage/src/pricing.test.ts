// The pricing table and lookup. Guards: a reported model id (snapshot date, `[1m]`, routing prefix)
// finding its row; an unknown model staying unknown instead of $0; dated prices; and table hygiene
// so a careless edit (duplicate row, missing source, stale date) fails the check.
import { describe, expect, it } from "vitest";
import {
  costUsd,
  findPrice,
  normalizeModelId,
  PRICING_TABLE,
  type PriceEntry,
  type PricingTable,
} from "./pricing.ts";

const at = new Date("2026-12-19T12:00:00.000Z");

describe("findPrice", () => {
  it.each([
    ["claude", "claude-opus-5-5[1m]", "claude-opus-5-5"],
    ["claude", "claude-haiku-4-5-20251001", "claude-haiku-4-5"],
    ["claude", "anthropic/claude-sonnet-5-5", "claude-sonnet-5-5"],
    // On an API key Claude Code lists only its aliases, so usage is recorded by alias (CLAUDE-076).
    ["claude", "opus", "claude-opus-5-5"],
    ["claude", "haiku", "claude-haiku-5-5"],
    ["codex", "GPT-5.3-Codex", "gpt-5.3-codex"],
    ["codex", "openai/gpt-6.2-sol-2026-11-01", "gpt-6.2-sol"],
  ] as const)("%s %s → %s", (provider, reported, id) => {
    expect(findPrice(PRICING_TABLE, provider, reported, at)?.model).toBe(id);
  });

  it("gives an alias to the model it stood for on the usage date", () => {
    const later = new Date("2026-12-22T12:00:00.000Z");
    expect(findPrice(PRICING_TABLE, "claude", "opus", later)?.model).toBe("claude-opus-5-6");
    expect(findPrice(PRICING_TABLE, "claude", "claude-opus-5-5", later)?.model).toBe(
      "claude-opus-5-5",
    );
  });

  it("knows nothing about an unlisted model or the wrong provider", () => {
    expect(findPrice(PRICING_TABLE, "codex", "gpt-9-unreleased", at)).toBeNull();
    expect(findPrice(PRICING_TABLE, "codex", "claude-opus-5-5", at)).toBeNull();
  });

  it("picks the entry in force on the usage date", () => {
    const base = PRICING_TABLE.entries.find((e) => e.model === "claude-sonnet-5") as PriceEntry;
    const table: PricingTable = {
      ...PRICING_TABLE,
      entries: [
        { ...base, effectiveFrom: null, input: 2 },
        { ...base, effectiveFrom: "2027-01-01", input: 3 },
      ],
    };
    const price = (iso: string) =>
      findPrice(table, "claude", "claude-sonnet-5", new Date(iso))?.input;
    expect(price("2026-12-31T23:59:59.000Z")).toBe(2);
    expect(price("2027-01-01T00:00:00.000Z")).toBe(3);
  });
});

describe("costUsd", () => {
  it("prices each token class at its own rate", () => {
    const opus = findPrice(PRICING_TABLE, "claude", "claude-opus-5-5", at) as PriceEntry;
    const M = 1_000_000;
    const usd = costUsd(
      {
        inputTokens: M,
        outputTokens: M,
        cachedInputTokens: M,
        cacheWriteTokens: M,
        cacheWriteLongTokens: M,
      },
      opus,
    );
    expect(usd).toBeCloseTo(4 + 20 + 0.2 + 5 + 8, 9);
  });
});

describe("the bundled table", () => {
  const SOURCES = [
    "https://platform.claude.com/docs/en/about-claude/pricing",
    "https://developers.openai.com/api/docs/pricing",
  ];

  it("has one row per model and date, each sourced, verified no later than the table date", () => {
    const seen = new Set<string>();
    for (const e of PRICING_TABLE.entries) {
      const id = `${e.provider}/${e.model}@${e.effectiveFrom ?? "launch"}`;
      expect(seen.has(id), id).toBe(false);
      seen.add(id);
      expect(normalizeModelId(e.model), id).toBe(e.model);
      expect(SOURCES, id).toContain(e.sourceUrl);
      expect(e.verifiedOn <= PRICING_TABLE.tableDate, id).toBe(true);
      expect(e.cacheRead <= e.input && e.input <= e.output, id).toBe(true);
    }
  });
});

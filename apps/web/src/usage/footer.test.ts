// The sidebar's Usage figure (decisions/0017, F2). It read "$0.00 today" for everyone on a Claude or
// ChatGPT plan, whose work isn't billed by the token.
import { describe, expect, it } from "vitest";
import {
  API_SPEND_PIN,
  apiSpend,
  type FooterProvider,
  footerFigure,
  planGroups,
  threadFigure,
} from "./footer.ts";
import type { PoolLimit } from "./pooled.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const limit = (
  provider: string,
  window: string,
  usedPercent: number | null,
  account?: string,
): PoolLimit => ({ provider, window, usedPercent, ...(account ? { account } : {}) });
const claude5h = limit("claude", "5h", 12);
const claudeWeek = limit("claude", "weekly", 70);
const codex5h = limit("codex", "5h", 38);
const codexWeek = limit("codex", "weekly", 44);
const plans = [claude5h, claudeWeek, codex5h, codexWeek];

const says = (
  limits: readonly PoolLimit[],
  o: {
    usd?: number | null;
    pinned?: string;
    providers?: FooterProvider[];
    show?: "remaining" | "used";
  } = {},
) => {
  const providers = o.providers ?? [{ id: "claude" }, { id: "codex" }];
  const groups = planGroups(limits, providers, o.show ?? "remaining", NOW);
  const f = footerFigure(groups, o.usd ?? null, o.pinned ?? null);
  if (f?.kind !== "plan") return f && `api ${f.usd}`;
  const who = [f.group.provider, f.group.account].filter(Boolean).join(" ");
  return `${who} ${f.line.label} ${f.line.share.text}`;
};

describe("the sidebar's Usage figure", () => {
  it("counts only what an API key was billed as spend, never a plan's price or a $0", () => {
    expect(apiSpend({ billing: "subscription", estimatedCostUsd: 31.5 })).toBeNull();
    expect(apiSpend({ billing: "apiKey", estimatedCostUsd: 0 })).toBeNull();
    expect(apiSpend({ billing: "apiKey", estimatedCostUsd: null })).toBeNull();
    expect(apiSpend({ billing: "cloud", estimatedCostUsd: 3 })).toBeNull();
    expect(apiSpend(undefined)).toBeNull();
    expect(apiSpend({ billing: "apiKey", estimatedCostUsd: 1.2 })).toBe(1.2);
    // Plan and key use mixed: the dollars leave the plan's out (packages/usage, combine).
    expect(apiSpend({ billing: "unknown", estimatedCostUsd: 0.4 })).toBe(0.4);
  });

  it("is the tightest 5-hour limit, a weekly one only without any, then spend, then nothing", () => {
    // Claude's week is tighter than both, but a 5-hour limit is the default.
    expect(says(plans, { usd: 1.2 })).toBe("codex 5-hour 62% left");
    expect(says(plans, { show: "used" })).toBe("codex 5-hour 38% used");
    expect(says([claudeWeek, codexWeek], { usd: 1.2 })).toBe("claude Weekly 30% left");
    expect(says([], { usd: 1.2 })).toBe("api 1.2");
    expect(says([])).toBeNull();
    expect(says([limit("claude", "5h", null)])).toBeNull();
    expect(says([limit("claude", "5h", 100), codex5h])).toBe("claude 5-hour at limit");
  });

  it("is the pinned one while it's reported, else the default", () => {
    expect(says(plans, { pinned: "claude:weekly" })).toBe("claude Weekly 30% left");
    expect(says(plans, { pinned: API_SPEND_PIN, usd: 1.2 })).toBe("api 1.2");
    expect(says(plans, { pinned: API_SPEND_PIN })).toBe("codex 5-hour 62% left");
    expect(says([codex5h, codexWeek], { pinned: "claude:weekly" })).toBe("codex 5-hour 62% left");
  });

  it("keeps a provider's accounts apart, by the ids the engine gives their limits", () => {
    const on = (id: string, name: string) => {
      return { id, name, status: "ready", auth: { billing: "subscription" } };
    };
    const providers = [{ id: "claude", accounts: [on("main", "Personal"), on("acc_1", "Work")] }];
    const both = [claude5h, limit("claude", "5h", 20, "acc_1")];
    expect(says(both, { providers })).toBe("claude Work 5-hour 80% left");
    expect(says(both, { providers, pinned: "claude:5h" })).toBe("claude Personal 5-hour 88% left");
    expect(says(both, { providers, pinned: "claude@acc_1:5h" })).toBe(
      "claude Work 5-hour 80% left",
    );
  });
});

describe("the figure in a thread", () => {
  const inThread = (
    provider: string,
    o: {
      limits?: PoolLimit[];
      usd?: number;
      billing?: string;
      pinned?: string;
      picked?: string;
    } = {},
  ) => {
    const groups = planGroups(o.limits ?? plans, [{ id: "claude" }, { id: "codex" }], "used", NOW);
    const thread = { provider, billing: o.billing ?? "subscription" };
    const f = threadFigure(groups, o.usd ?? null, thread, o.pinned ?? null, o.picked ?? null);
    if (f.kind === "plan") return f.line.id;
    return f.kind === "api" ? `api ${f.usd}` : `none ${f.provider}`;
  };

  it("is its own provider's, unless the user picked another there", () => {
    expect(inThread("codex")).toBe("codex:5h");
    expect(inThread("claude")).toBe("claude:5h");
    expect(inThread("codex", { pinned: "claude:weekly" })).toBe("codex:5h");
    expect(inThread("claude", { pinned: "claude:weekly" })).toBe("claude:weekly");
    expect(inThread("codex", { limits: [claude5h, codexWeek] })).toBe("codex:weekly");
    expect(inThread("codex", { picked: "claude:weekly" })).toBe("claude:weekly");
  });

  it("says there's no plan usage, never another provider's or $0", () => {
    const limits = [claude5h, claudeWeek];
    expect(inThread("codex", { limits })).toBe("none codex");
    expect(inThread("codex", { limits, usd: 1.2 })).toBe("none codex");
    expect(inThread("codex", { limits, billing: "apiKey" })).toBe("none codex");
    expect(inThread("codex", { limits, billing: "apiKey", usd: 1.2 })).toBe("api 1.2");
  });
});

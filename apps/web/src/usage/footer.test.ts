// The sidebar's Usage figure (decisions/0017, F2; 0025). It read "$0.00 today" for everyone on a Claude or
// ChatGPT plan, whose work isn't billed by the token.
import { describe, expect, it } from "vitest";
import {
  API_SPEND_PIN,
  apiSpend,
  automaticFigure,
  creditsGroups,
  type FooterProvider,
  lineOf,
  pinnedFigure,
  pinOf,
  planGroups,
} from "./footer.ts";
import type { Credits } from "./math.ts";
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
  const plans = planGroups(limits, providers, o.show ?? "remaining", NOW);
  const reported = { plans, credits: [], usd: o.usd ?? null };
  const f = pinnedFigure(reported, o.pinned ?? null) ?? automaticFigure(reported, null);
  if (f?.kind !== "plan") return f && pinOf(f);
  const who = [f.group.provider, f.group.account].filter(Boolean).join(" ");
  return `${who} ${f.line.label} ${f.line.share.text}`;
};

describe("the sidebar's Usage figure, with no thread to follow", () => {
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
    expect(says([], { usd: 1.2 })).toBe(API_SPEND_PIN);
    expect(says([])).toBeNull();
    expect(says([limit("claude", "5h", null)])).toBeNull();
    expect(says([limit("claude", "5h", 100), codex5h])).toBe("claude 5-hour at limit");
  });

  it("is the pinned one while it's reported, else the default", () => {
    expect(says(plans, { pinned: "claude:weekly" })).toBe("claude Weekly 30% left");
    expect(says(plans, { pinned: API_SPEND_PIN, usd: 1.2 })).toBe(API_SPEND_PIN);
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

describe("the figure that follows a thread, or stays", () => {
  const providers: FooterProvider[] = [
    ...[{ id: "claude" }, { id: "codex" }, { id: "cursor" }],
    { id: "openrouter", status: "ready", capabilities: { credits: true } },
  ];
  const left = (remainingUsd: number | null, more: Partial<Credits> = {}): Credits => ({
    ...{ provider: "openrouter", remainingUsd, readAt: "2026-12-22T11:00:00Z", ...more },
  });
  const shows = (
    on: string | null,
    o: {
      limits?: PoolLimit[];
      credits?: Credits[];
      usd?: number;
      billing?: string;
      pinned?: string;
      show?: "remaining" | "used";
    } = {},
  ) => {
    const show = o.show ?? "remaining";
    const reported = {
      plans: planGroups(o.limits ?? plans, providers, show, NOW),
      credits: creditsGroups(o.credits ?? [], providers, show),
      usd: o.usd ?? null,
    };
    const followed = on === null ? null : { provider: on, billing: o.billing ?? "subscription" };
    const f = pinnedFigure(reported, o.pinned ?? null) ?? automaticFigure(reported, followed);
    if (!f) return f;
    if (f.kind === "credits") return `${pinOf(f)} ${f.line.share.text}`;
    return f.kind === "none" ? `none ${f.provider}` : pinOf(f);
  };

  it("is the followed provider's 5-hour limit, else weekly, else monthly", () => {
    const month = limit("cursor", "monthly", 90);
    expect(shows("codex")).toBe("codex:5h");
    expect(shows("codex", { limits: [claude5h, codexWeek] })).toBe("codex:weekly");
    expect(shows("cursor", { limits: [...plans, month] })).toBe("cursor:monthly");
    // Another window is for the Usage page, not for the row.
    const api = limit("cursor", "monthly API", 95);
    expect(shows("cursor", { limits: [...plans, api] })).toBe("none cursor");
    // Nothing followed yet: a month, however full, comes after a week and 5 hours.
    expect(shows(null, { limits: [month, claudeWeek] })).toBe("claude:weekly");
    expect(shows(null, { limits: [month] })).toBe("cursor:monthly");
  });

  it("stays on the pinned line in any thread, and follows again only while it isn't reported", () => {
    expect(shows("codex", { pinned: "claude:weekly" })).toBe("claude:weekly");
    expect(shows("codex", { pinned: API_SPEND_PIN, usd: 1.2 })).toBe(API_SPEND_PIN);
    const pinned = "credits/openrouter";
    expect(shows("codex", { pinned, credits: [left(4.2)] })).toBe("credits/openrouter $4.20 left");
    expect(shows("codex", { pinned })).toBe("codex:5h");
    expect(shows("codex", { pinned: "claude:weekly", limits: [codexWeek] })).toBe("codex:weekly");
  });

  it("shows credits before API spend, says a failed read failed, and waits for the first", () => {
    const key = { billing: "apiKey", usd: 1.2 };
    const of20 = { totalUsd: 20 };
    const credits = [left(4.2, of20)];
    expect(shows("openrouter", { ...key, credits })).toBe("credits/openrouter $4.20 left");
    expect(shows("openrouter", { ...key, credits, show: "used" })).toBe(
      "credits/openrouter $15.80 used",
    );
    expect(shows("openrouter", { ...key, credits: [left(0, of20)] })).toBe(
      "credits/openrouter none left",
    );
    expect(shows("openrouter", { ...key, credits: [left(null)] })).toBe(
      "credits/openrouter unavailable",
    );
    // Not read yet isn't "none", nor API spend for a moment.
    expect(shows("openrouter", key)).toBeUndefined();
  });

  it("says there's no plan usage, never another provider's or $0", () => {
    const limits = [claude5h, claudeWeek];
    expect(shows("codex", { limits })).toBe("none codex");
    expect(shows("codex", { limits, usd: 1.2 })).toBe("none codex");
    expect(shows("codex", { limits, billing: "apiKey" })).toBe("none codex");
    expect(shows("codex", { limits, billing: "apiKey", usd: 1.2 })).toBe(API_SPEND_PIN);
  });

  it("follows the thread the user started, however deep the sub-agent", () => {
    const child = (parentThreadId: string) => ({ lineage: { kind: "child", parentThreadId } });
    const root = { lineage: { kind: "root" } };
    const threads = new Map([
      ["root", root],
      ["child", child("root")],
      ["nested", child("child")],
      ["early", child("not-here-yet")],
    ]);
    expect(lineOf(threads, "root").at(-1)).toBe("root");
    expect(lineOf(threads, "nested").at(-1)).toBe("root");
    expect(lineOf(threads, "early").at(-1)).toBe("not-here-yet");
  });
});

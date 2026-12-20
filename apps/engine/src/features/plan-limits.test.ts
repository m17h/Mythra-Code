// Plan limits on the `usage` topic: pushes merge into the last read and never wipe windows they
// don't carry, a read replaces, and the provider is read rarely (topic open when stale, just
// after a reported reset), never on every subscribe.
import { engine } from "@mythra/core";
import type { ProviderId, ProviderInfo } from "@mythra/protocol";
import type { LimitsReport } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import type { Attached } from "./base.ts";
import { LIMITS_STALE_MS, PlanLimits } from "./plan-limits.ts";

const T0 = Date.parse("2026-12-19T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function rig(billing: Partial<Record<ProviderId, "subscription" | "apiKey">>) {
  let now = T0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const reads: ProviderId[] = [];
  const answers = new Map<ProviderId, LimitsReport | null>();
  let push: ((p: ProviderId, r: LimitsReport) => void) | null = null;
  const changes: engine.Tx["changes"] = [];
  const info = (id: ProviderId) =>
    billing[id]
      ? ({
          status: "ready",
          auth: { billing: billing[id], label: id, fingerprint: id },
        } as ProviderInfo)
      : null;
  const a = {
    closed: false,
    log: () => {},
    host: {
      ports: {
        clock: {
          now: () => now,
          setTimer(ms: number, fn: () => void) {
            const t = { at: now + ms, fn, live: true };
            timers.push(t);
            return () => {
              t.live = false;
            };
          },
        },
        providers: {
          info,
          limitProviders: () => Object.keys(billing) as ProviderId[],
          readLimits: async (id: ProviderId) => {
            reads.push(id);
            return answers.get(id) ?? null;
          },
          onLimits: (l: typeof push) => {
            push = l;
            return () => {};
          },
        },
      },
    },
    async write(build: (tx: engine.Tx, at: string) => void) {
      const tx = new engine.Tx();
      build(tx, iso(now));
      changes.push(...tx.changes);
    },
  } as unknown as Attached;
  const limits = new PlanLimits(a);
  limits.attach();
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    limits,
    reads,
    answers,
    changes,
    settle,
    push: async (p: ProviderId, r: LimitsReport) => {
      push?.(p, r);
      await settle();
    },
    advance: async (ms: number) => {
      now += ms;
      for (const t of timers.filter((x) => x.live && x.at <= now)) {
        t.live = false;
        t.fn();
      }
      await settle();
    },
  };
}

describe("plan limits", () => {
  it("a push merges into the read; a read replaces; no limits clears", async () => {
    const r = rig({ claude: "subscription", codex: "subscription" });
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [
        { window: "5h", usedPercent: 10, resetsAt: iso(T0 + 3_600_000) },
        { window: "weekly", usedPercent: 50, resetsAt: iso(T0 + 86_400_000) },
      ],
    });
    r.answers.set("codex", { kind: "snapshot", windows: [{ window: "weekly", usedPercent: 23 }] });
    r.limits.refreshStale();
    await r.settle();
    expect(r.limits.list().map((l) => `${l.provider}:${l.window}:${l.usedPercent}`)).toEqual([
      "claude:5h:10",
      "claude:weekly:50",
      "codex:weekly:23",
    ]);

    // An `allowed` event with no utilization moves only the reset; the share stays.
    await r.push("claude", {
      kind: "update",
      windows: [{ window: "weekly", resetsAt: iso(T0 + 2 * 86_400_000) }],
    });
    const weekly = r.limits.list().find((l) => l.provider === "claude" && l.window === "weekly");
    expect(weekly).toMatchObject({ usedPercent: 50, resetsAt: iso(T0 + 2 * 86_400_000) });
    // A push naming one window never wipes the others.
    await r.push("claude", { kind: "update", windows: [{ window: "5h", usedPercent: 20 }] });
    expect(r.limits.list().filter((l) => l.provider === "claude")).toHaveLength(2);

    // The next read is the whole picture: the 5h window it doesn't list is removed.
    r.answers.set("claude", { kind: "snapshot", windows: [{ window: "weekly", usedPercent: 51 }] });
    await r.advance(LIMITS_STALE_MS);
    r.limits.refreshStale();
    await r.settle();
    expect(r.changes).toContainEqual({
      op: "remove",
      ref: { type: "providerLimit", id: "claude:5h" },
    });
    expect(r.limits.list().map((l) => `${l.provider}:${l.window}:${l.usedPercent}`)).toEqual([
      "claude:weekly:51",
      "codex:weekly:23",
    ]);
  });

  it("reads when the topic opens stale and just after a reset, not on every subscribe", async () => {
    const r = rig({ claude: "subscription", codex: "apiKey" });
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [{ window: "5h", usedPercent: 90, resetsAt: iso(T0 + 2 * 3_600_000) }],
    });
    r.limits.refreshStale();
    await r.settle();
    r.limits.refreshStale();
    await r.advance(LIMITS_STALE_MS - 1);
    r.limits.refreshStale();
    await r.settle();
    // codex bills an API key: it was asked once (to clear), never read from the provider.
    expect(r.reads).toEqual(["claude"]);

    // The 5h window resets at +2h: one read 30 s later, with nobody looking.
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [{ window: "5h", usedPercent: 0, resetsAt: iso(T0 + 7 * 3_600_000) }],
    });
    await r.advance(2 * 3_600_000 - (LIMITS_STALE_MS - 1) + 30_000);
    expect(r.reads).toEqual(["claude", "claude"]);
    expect(r.limits.list()[0]).toMatchObject({ usedPercent: 0 });
  });
});

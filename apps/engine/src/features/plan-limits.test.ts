// Plan limits on the `usage` topic (M3.14, M3.37): pushes merge into the last read and never wipe
// windows they don't carry, a read replaces; the last values are kept per sign-in and shown again
// at once (after a restart, on a switch back from a key) instead of a blank; a passed reset shows
// as reset; reads come on start, refresh, a turn's end and just after a reset, never twice a minute.
import { engine } from "@mythra/core";
import type { ProviderId, ProviderInfo, ProviderLimit } from "@mythra/protocol";
import type { LimitsReport } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import type { Attached } from "./base.ts";
import { MIN_READ_MS, PlanLimits, RESET_GRACE_MS } from "./plan-limits.ts";

const T0 = Date.parse("2026-12-19T12:00:00Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

type Extra = { id: string; billing?: "subscription" | "apiKey" };
type Who = { billing: "subscription" | "apiKey"; account?: string; accounts?: Extra[] };
type Row = { id: string; provider: string; account: string; doc: string };

/** A PlanLimits on a fake clock and a fake `provider_limits` table that outlives restarts. */
function rig(start: Partial<Record<ProviderId, Who>>, minReadMs?: number) {
  let now = T0;
  const who = { ...start };
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  /** `claude`, or `claude@<account>` for an extra account (M3.38). */
  const reads: string[] = [];
  const answers = new Map<string, LimitsReport | null | (() => Promise<LimitsReport>)>();
  const table = new Map<string, Row>();
  let push: ((p: ProviderId, r: LimitsReport, account: string) => void) | null = null;
  const info = (id: ProviderId) => {
    const w = who[id];
    if (!w) return null;
    const auth = { billing: w.billing, label: id, fingerprint: w.account ?? `${id}-me` };
    const accounts = w.accounts && [
      { id: "main", name: "Main", main: true, default: true, status: "ready", auth },
      ...w.accounts.map((e) => ({
        id: e.id,
        name: e.id,
        main: false,
        default: false,
        status: "ready",
        auth: { billing: e.billing ?? "subscription", label: e.id, fingerprint: `${id}-${e.id}` },
      })),
    ];
    return { status: "ready", auth, ...(accounts ? { accounts } : {}) } as ProviderInfo;
  };
  const store = (w: engine.Tx["writes"][number]) => {
    const p = (w.params ?? []) as string[];
    if (w.sql.startsWith("DELETE FROM provider_limits WHERE provider = ?")) {
      for (const [id, r] of table) if (r.provider === p[0]) table.delete(id);
    } else if (w.sql.startsWith("INSERT INTO provider_limits")) {
      table.set(p[0] as string, { id: p[0], provider: p[1], account: p[2], doc: p[3] } as Row);
    } else throw new Error(`unexpected write: ${w.sql}`);
  };
  const boot = async () => {
    const a = {
      closed: false,
      log: () => {},
      store: { all: async () => [...table.values()].sort((x, y) => x.id.localeCompare(y.id)) },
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
            limitsMinReadMs: () => minReadMs,
            limitProviders: () => Object.keys(start) as ProviderId[],
            readLimits: async (id: ProviderId, account?: string) => {
              const key = account ? `${id}@${account}` : id;
              reads.push(key);
              const answer = answers.get(key) ?? null;
              return typeof answer === "function" ? answer() : answer;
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
        for (const w of tx.writes) store(w);
      },
    } as unknown as Attached;
    const limits = new PlanLimits(a);
    await limits.attach();
    await settle();
    return limits;
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    who,
    reads,
    answers,
    table,
    settle,
    boot,
    push: async (p: ProviderId, r: LimitsReport, account = "main") => {
      push?.(p, r, account);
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

const shown = (l: PlanLimits) => l.list().map((x) => `${x.provider}:${x.window}:${x.usedPercent}`);
const FIVE_MIN = 5 * 60_000;
const one = (l: PlanLimits, id: string) =>
  l.list().find((x) => `${x.provider}:${x.window}` === id) as ProviderLimit;

describe("plan limits", () => {
  it("a push merges into the read; a read replaces; no limits clears", async () => {
    const r = rig({ claude: { billing: "subscription" }, codex: { billing: "subscription" } });
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [
        { window: "5h", usedPercent: 10, resetsAt: iso(T0 + HOUR) },
        { window: "weekly", usedPercent: 50, resetsAt: iso(T0 + 24 * HOUR) },
      ],
    });
    r.answers.set("codex", { kind: "snapshot", windows: [{ window: "weekly", usedPercent: 23 }] });
    const limits = await r.boot();
    expect(shown(limits)).toEqual(["claude:5h:10", "claude:weekly:50", "codex:weekly:23"]);
    expect(one(limits, "claude:weekly").asOf).toBe(iso(T0));

    // An `allowed` event with no utilization moves only the reset; the share and its age stay.
    await r.advance(10_000);
    await r.push("claude", {
      kind: "update",
      windows: [{ window: "weekly", resetsAt: iso(T0 + 48 * HOUR) }],
    });
    const weekly = one(limits, "claude:weekly");
    expect(weekly).toMatchObject({ usedPercent: 50, resetsAt: iso(T0 + 48 * HOUR), asOf: iso(T0) });
    // A push naming one window never wipes the others.
    await r.push("claude", { kind: "update", windows: [{ window: "5h", usedPercent: 20 }] });
    expect(one(limits, "claude:5h")).toMatchObject({ usedPercent: 20, asOf: iso(T0 + 10_000) });
    expect(limits.list().filter((l) => l.provider === "claude")).toHaveLength(2);

    // The next read is the whole picture: the 5h window it doesn't list is removed.
    r.answers.set("claude", { kind: "snapshot", windows: [{ window: "weekly", usedPercent: 51 }] });
    r.answers.set("codex", null);
    await r.advance(MIN_READ_MS);
    limits.refresh();
    await r.settle();
    expect(shown(limits)).toEqual(["claude:weekly:51"]);
    expect([...r.table.keys()]).toEqual(["claude:weekly"]);
  });

  it("reads on start, on a refresh over a minute old and after a turn, never twice a minute", async () => {
    const r = rig({ claude: { billing: "subscription" }, codex: { billing: "apiKey" } });
    r.answers.set("claude", { kind: "snapshot", windows: [{ window: "5h", usedPercent: 9 }] });
    const limits = await r.boot();
    // codex bills an API key: never read from the provider.
    expect(r.reads).toEqual(["claude"]);
    limits.refresh();
    limits.turnEnded("claude");
    await r.advance(MIN_READ_MS - 1);
    limits.refresh();
    await r.settle();
    expect(r.reads).toEqual(["claude"]);
    // No five-minute gate: a minute on, the Usage page opening reads, and so does a turn's end.
    await r.advance(1);
    limits.refresh();
    await r.settle();
    expect(r.reads).toEqual(["claude", "claude"]);
    await r.advance(MIN_READ_MS);
    limits.turnEnded("claude");
    limits.turnEnded("codex");
    await r.settle();
    expect(r.reads).toEqual(["claude", "claude", "claude"]);
  });

  it("a window whose reset passed shows as reset at once, and is read 30 s later", async () => {
    const r = rig({ claude: { billing: "subscription" } });
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [
        { window: "5h", usedPercent: 90, resetsAt: iso(T0 + 2 * HOUR) },
        { window: "weekly", usedPercent: 40, resetsAt: iso(T0 + 72 * HOUR) },
      ],
    });
    const limits = await r.boot();
    r.answers.set("claude", () => Promise.reject(new Error("offline")));
    await r.advance(2 * HOUR);
    // Not 90% any more: it started over at its reset time. The weekly window is untouched.
    expect(one(limits, "claude:5h")).toMatchObject({
      usedPercent: 0,
      reset: true,
      asOf: iso(T0 + 2 * HOUR),
    });
    expect(one(limits, "claude:weekly")).toMatchObject({ usedPercent: 40, asOf: iso(T0) });
    expect(r.reads).toEqual(["claude"]);
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [
        { window: "5h", usedPercent: 3, resetsAt: iso(T0 + 7 * HOUR) },
        { window: "weekly", usedPercent: 41, resetsAt: iso(T0 + 72 * HOUR) },
      ],
    });
    await r.advance(RESET_GRACE_MS);
    expect(r.reads).toEqual(["claude", "claude"]);
    expect(one(limits, "claude:5h")).toEqual({
      provider: "claude",
      window: "5h",
      usedPercent: 3,
      resetsAt: iso(T0 + 7 * HOUR),
      source: "provider",
      asOf: iso(T0 + 2 * HOUR + RESET_GRACE_MS),
    });

    // A reset that passes while the engine is off shows as reset on the next start, before any read.
    limits.close();
    await r.advance(6 * HOUR);
    r.answers.set("claude", () => Promise.reject(new Error("offline")));
    const again = await r.boot();
    expect(one(again, "claude:5h")).toMatchObject({ usedPercent: 0, reset: true });
    expect(one(again, "claude:weekly")).toMatchObject({ usedPercent: 41 });
    expect(one(again, "claude:weekly").reset).toBeUndefined();
  });

  it("a switch to a key keeps the plan; the switch back shows it at once and reads", async () => {
    const r = rig({ claude: { billing: "subscription" } });
    r.answers.set("claude", { kind: "snapshot", windows: [{ window: "5h", usedPercent: 38 }] });
    const limits = await r.boot();

    r.who.claude = { billing: "apiKey" };
    limits.providersChanged();
    await r.settle();
    // A key has no plan limits: none shown, none read, the sign-in's kept.
    expect(shown(limits)).toEqual([]);
    expect(r.reads).toEqual(["claude"]);
    expect([...r.table.keys()]).toEqual(["claude:5h"]);
    // A push while on a key can't be told from the sign-in's: it changes nothing.
    await r.push("claude", { kind: "update", windows: [{ window: "5h", usedPercent: 99 }] });
    expect(JSON.parse(r.table.get("claude:5h")?.doc ?? "{}").usedPercent).toBe(38);

    // Back on the sign-in five minutes later: the kept value shows before the read answers.
    await r.advance(5 * 60_000);
    let answer: (report: LimitsReport) => void = () => {};
    r.answers.set("claude", () => new Promise((resolve) => (answer = resolve)));
    r.who.claude = { billing: "subscription" };
    limits.providersChanged();
    await r.settle();
    expect(r.reads).toEqual(["claude", "claude"]);
    expect(one(limits, "claude:5h")).toMatchObject({ usedPercent: 38, asOf: iso(T0) });
    answer({ kind: "snapshot", windows: [{ window: "5h", usedPercent: 41 }] });
    await r.settle();
    expect(one(limits, "claude:5h")).toMatchObject({ usedPercent: 41, asOf: iso(T0 + 300_000) });

    // Another account's sign-in never shows this one's windows; its own read replaces them.
    r.answers.set("claude", { kind: "snapshot", windows: [{ window: "weekly", usedPercent: 7 }] });
    r.who.claude = { billing: "subscription", account: "someone-else" };
    limits.providersChanged();
    await r.settle();
    expect(shown(limits)).toEqual(["claude:weekly:7"]);
    expect(r.table.get("claude:weekly")?.account).toBe("someone-else");
  });
  it("keeps each account's windows apart, and knows which one is at its limit (M3.38)", async () => {
    const r = rig({ claude: { billing: "subscription", accounts: [{ id: "k7q2m9xa" }] } });
    r.answers.set("claude", {
      kind: "snapshot",
      windows: [{ window: "5h", usedPercent: 40, resetsAt: iso(T0 + HOUR) }],
    });
    r.answers.set("claude@k7q2m9xa", {
      kind: "snapshot",
      windows: [{ window: "5h", usedPercent: 100, resetsAt: iso(T0 + 2 * HOUR) }],
    });
    const limits = await r.boot();
    expect(r.reads.sort()).toEqual(["claude", "claude@k7q2m9xa"]);
    const slots = () => limits.list().map((l) => [l.account ?? "main", l.window, l.usedPercent]);
    expect(slots()).toEqual([
      ["main", "5h", 40],
      ["k7q2m9xa", "5h", 100],
    ]);
    expect(limits.atLimit("claude", "main")).toBe(false);
    expect(limits.atLimit("claude", "k7q2m9xa")).toBe(true);

    // A push from the extra account's process updates its window only.
    await r.push(
      "claude",
      { kind: "update", windows: [{ window: "5h", usedPercent: 55 }] },
      "main",
    );
    expect(slots()).toEqual([
      ["main", "5h", 55],
      ["k7q2m9xa", "5h", 100],
    ]);
    expect(limits.atLimit("claude", "k7q2m9xa")).toBe(true);

    // Once its window resets, the account has room again.
    await r.advance(2 * HOUR + RESET_GRACE_MS);
    expect(limits.atLimit("claude", "k7q2m9xa")).toBe(false);

    // A removed account's windows go.
    r.who.claude = { billing: "subscription", accounts: [] };
    limits.providersChanged();
    await r.settle();
    expect(slots().map(([account]) => account)).toEqual(["main"]);
  });

  it("a read that starts a program keeps to its own floor, also after a restart or a sign-in", async () => {
    const r = rig({ cursor: { billing: "subscription" } }, FIVE_MIN);
    r.answers.set("cursor", {
      kind: "snapshot",
      windows: [{ window: "monthly", usedPercent: 38 }],
    });
    const limits = await r.boot();
    await r.advance(FIVE_MIN - 1);
    limits.turnEnded("cursor");
    limits.signedIn("cursor", "main");
    await r.settle();
    limits.close();
    const again = await r.boot();
    expect(shown(again)).toEqual(["cursor:monthly:38"]);
    expect(r.reads).toEqual(["cursor"]);
    await r.advance(1);
    again.turnEnded("cursor");
    await r.settle();
    expect(r.reads).toEqual(["cursor", "cursor"]);
  });
});

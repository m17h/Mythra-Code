// Provider-reported plan limits for the `usage` topic (PLAN.md M3.14): Claude's 5-hour and weekly
// windows, Codex's ChatGPT quota. Only what a provider said is kept, per window; nothing is
// estimated. Freshness without spamming the provider: pushes during turns update right away; a
// read happens when the topic opens and the last one is over five minutes old, and again just
// after a reported window resets (the value is wrong from then on and nothing else would say so).
import type { ProviderId, ProviderLimit } from "@mythra/protocol";
import type { LimitsReport } from "@mythra/provider-kit";
import type { Attached } from "./base.ts";

/** A read on topic open is skipped when the last one is newer than this. */
export const LIMITS_STALE_MS = 5 * 60_000;
/** No two reads of one provider closer than this, whatever asks. */
const MIN_READ_MS = 60_000;
/** After a reported reset, wait this long before reading, so the provider has rolled over. */
const RESET_GRACE_MS = 30_000;
/** Timers past a day are re-armed instead (a monthly reset is beyond what setTimeout holds). */
const MAX_TIMER_MS = 24 * 3_600_000;

const key = (l: { provider: ProviderId; window: string }) => `${l.provider}:${l.window}`;

export class PlanLimits {
  readonly #a: Attached;
  readonly #limits = new Map<string, ProviderLimit>();
  readonly #readAt = new Map<ProviderId, number>();
  readonly #reading = new Map<ProviderId, Promise<void>>();
  #resetTimer: (() => void) | null = null;
  #off: (() => void) | null = null;

  constructor(a: Attached) {
    this.#a = a;
  }

  attach(): void {
    const providers = this.#a.host.ports.providers;
    this.#off =
      providers.onLimits?.((provider, report) => {
        this.#apply(provider, report).catch((err) => this.#a.log("plan limits push failed", err));
      }) ?? null;
  }

  close(): void {
    this.#off?.();
    this.#off = null;
    this.#resetTimer?.();
    this.#resetTimer = null;
  }

  list(): ProviderLimit[] {
    return [...this.#limits.values()].sort((x, y) => key(x).localeCompare(key(y)));
  }

  /** The topic opened: reads every provider whose last read is stale. Never blocks the snapshot. */
  refreshStale(): void {
    const ids = this.#a.host.ports.providers.limitProviders?.() ?? [];
    const now = this.#a.host.ports.clock.now();
    for (const id of ids) {
      const at = this.#readAt.get(id);
      if (at === undefined || now - at >= LIMITS_STALE_MS) void this.read(id);
    }
  }

  /** One read of one provider at a time, and never two within a minute. */
  read(provider: ProviderId): Promise<void> {
    const inFlight = this.#reading.get(provider);
    if (inFlight) return inFlight;
    const now = this.#a.host.ports.clock.now();
    const last = this.#readAt.get(provider);
    if (last !== undefined && now - last < MIN_READ_MS) return Promise.resolve();
    this.#readAt.set(provider, now);
    const run = this.#read(provider)
      .catch((err) => this.#a.log(`reading ${provider}'s plan limits failed`, err))
      .finally(() => this.#reading.delete(provider));
    this.#reading.set(provider, run);
    return run;
  }

  async #read(provider: ProviderId): Promise<void> {
    const providers = this.#a.host.ports.providers;
    await providers.whenDetected?.();
    if (this.#a.closed || !providers.readLimits) return;
    const info = providers.info(provider);
    if (!info) return;
    // Only a ready subscription login has plan limits. An API key, a sign-out or an uninstall
    // clears what was shown; a failed detection keeps it.
    if (info.status !== "ready" || info.auth.billing !== "subscription") {
      if (
        info.status === "ready" ||
        info.status === "signedOut" ||
        info.status === "notInstalled"
      ) {
        await this.#apply(provider, null);
      }
      return;
    }
    // A failed read throws: the last values stay, and the next read waits its turn.
    await this.#apply(provider, await providers.readLimits(provider));
  }

  /** Applies a report and publishes what changed. Null: the provider has no plan limits. */
  async #apply(provider: ProviderId, report: LimitsReport | null): Promise<void> {
    const before = new Map([...this.#limits].filter(([, l]) => l.provider === provider));
    const after = new Map(report?.kind === "update" ? before : []);
    for (const w of report?.windows ?? []) {
      const prev = after.get(`${provider}:${w.window}`);
      const usedPercent = w.usedPercent === undefined ? (prev?.usedPercent ?? null) : w.usedPercent;
      const resetsAt = w.resetsAt === undefined ? prev?.resetsAt : (w.resetsAt ?? undefined);
      const next: ProviderLimit = {
        provider,
        window: w.window,
        usedPercent: usedPercent === null ? null : Math.max(0, usedPercent),
        ...(resetsAt ? { resetsAt } : {}),
        source: "provider",
      };
      after.set(key(next), next);
    }
    const gone = [...before.keys()].filter((k) => !after.has(k));
    const changed = [...after].filter(
      ([k, l]) => JSON.stringify(before.get(k)) !== JSON.stringify(l),
    );
    for (const k of gone) this.#limits.delete(k);
    for (const [k, l] of changed) this.#limits.set(k, l);
    this.#scheduleReset();
    if (gone.length === 0 && changed.length === 0) return;
    await this.#a.write((tx) => {
      for (const id of gone)
        tx.change({ op: "remove", ref: { type: "providerLimit", id } }, ["usage"]);
      for (const [id, value] of changed) {
        tx.change({ op: "upsert", ref: { type: "providerLimit", id }, value }, ["usage"]);
      }
    });
  }

  /** Arms one timer for the soonest reported reset still ahead. */
  #scheduleReset(): void {
    this.#resetTimer?.();
    this.#resetTimer = null;
    if (this.#a.closed) return;
    const now = this.#a.host.ports.clock.now();
    let soonest: { at: number; provider: ProviderId } | null = null;
    for (const l of this.#limits.values()) {
      const at = l.resetsAt ? Date.parse(l.resetsAt) : Number.NaN;
      if (at > now && (!soonest || at < soonest.at)) soonest = { at, provider: l.provider };
    }
    if (!soonest) return;
    const { at, provider } = soonest;
    const ms = at - now + RESET_GRACE_MS;
    this.#resetTimer = this.#a.host.ports.clock.setTimer(Math.min(ms, MAX_TIMER_MS), () => {
      this.#resetTimer = null;
      if (ms > MAX_TIMER_MS) this.#scheduleReset();
      else void this.read(provider);
    });
  }
}

// Provider-reported plan limits for the `usage` topic (PLAN.md M3.14, M3.37, M3.38): Claude's 5-hour
// and weekly windows, Codex's ChatGPT quota. Only what a provider said is kept, per window, with
// when it said it (`asOf`); nothing is estimated. The last value is stored with the sign-in it
// belongs to, so a restart, or a switch back to that sign-in, shows it at once instead of nothing.
// A provider with more than one account (M3.38) keeps each account's windows apart: the user's own
// as `<provider>:<window>`, an extra one as `<provider>@<account>:<window>`.
//
// Freshness without spamming the provider: a push during a turn applies at once. A read happens on
// start, when the topic opens, when the Usage page or Settings opens (`usage.refreshLimits`), when a
// provider comes back to its sign-in, and after each turn on it ends; never two reads of one sign-in
// within a minute, and one at a time. There is no longer a five-minute gate on top: the minute
// floor already bounds how often a provider is asked, and a read starts no model request. At a
// window's reset time it shows as reset (0% used) at once, and a read follows 30 s later. A provider whose
// read starts a whole program (Cursor, U7) names a longer time, which nothing shortens.
import { MAIN_ACCOUNT, type ProviderId, type ProviderLimit } from "@mythra/protocol";
import type { LimitsReport, LimitWindowReport } from "@mythra/provider-kit";
import type { Attached, Tx } from "./base.ts";

/** No two reads of one sign-in closer than this, whatever asks (a reset's read aside). */
export const MIN_READ_MS = 60_000;
/** After a reported reset, wait this long before reading, so the provider has rolled over. */
export const RESET_GRACE_MS = 30_000;
/** Timers past a day are re-armed instead (a monthly reset is beyond what setTimeout holds). */
const MAX_TIMER_MS = 24 * 3_600_000;

/** One account of one provider. */
interface Slot {
  provider: ProviderId;
  account: string;
}
const slotKey = (s: Slot) => `${s.provider}\n${s.account}`;
const idOf = (s: Slot, window: string) =>
  s.account === MAIN_ACCOUNT ? `${s.provider}:${window}` : `${s.provider}@${s.account}:${window}`;
const slotOf = (l: ProviderLimit): Slot => ({
  provider: l.provider,
  account: l.account ?? MAIN_ACCOUNT,
});

/** A window as kept: the value, and the sign-in (auth fingerprint) it was reported under. */
interface Kept {
  account: string;
  limit: ProviderLimit;
}

/**
 * One reported window merged into what was kept. In an update, what the provider didn't say stands;
 * the age moves only with the share, since the share is what "as of" dates.
 */
function mergeWindow(
  provider: ProviderId,
  w: LimitWindowReport,
  prev: ProviderLimit | undefined,
  at: string,
  account: string = MAIN_ACCOUNT,
): ProviderLimit {
  const usedPercent = w.usedPercent === undefined ? (prev?.usedPercent ?? null) : w.usedPercent;
  const resetsAt = w.resetsAt === undefined ? prev?.resetsAt : (w.resetsAt ?? undefined);
  const asOf = w.usedPercent === undefined ? (prev?.asOf ?? at) : at;
  return {
    provider,
    window: w.window,
    usedPercent: usedPercent === null ? null : Math.max(0, usedPercent),
    ...(resetsAt ? { resetsAt } : {}),
    source: "provider",
    asOf,
    ...(account === MAIN_ACCOUNT ? {} : { account }),
  };
}

export class PlanLimits {
  readonly #a: Attached;
  readonly #kept = new Map<string, Kept>();
  /** What the topic was last sent, by id: the snapshot serves exactly this. */
  readonly #published = new Map<string, { json: string; limit: ProviderLimit }>();
  /** The sign-in each account was last seen ready on, so a failed detection keeps showing it. */
  readonly #signIn = new Map<string, string>();
  /** The last read of each sign-in (slot and fingerprint), for the minute floor. */
  readonly #readAt = new Map<string, number>();
  readonly #reading = new Map<string, Promise<void>>();
  readonly #timers = new Set<() => void>();
  #resetTimer: (() => void) | null = null;
  #off: (() => void) | null = null;

  constructor(a: Attached) {
    this.#a = a;
  }

  /** Loads what was kept, shows what belongs to the current sign-ins, and reads every provider. */
  async attach(): Promise<void> {
    const rows = await this.#a.store.all<{ id: string; account: string; doc: string }>(
      "SELECT id, account, doc FROM provider_limits ORDER BY id",
    );
    for (const r of rows) {
      this.#kept.set(r.id, { account: r.account, limit: JSON.parse(r.doc) as ProviderLimit });
    }
    const providers = this.#a.host.ports.providers;
    this.#off =
      providers.onLimits?.((provider, report, account) =>
        this.#push({ provider, account: account ?? MAIN_ACCOUNT }, report),
      ) ?? null;
    // A window that reset while the engine was off shows as reset, not as its old share.
    const reset = this.#markResets();
    this.#scheduleReset();
    await this.#save(...new Set(reset.map((s) => s.provider)));
    this.refresh();
  }

  close(): void {
    this.#off?.();
    this.#off = null;
    this.#resetTimer?.();
    this.#resetTimer = null;
    for (const cancel of this.#timers) cancel();
    this.#timers.clear();
  }

  list(): ProviderLimit[] {
    return [...this.#published].sort(([x], [y]) => x.localeCompare(y)).map(([, p]) => p.limit);
  }

  /** Reads every account of every provider that reports plan limits, each at most once a minute. */
  refresh(): void {
    for (const id of this.#a.host.ports.providers.limitProviders?.() ?? []) {
      for (const account of this.#accounts(id)) void this.read(id, false, account);
    }
  }

  /** A turn on this account ended: what it used is on the provider's side now. */
  turnEnded(provider: ProviderId, account: string = MAIN_ACCOUNT): void {
    if (this.#a.host.ports.providers.limitProviders?.().includes(provider))
      void this.read(provider, false, account);
  }

  /**
   * Detection was published (start-up, a billing switch, a key change, an account added or signed
   * in): an account back on a sign-in shows what was kept for it at once, then is read; one on a
   * key shows nothing; a removed account's windows go.
   */
  providersChanged(): void {
    const gone = this.#prune();
    this.#save(...gone).catch((err) => this.#a.log("plan limits publish failed", err));
    this.refresh();
  }

  /** An account was signed in: read now, after a read that may have begun on the sign-in before. */
  signedIn(provider: ProviderId, account: string): void {
    if (!this.#a.host.ports.providers.limitProviders?.().includes(provider)) return;
    const before = this.#reading.get(slotKey({ provider, account })) ?? Promise.resolve();
    void before.then(() => this.read(provider, true, account));
  }

  /** Whether an account is at its limit now: a window it reported full that hasn't reset. */
  atLimit(provider: ProviderId, account: string): boolean {
    const now = this.#a.host.ports.clock.now();
    return [...this.#published.values()].some(({ limit: l }) => {
      const s = slotOf(l);
      if (s.provider !== provider || s.account !== account) return false;
      if (l.usedPercent === null || l.usedPercent < 100) return false;
      return !l.resetsAt || Date.parse(l.resetsAt) > now;
    });
  }

  /** One read of one account at a time. `force` skips the minute floor (the read after a reset). */
  read(provider: ProviderId, force = false, account: string = MAIN_ACCOUNT): Promise<void> {
    const slot = { provider, account };
    const inFlight = this.#reading.get(slotKey(slot));
    if (inFlight) return inFlight;
    const run = this.#read(slot, force)
      .catch((err) => this.#a.log(`reading ${provider}'s plan limits failed`, err))
      .finally(() => this.#reading.delete(slotKey(slot)));
    this.#reading.set(slotKey(slot), run);
    return run;
  }

  /** The accounts a provider has now: its own sign-in, then the extra ones. */
  #accounts(provider: ProviderId): string[] {
    const info = this.#a.host.ports.providers.info(provider);
    return info?.accounts?.map((a) => a.id) ?? [MAIN_ACCOUNT];
  }

  /** What detection last said about one account: its status and who it bills. */
  #detected(s: Slot) {
    const info = this.#a.host.ports.providers.info(s.provider);
    if (!info) return null;
    if (s.account === MAIN_ACCOUNT) return { status: info.status, auth: info.auth };
    return info.accounts?.find((a) => a.id === s.account) ?? null;
  }

  async #read(slot: Slot, force: boolean): Promise<void> {
    const providers = this.#a.host.ports.providers;
    await providers.whenDetected?.();
    if (this.#a.closed || !providers.readLimits) return;
    const info = this.#detected(slot);
    // Only a ready sign-in has plan limits. What was kept for it stays kept while it bills a key.
    if (info?.status !== "ready" || info.auth.billing !== "subscription") return;
    const signIn = info.auth.fingerprint;
    const floor = `${slotKey(slot)}\n${signIn}`;
    const now = this.#a.host.ports.clock.now();
    const own = providers.limitsMinReadMs?.(slot.provider);
    const last = this.#readAt.get(floor) ?? (own ? this.#lastKept(slot, signIn) : undefined);
    const skips = own !== undefined || !force;
    if (skips && last !== undefined && now - last < Math.max(MIN_READ_MS, own ?? 0)) return;
    this.#readAt.set(floor, now);
    // A failed read throws: the last values stay, and the next read waits its turn.
    const report =
      slot.account === MAIN_ACCOUNT
        ? await providers.readLimits(slot.provider)
        : await providers.readLimits(slot.provider, slot.account);
    await this.#apply(slot, signIn, report);
  }

  /** When a sign-in's kept windows were read, so a restart doesn't ask again at once. */
  #lastKept(slot: Slot, signIn: string): number | undefined {
    const times = [...this.#kept.values()].flatMap(({ account, limit: l }) => {
      const mine = account === signIn && slotKey(slotOf(l)) === slotKey(slot);
      return mine && l.asOf && !l.reset ? [Date.parse(l.asOf)] : [];
    });
    return times.length > 0 ? Math.max(...times) : undefined;
  }

  #push(slot: Slot, report: LimitsReport): void {
    // On a key, a push can't be told apart from one of a sign-in's turns still running: dropped.
    // The read on the switch back brings that sign-in up to date.
    const signIn = this.#shownSignIn(slot);
    if (signIn === null) return;
    this.#apply(slot, signIn, report).catch((err) => this.#a.log("plan limits push failed", err));
  }

  /** Applies what a sign-in reported, stores it and publishes what changed. Null: no plan limits. */
  async #apply(slot: Slot, signIn: string, report: LimitsReport | null): Promise<void> {
    const at = new Date(this.#a.host.ports.clock.now()).toISOString();
    const mine = [...this.#kept].filter(([, k]) => slotKey(slotOf(k.limit)) === slotKey(slot));
    // An update merges into what the same sign-in reported; a snapshot or another sign-in replaces.
    const next = new Map(
      report?.kind === "update" ? mine.filter(([, k]) => k.account === signIn) : [],
    );
    for (const w of report?.windows ?? []) {
      const id = idOf(slot, w.window);
      const limit = mergeWindow(slot.provider, w, next.get(id)?.limit, at, slot.account);
      next.set(id, { account: signIn, limit });
    }
    for (const [id] of mine) this.#kept.delete(id);
    for (const [id, k] of next) this.#kept.set(id, k);
    this.#scheduleReset();
    await this.#save(slot.provider);
  }

  /**
   * The sign-in whose windows an account shows: none before detection, on a key, signed out or
   * uninstalled.
   */
  #shownSignIn(slot: Slot): string | null {
    const info = this.#detected(slot);
    if (!info) return null;
    if (info.status === "ready" && info.auth.billing === "subscription") {
      this.#signIn.set(slotKey(slot), info.auth.fingerprint);
      return info.auth.fingerprint;
    }
    if (info.status === "ready" || info.status === "signedOut" || info.status === "notInstalled") {
      return null;
    }
    if (info.auth.billing === "apiKey") return null;
    // A failed detection says nothing new about the sign-in: keep showing the last one.
    const kept = [...this.#kept.values()].find((k) => slotKey(slotOf(k.limit)) === slotKey(slot));
    return this.#signIn.get(slotKey(slot)) ?? kept?.account ?? null;
  }

  /** Drops what was kept for an extra account that's gone; returns the providers it touched. */
  #prune(): ProviderId[] {
    const touched = new Set<ProviderId>();
    for (const [id, k] of this.#kept) {
      const s = slotOf(k.limit);
      if (s.account === MAIN_ACCOUNT) continue;
      const info = this.#a.host.ports.providers.info(s.provider);
      if (!info || info.accounts?.some((a) => a.id === s.account)) continue;
      this.#kept.delete(id);
      touched.add(s.provider);
    }
    return [...touched];
  }

  /** Stores the kept windows of the given providers, and publishes what the topic shows now. */
  #save(...providers: ProviderId[]): Promise<void> {
    return this.#a.write((tx) => {
      for (const provider of providers) {
        tx.write({ sql: "DELETE FROM provider_limits WHERE provider = ?", params: [provider] });
        for (const [id, k] of this.#kept) {
          if (k.limit.provider !== provider) continue;
          tx.write({
            sql: "INSERT INTO provider_limits (id, provider, account, doc) VALUES (?, ?, ?, ?)",
            params: [id, provider, k.account, JSON.stringify(k.limit)],
          });
        }
      }
      this.#publish(tx);
    });
  }

  /** Brings the topic to every kept window of an account on the sign-in it was reported under. */
  #publish(tx: Tx): void {
    const shown = new Map<string, string | null>();
    const visible = new Map<string, ProviderLimit>();
    for (const [id, k] of this.#kept) {
      const s = slotOf(k.limit);
      const key = slotKey(s);
      if (!shown.has(key)) shown.set(key, this.#shownSignIn(s));
      if (shown.get(key) === k.account) visible.set(id, k.limit);
    }
    for (const id of [...this.#published.keys()]) {
      if (visible.has(id)) continue;
      this.#published.delete(id);
      tx.change({ op: "remove", ref: { type: "providerLimit", id } }, ["usage"]);
    }
    for (const [id, value] of visible) {
      const json = JSON.stringify(value);
      if (this.#published.get(id)?.json === json) continue;
      this.#published.set(id, { json, limit: value });
      tx.change({ op: "upsert", ref: { type: "providerLimit", id }, value }, ["usage"]);
    }
  }

  /**
   * Every window whose reset time has passed starts over: 0% used as of that time, marked as reset
   * until the provider next reports it.
   */
  #markResets(): Slot[] {
    const now = this.#a.host.ports.clock.now();
    const slots = new Map<string, Slot>();
    for (const [id, k] of this.#kept) {
      const l = k.limit;
      if (l.reset || !l.resetsAt || Date.parse(l.resetsAt) > now) continue;
      const limit: ProviderLimit = { ...l, usedPercent: 0, asOf: l.resetsAt, reset: true };
      this.#kept.set(id, { ...k, limit });
      slots.set(slotKey(slotOf(l)), slotOf(l));
    }
    return [...slots.values()];
  }

  /** Arms one timer for the soonest reset still ahead. */
  #scheduleReset(): void {
    this.#resetTimer?.();
    this.#resetTimer = null;
    if (this.#a.closed) return;
    const now = this.#a.host.ports.clock.now();
    let soonest = Number.POSITIVE_INFINITY;
    for (const { limit: l } of this.#kept.values()) {
      const at = l.resetsAt && !l.reset ? Date.parse(l.resetsAt) : Number.NaN;
      if (at > now && at < soonest) soonest = at;
    }
    if (soonest === Number.POSITIVE_INFINITY) return;
    this.#resetTimer = this.#a.host.ports.clock.setTimer(
      Math.min(soonest - now, MAX_TIMER_MS),
      () => {
        this.#resetTimer = null;
        // Early when the reset was more than a day off: nothing has passed yet, so this re-arms.
        const reset = this.#markResets();
        this.#scheduleReset();
        if (reset.length === 0) return;
        const providers = [...new Set(reset.map((s) => s.provider))];
        this.#save(...providers).catch((err) => this.#a.log("plan limits reset failed", err));
        for (const s of reset) {
          this.#later(RESET_GRACE_MS, () => void this.read(s.provider, true, s.account));
        }
      },
    );
  }

  #later(ms: number, fn: () => void): void {
    const cancel = this.#a.host.ports.clock.setTimer(ms, () => {
      this.#timers.delete(cancel);
      fn();
    });
    this.#timers.add(cancel);
  }
}

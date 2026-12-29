// The prepaid credits left on the key a provider bills, for the `usage` topic (M3.34): OpenRouter's.
// Read when a window opens the topic (the sidebar shows them, decisions/0025) unless they were read
// within a minute, when the provider becomes ready after that, when the Usage page asks
// (`usage.refreshCredits`, sent when it opens), after a turn on the provider ends, and after its key
// changes; never on a timer. One read per provider at a time: an
// ask that comes in during a read gets one more read after it, so the number shown is never older
// than the last ask. A failed read publishes `remainingUsd: null` ("unavailable"), never the last
// number; a provider that isn't ready, or has no key, shows nothing.
import type { ProviderCredits, ProviderId } from "@mythra/protocol";
import type { Attached } from "./base.ts";

/** A window that opens doesn't read again what was read this recently. */
const FRESH_MS = 60_000;

export class ProviderCreditsReader {
  readonly #a: Attached;
  readonly #credits = new Map<ProviderId, ProviderCredits>();
  readonly #reading = new Map<ProviderId, Promise<void>>();
  readonly #again = new Set<ProviderId>();
  /** When each provider's last read began. */
  readonly #readAt = new Map<ProviderId, number>();
  /** Someone opened the topic, so credits are wanted without being asked for. */
  #opened = false;

  constructor(a: Attached) {
    this.#a = a;
  }

  list(): ProviderCredits[] {
    return [...this.#credits.values()].sort((x, y) => x.provider.localeCompare(y.provider));
  }

  /** Reads every provider that reports credits. Never blocks the caller. */
  refreshAll(): void {
    for (const id of this.#providers()) void this.read(id);
  }

  /** The topic was opened (the app opened, or connected again): reads what isn't fresh. */
  topicOpened(): void {
    this.#opened = true;
    const now = this.#a.host.ports.clock.now();
    for (const id of this.#providers()) {
      const last = this.#readAt.get(id);
      if (last === undefined || now - last >= FRESH_MS) void this.read(id);
    }
  }

  /** Detection was published: a provider that became ready is read, one that no longer is goes. */
  providersChanged(): void {
    if (!this.#opened) return;
    const { providers } = this.#a.host.ports;
    for (const id of this.#providers()) {
      const ready = providers.info(id)?.status === "ready";
      if (ready !== this.#credits.has(id) && !this.#reading.has(id)) void this.read(id);
    }
  }

  /** A turn on this provider ended: what is left may have changed. */
  turnEnded(provider: ProviderId): void {
    if (this.#providers().includes(provider)) void this.read(provider);
  }

  /** A key changed and detection ran again: re-reads what is shown, so no other key's number stays. */
  keyChanged(): void {
    for (const id of this.#credits.keys()) void this.read(id);
  }

  /** Resolves when this read, and any asked for while it ran, has been published. */
  read(provider: ProviderId): Promise<void> {
    const inFlight = this.#reading.get(provider);
    if (inFlight) {
      this.#again.add(provider);
      return inFlight;
    }
    const run = this.#read(provider)
      .catch((err) => this.#a.log(`reading ${provider}'s credits failed`, err))
      .finally(() => {
        this.#reading.delete(provider);
        return this.#again.delete(provider) && !this.#a.closed ? this.read(provider) : undefined;
      });
    this.#reading.set(provider, run);
    return run;
  }

  #providers(): readonly ProviderId[] {
    return this.#a.host.ports.providers.creditProviders?.() ?? [];
  }

  async #read(provider: ProviderId): Promise<void> {
    const { providers, clock } = this.#a.host.ports;
    this.#readAt.set(provider, clock.now());
    await providers.whenDetected?.();
    if (this.#a.closed || !providers.readCredits) return;
    const info = providers.info(provider);
    if (info?.status !== "ready" || !info.capabilities.credits) return this.#apply(provider, null);
    const readAt = new Date(clock.now()).toISOString();
    try {
      const report = await providers.readCredits(provider);
      await this.#apply(
        provider,
        report && {
          provider,
          remainingUsd: report.remainingUsd,
          bound: report.bound,
          ...(report.totalUsd === undefined ? {} : { totalUsd: report.totalUsd }),
          ...(report.resets ? { resets: report.resets } : {}),
          readAt,
        },
      );
    } catch (err) {
      // The adapter scrubs its key from the message. Say "unavailable" rather than keep a number.
      this.#a.log(`reading ${provider}'s credits failed`, err);
      await this.#apply(provider, { provider, remainingUsd: null, readAt });
    }
  }

  /** Publishes the provider's credits; null removes them. */
  async #apply(provider: ProviderId, next: ProviderCredits | null): Promise<void> {
    const before = this.#credits.get(provider);
    if (!next && !before) return;
    if (next) this.#credits.set(provider, next);
    else this.#credits.delete(provider);
    if (this.#a.closed) return;
    await this.#a.write((tx) => {
      const ref = { type: "providerCredits" as const, id: provider };
      tx.change(next ? { op: "upsert", ref, value: next } : { op: "remove", ref }, ["usage"]);
    });
  }
}

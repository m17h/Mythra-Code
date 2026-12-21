// The prepaid credits left on the key a provider bills, for the `usage` topic (M3.34): OpenRouter's.
// Read when the Usage page asks (`usage.refreshCredits`, sent when it opens), after a turn on the
// provider ends, and after its key changes; never on a timer. One read per provider at a time: an
// ask that comes in during a read gets one more read after it, so the number shown is never older
// than the last ask. A failed read publishes `remainingUsd: null` ("unavailable"), never the last
// number; a provider that isn't ready, or has no key, shows nothing.
import type { ProviderCredits, ProviderId } from "@mythra/protocol";
import type { Attached } from "./base.ts";

export class ProviderCreditsReader {
  readonly #a: Attached;
  readonly #credits = new Map<ProviderId, ProviderCredits>();
  readonly #reading = new Map<ProviderId, Promise<void>>();
  readonly #again = new Set<ProviderId>();

  constructor(a: Attached) {
    this.#a = a;
  }

  list(): ProviderCredits[] {
    return [...this.#credits.values()].sort((x, y) => x.provider.localeCompare(y.provider));
  }

  /** Reads every provider that reports credits. Never blocks the caller. */
  refreshAll(): void {
    for (const id of this.#a.host.ports.providers.creditProviders?.() ?? []) void this.read(id);
  }

  /** A turn on this provider ended: what is left may have changed. */
  turnEnded(provider: ProviderId): void {
    if (this.#a.host.ports.providers.creditProviders?.().includes(provider)) {
      void this.read(provider);
    }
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

  async #read(provider: ProviderId): Promise<void> {
    const providers = this.#a.host.ports.providers;
    await providers.whenDetected?.();
    if (this.#a.closed || !providers.readCredits) return;
    const info = providers.info(provider);
    if (info?.status !== "ready" || !info.capabilities.credits) return this.#apply(provider, null);
    const readAt = new Date(this.#a.host.ports.clock.now()).toISOString();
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

// The model list each provider gave last, and one look at a provider at a time. Listing models can mean
// starting the provider's CLI, so the list a detection reads is kept for whoever asks next: the first
// new thread after the first-run setup names its model without starting the CLI again.
import type { BillingChoice, ProviderId } from "@mythra/protocol";
import type { ProviderModel } from "@mythra/provider-kit";

/** How long a list serves before the provider is asked again; the adapters' own catalogs match. */
const FRESH_MS = 60_000;

const settled = (p: Promise<unknown> | undefined) => p?.then(ignore, ignore);
const ignore = () => {};

export class ProviderModels {
  /** By provider and who pays: a key and a sign-in can list different models. */
  readonly #lists = new Map<string, { at: number; models: ProviderModel[] }>();
  readonly #reading = new Map<string, Promise<ProviderModel[]>>();
  readonly #detecting = new Map<ProviderId, Promise<void>>();
  /** The detection that starts when the running one ends. */
  readonly #next = new Map<ProviderId, Promise<void>>();

  /** What a detection found; null when the provider isn't ready, so nothing kept stands for it. */
  keep(id: ProviderId, billing: BillingChoice | undefined, models: ProviderModel[] | null): void {
    const key = keyOf(id, billing);
    if (models) this.#lists.set(key, { at: Date.now(), models });
    else this.#lists.delete(key);
  }

  /**
   * Runs a detection of the provider, never two at once. One asked for while another runs starts
   * after it (what changed since must be seen), and everyone who asks meanwhile shares that one.
   */
  detection(id: ProviderId, run: () => Promise<void>): Promise<void> {
    const waiting = this.#next.get(id);
    if (waiting) return waiting;
    const start = () => {
      this.#next.delete(id);
      const p = run().finally(() => this.#detecting.delete(id));
      this.#detecting.set(id, p);
      return p;
    };
    const running = this.#detecting.get(id);
    if (!running) return start();
    const next = running.then(start, start);
    this.#next.set(id, next);
    return next;
  }

  /** The provider's models: the kept list while it's fresh, else one read, shared. */
  async read(
    id: ProviderId,
    billing: () => BillingChoice | undefined,
    list: () => Promise<ProviderModel[]>,
  ): Promise<ProviderModel[]> {
    for (;;) {
      const key = keyOf(id, billing());
      const kept = this.#lists.get(key);
      if (kept && Date.now() - kept.at < FRESH_MS) return kept.models;
      const detecting = this.#next.get(id) ?? this.#detecting.get(id);
      if (detecting) {
        // It brings the list along.
        await settled(detecting);
        continue;
      }
      const reading = this.#reading.get(key);
      if (reading) return reading;
      const p = list()
        .then((models) => {
          this.#lists.set(key, { at: Date.now(), models });
          return models;
        })
        .finally(() => this.#reading.delete(key));
      this.#reading.set(key, p);
      return p;
    }
  }

  /** Resolves once no list of the provider is being read. */
  async idle(id: ProviderId, billing: BillingChoice | undefined): Promise<void> {
    await settled(this.#reading.get(keyOf(id, billing)));
  }
}

const keyOf = (id: ProviderId, billing: BillingChoice | undefined) => `${id} ${billing ?? ""}`;

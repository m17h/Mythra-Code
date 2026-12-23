// The programs behind the providers, for Settings › Updates: which providers share one, what the
// user installed, and keeping everything off a program while an update replaces its files.
import type { ProviderId } from "@mythra/protocol";
import type { DetectContext, InstalledProgram, ProviderAdapter } from "@mythra/provider-kit";
import type { ProviderProgramsPort } from "./ports.ts";

export class ProviderPrograms implements ProviderProgramsPort {
  readonly #adapters: () => [ProviderId, ProviderAdapter][];
  readonly #ctx: (provider: ProviderId) => DetectContext;
  /** Open (or opening) sessions per provider. */
  readonly #open = new Map<ProviderId, number>();
  readonly #held = new Map<ProviderId, Promise<unknown>>();

  constructor(
    adapters: () => [ProviderId, ProviderAdapter][],
    ctx: (provider: ProviderId) => DetectContext,
  ) {
    this.#adapters = adapters;
    this.#ctx = ctx;
  }

  list() {
    const all = this.#adapters().flatMap(([provider, a]) =>
      a.updates ? [{ provider, name: a.displayName, program: a.updates.program }] : [],
    );
    // The adapter named after the program owns it.
    const owners = all.filter((x) => x.provider === x.program);
    return owners.map(({ provider, name, program }) => ({
      provider,
      name,
      providers: all.filter((x) => x.program === program).map((x) => x.provider),
    }));
  }

  async inspect(provider: ProviderId, startMs?: number): Promise<InstalledProgram | null> {
    const ctx = { ...this.#ctx(provider), ...(startMs === undefined ? {} : { startMs }) };
    return (await this.#support(provider)?.inspect(ctx)) ?? null;
  }

  explain(provider: ProviderId, log: string): string | null {
    return this.#support(provider)?.explain?.(log) ?? null;
  }

  finished(provider: ProviderId, log: string): boolean {
    return this.#support(provider)?.finished?.(log) ?? false;
  }

  openSessions(providers: readonly ProviderId[]): number {
    return providers.reduce((n, p) => n + (this.#open.get(p) ?? 0), 0);
  }

  async hold<T>(
    providers: readonly ProviderId[],
    fn: (release: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    const release = async () => {
      await Promise.all(providers.map((p) => this.#support(p)?.release?.()));
    };
    // `fn` starts only once new work is held back.
    const run = Promise.resolve().then(() => fn(release));
    const settled = run.catch(() => {});
    for (const p of providers) this.#held.set(p, settled);
    try {
      return await run;
    } finally {
      for (const p of providers) if (this.#held.get(p) === settled) this.#held.delete(p);
    }
  }

  /** Resolves once no update replaces the provider's program. */
  async free(provider: ProviderId): Promise<void> {
    for (let held = this.#held.get(provider); held; held = this.#held.get(provider)) await held;
  }

  /** Counts a session about to open, once the program is free; the answer uncounts it, once. */
  async opening(provider: ProviderId): Promise<() => void> {
    await this.free(provider);
    this.#open.set(provider, (this.#open.get(provider) ?? 0) + 1);
    let counted = true;
    return () => {
      if (!counted) return;
      counted = false;
      this.#open.set(provider, (this.#open.get(provider) ?? 1) - 1);
    };
  }

  #support(provider: ProviderId) {
    return this.#adapters().find(([id]) => id === provider)?.[1].updates;
  }
}

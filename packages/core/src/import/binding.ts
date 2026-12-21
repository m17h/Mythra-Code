// The binding an imported thread keeps (PLAN M7.1): its 1.x provider and model where 2.0 has them,
// and a permission mode the provider reports now, Ask when it has one. Never a mode the provider
// doesn't list: a send re-resolves the binding and refuses an unknown mode (fails closed).
import type { V1Provider, V1Thread } from "@mythra/import-v1";
import type { Binding, Checkout, ProviderId, Settings } from "@mythra/protocol";
import type { ProviderPort } from "../engine/ports.ts";

/** 1.x's providers in 2.0. LM Studio ran through Codex in 1.x; 2.0 has no LM Studio of its own. */
const PROVIDERS: Record<V1Provider, ProviderId> = {
  openai: "codex",
  openrouter: "openrouter",
  lmstudio: "codex",
  claude: "claude",
  cursor: "cursor",
};

export const providerFor = (p: V1Provider | null): ProviderId => (p ? PROVIDERS[p] : "codex");

export class ImportBindings {
  readonly #providers: ProviderPort;
  readonly #settings: Settings;
  readonly #models = new Map<ProviderId, string>();

  constructor(providers: ProviderPort, settings: Settings) {
    this.#providers = providers;
    this.#settings = settings;
  }

  /** Each provider's default model, asked once per run. */
  async prepare(threads: readonly V1Thread[]): Promise<void> {
    for (const id of new Set(threads.map((t) => providerFor(t.provider)))) {
      const models = await this.#providers.models?.(id).catch(() => []);
      const model = models?.find((m) => m.default)?.id ?? models?.[0]?.id;
      if (model) this.#models.set(id, model);
    }
  }

  for(t: V1Thread, checkout: Checkout): Binding {
    const provider = providerFor(t.provider);
    const info = this.#providers.info(provider);
    const modes = info?.capabilities.permissionModes ?? [];
    const own = this.#settings.providers[provider];
    const mode =
      modes.find((m) => m.id === own?.defaultPermissionMode) ??
      modes.find((m) => m.level === "ask") ??
      modes.find((m) => m.level === "readOnly") ??
      modes[0];
    // A 1.x model id is the same CLI's; LM Studio's local models aren't Codex's.
    const kept = t.provider === "lmstudio" ? null : t.model;
    return {
      provider,
      model: kept ?? own?.defaultModel ?? this.#models.get(provider) ?? "default",
      effort: null,
      permissionMode: mode?.id ?? "default",
      accessLevel: mode?.level ?? "ask",
      authFingerprint: info?.auth.fingerprint ?? "",
      billing: info?.auth.billing ?? "unknown",
      checkoutId: checkout.id,
      checkoutIdentity: checkout.identity,
      isolated: info?.isolated ?? false,
    };
  }
}

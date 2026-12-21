// The API keys Claude and Codex can bill (M3.32, decisions/0011): `providers.setKey` and
// `providers.clearKey` for them, each key in its own OS keychain entry, apart from the dictation
// key OpenRouter shares (voice.ts serves that one). Nothing here copies the command's args anywhere,
// so the key never reaches an event, a receipt, a log line or an error. Once the command commits,
// that provider is detected again: it reads its entry itself, and Settings hears the new state.
import type { engine } from "@mythra/core";
import type { ProviderId } from "@mythra/protocol";
import { type SecretBackend, saveProviderKey } from "@mythra/voice";
import type { Attached, Tx } from "./base.ts";
import { toEngineError } from "./voice.ts";

export interface ProviderKeysDeps {
  /** One keychain entry per provider that can bill a key (`PROVIDER_KEY_ACCOUNTS`). */
  backends: Partial<Record<ProviderId, SecretBackend>>;
  /** After a command that changed a key commits: detect that provider again. */
  changed?: (provider: ProviderId) => Promise<void>;
}

export class ProviderKeys {
  readonly #a: Attached;
  readonly #deps: ProviderKeysDeps;

  constructor(a: Attached, deps: ProviderKeysDeps) {
    this.#a = a;
    this.#deps = deps;
  }

  /** The key commands for a provider with an entry here; OpenRouter's go to voice. */
  owns(call: Pick<engine.CommandCall, "method" | "args">): boolean {
    if (call.method !== "providers.setKey" && call.method !== "providers.clearKey") return false;
    return this.#backend(call.args) !== undefined;
  }

  async command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const backend = this.#backend(call.args);
    const provider = (call.args as { provider: ProviderId }).provider;
    if (!backend) return undefined;
    try {
      if (call.method === "providers.setKey") {
        await saveProviderKey(backend, (call.args as { key: string }).key);
      } else {
        await backend.remove();
      }
    } catch (err) {
      throw toEngineError(err);
    }
    const changed = this.#deps.changed;
    if (changed) {
      tx.afterCommit(() =>
        changed(provider).catch((err) =>
          this.#a.log(`re-detecting ${provider} after a key change failed`, err),
        ),
      );
    }
    return {};
  }

  #backend(args: unknown): SecretBackend | undefined {
    const provider = (args as { provider?: unknown } | null)?.provider;
    if (typeof provider !== "string") return undefined;
    return this.#deps.backends[provider as ProviderId];
  }
}

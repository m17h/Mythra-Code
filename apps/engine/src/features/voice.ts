// Voice dictation (PLAN.md M3.10): the user's OpenAI or OpenRouter key in the OS credential store,
// and transcription of a clip the client recorded. The key never appears in an event, a receipt, a
// log line or an error: @mythra/voice has no getter and scrubs upstream text, and nothing here
// copies the command's args anywhere. The OpenRouter provider runs on the same entry (M3.25,
// decisions/0010), so its `providers.setKey` and `providers.clearKey` are served here too, and any
// change to the entry re-detects that provider once the command commits. Claude's and Codex's keys
// have entries of their own (provider-keys.ts).
import type { engine } from "@mythra/core";
import type { Settings } from "@mythra/protocol";
import { createVoice, type SecretBackend, type Voice, VoiceError } from "@mythra/voice";
import { type Attached, EngineError, type Tx } from "./base.ts";

export interface VoiceDeps {
  backend: SecretBackend;
  /** Tests point these at a fake upstream. */
  fetch?: typeof fetch;
  endpoints?: Partial<Record<"openai" | "openrouter", string>>;
  timeoutMs?: number;
  /** After a command that changed the key commits: re-detect the providers that run on it. */
  keyChanged?: () => Promise<void>;
}

/** Providers whose key is this entry. */
const KEYED_PROVIDERS: ReadonlySet<string> = new Set(["openrouter"]);

/** A VoiceError as the protocol error the voice package names; its message is already scrubbed. */
export function toEngineError(err: unknown): unknown {
  if (!(err instanceof VoiceError)) return err;
  const code = err.protocolCode;
  if (code === "INVALID_PARAMS") return new EngineError(code, err.message, { details: [] });
  return new EngineError(code, err.message, { retryable: err.retryable });
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toEngineError(err);
  }
}

export class VoiceFeature {
  readonly #a: Attached;
  readonly #voice: Voice;
  readonly #keyChanged: (() => Promise<void>) | undefined;

  /** The `providers.*` commands this feature serves. */
  static ownsKey(method: string): boolean {
    return method === "providers.setKey" || method === "providers.clearKey";
  }

  constructor(a: Attached, deps: VoiceDeps) {
    this.#a = a;
    this.#keyChanged = deps.keyChanged;
    this.#voice = createVoice({
      backend: deps.backend,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.endpoints ? { endpoints: deps.endpoints } : {}),
      ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    });
  }

  status(): Promise<unknown> {
    return guarded(() => this.#voice.status());
  }

  /** Transcription is an upstream request: it runs before the global lane (`prepare`). */
  async prepare(call: Omit<engine.CommandCall, "prepared">): Promise<unknown> {
    if (call.method !== "voice.transcribe") return undefined;
    const a = call.args as { audioBase64: string; mime: string; language?: string };
    const audio = Buffer.from(a.audioBase64, "base64");
    const model = (await this.#settings())?.voice.model?.trim();
    return guarded(() =>
      this.#voice.transcribe({
        audio,
        mime: a.mime,
        ...(a.language ? { language: a.language } : {}),
        ...(model ? { model } : {}),
      }),
    );
  }

  async command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    switch (call.method) {
      case "voice.transcribe":
        return { text: (call.prepared as { text: string }).text };
      case "voice.setKey": {
        const a = call.args as { provider: "openai" | "openrouter"; key: string };
        await guarded(() => this.#voice.setKey(a.provider, a.key));
        this.#changed(tx);
        return {};
      }
      case "voice.clearKey":
        await guarded(() => this.#voice.clearKey());
        this.#changed(tx);
        return {};
      case "providers.setKey": {
        const a = call.args as { provider: string; key: string };
        this.#keyed(a.provider);
        await guarded(() => this.#voice.setKey("openrouter", a.key));
        this.#changed(tx);
        return {};
      }
      case "providers.clearKey": {
        this.#keyed((call.args as { provider: string }).provider);
        // Only an OpenRouter key is this provider's to remove; an OpenAI dictation key stays.
        const now = await guarded(() => this.#voice.status());
        if (now.provider === "openrouter") await guarded(() => this.#voice.clearKey());
        this.#changed(tx);
        return {};
      }
      default:
        return undefined;
    }
  }

  #keyed(provider: string): void {
    if (KEYED_PROVIDERS.has(provider)) return;
    throw new EngineError("CAPABILITY_UNSUPPORTED", `${provider} has no key Mythra keeps`);
  }

  #changed(tx: Tx): void {
    const refresh = this.#keyChanged;
    if (!refresh) return;
    tx.afterCommit(() =>
      refresh().catch((err) =>
        this.#a.log("re-detecting providers after a key change failed", err),
      ),
    );
  }

  async #settings(): Promise<Settings | null> {
    const row = await this.#a.store.get<{ doc: string }>("SELECT doc FROM settings WHERE id = 1");
    return row ? (JSON.parse(row.doc) as Settings) : null;
  }
}

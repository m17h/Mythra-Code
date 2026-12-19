// Voice dictation (PLAN.md M3.10): the user's OpenAI or OpenRouter key in the OS credential store,
// and transcription of a clip the client recorded. The key never appears in an event, a receipt, a
// log line or an error: @mythra/voice has no getter and scrubs upstream text, and nothing here
// copies the command's args anywhere.
import type { engine } from "@mythra/core";
import type { Settings } from "@mythra/protocol";
import { createVoice, type SecretBackend, type Voice, VoiceError } from "@mythra/voice";
import { type Attached, EngineError } from "./base.ts";

export interface VoiceDeps {
  backend: SecretBackend;
  /** Tests point these at a fake upstream. */
  fetch?: typeof fetch;
  endpoints?: Partial<Record<"openai" | "openrouter", string>>;
  timeoutMs?: number;
}

/** A VoiceError as the protocol error the voice package names; its message is already scrubbed. */
function toEngineError(err: unknown): unknown {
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

  constructor(a: Attached, deps: VoiceDeps) {
    this.#a = a;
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

  async command(call: engine.CommandCall): Promise<unknown> {
    switch (call.method) {
      case "voice.transcribe":
        return { text: (call.prepared as { text: string }).text };
      case "voice.setKey": {
        const a = call.args as { provider: "openai" | "openrouter"; key: string };
        await guarded(() => this.#voice.setKey(a.provider, a.key));
        return {};
      }
      case "voice.clearKey":
        await guarded(() => this.#voice.clearKey());
        return {};
      default:
        return undefined;
    }
  }

  async #settings(): Promise<Settings | null> {
    const row = await this.#a.store.get<{ doc: string }>("SELECT doc FROM settings WHERE id = 1");
    return row ? (JSON.parse(row.doc) as Settings) : null;
  }
}

// The voice service the engine wires to `voice.status`, `voice.setKey`, `voice.clearKey` and
// `voice.transcribe`. The key is read inside this closure for each request and never returned:
// there is no getter, and errors are scrubbed (errors.ts).
import { VoiceError } from "./errors.ts";
import {
  DEFAULT_ENDPOINTS,
  DEFAULT_MODELS,
  type HttpDeps,
  MAX_AUDIO_BYTES,
  normalizeMime,
  postTranscription,
  probeKey,
} from "./http.ts";
import {
  decodeStored,
  encodeStored,
  type SecretBackend,
  type StoredKey,
  type VoiceProvider,
  validateKey,
} from "./key-store.ts";

export const DEFAULT_TIMEOUT_MS = 60_000;

export interface VoiceOptions {
  readonly backend: SecretBackend;
  /** Injected for tests; defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** Base URLs; tests point these at a local mock server. */
  readonly endpoints?: Partial<Record<VoiceProvider, string>>;
  readonly timeoutMs?: number;
}

/** Matches the `voice.status` result in protocol.md. */
export interface VoiceStatus {
  readonly configured: boolean;
  readonly provider?: VoiceProvider;
}

export interface TranscribeInput {
  readonly audio: Uint8Array;
  /** The MediaRecorder type, codec parameters allowed (`audio/webm;codecs=opus`). */
  readonly mime: string;
  readonly language?: string;
  /** Overrides the provider's default model (settings `voice.model`). */
  readonly model?: string;
  readonly signal?: AbortSignal;
}

export interface TestConnectionInput {
  /** Test a key before saving it; omitted, the stored key is tested. */
  readonly candidate?: { readonly provider: VoiceProvider; readonly key: string };
  readonly signal?: AbortSignal;
}

export interface Voice {
  status(): Promise<VoiceStatus>;
  setKey(provider: VoiceProvider, key: string): Promise<void>;
  clearKey(): Promise<void>;
  /** Resolves when the provider accepts the key; rejects with a typed `VoiceError` otherwise. */
  testConnection(input?: TestConnectionInput): Promise<void>;
  transcribe(input: TranscribeInput): Promise<{ text: string }>;
}

export function createVoice(opts: VoiceOptions): Voice {
  const deps: HttpDeps = {
    fetch: opts.fetch ?? globalThis.fetch,
    endpoints: { ...DEFAULT_ENDPOINTS, ...opts.endpoints },
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  };
  const { backend } = opts;

  const stored = async (): Promise<StoredKey> => {
    const cred = decodeStored(await backend.read());
    if (!cred) throw new VoiceError("noKey", "No voice API key is set");
    return cred;
  };

  return {
    async status() {
      const cred = decodeStored(await backend.read());
      return cred ? { configured: true, provider: cred.provider } : { configured: false };
    },

    async setKey(provider, key) {
      await backend.write(encodeStored(validateKey(provider, key)));
    },

    async clearKey() {
      await backend.remove();
    },

    async testConnection(input = {}) {
      const cred = input.candidate
        ? validateKey(input.candidate.provider, input.candidate.key)
        : await stored();
      await probeKey(deps, cred, input.signal);
    },

    async transcribe(input) {
      const mime = normalizeMime(input.mime);
      if (input.audio.byteLength === 0)
        throw new VoiceError("badRequest", "The recording is empty");
      if (input.audio.byteLength > MAX_AUDIO_BYTES) {
        throw new VoiceError("badRequest", "The recording is larger than 6 MiB");
      }
      const cred = await stored();
      const text = await postTranscription(
        deps,
        cred,
        {
          audio: input.audio,
          mime,
          model: input.model ?? DEFAULT_MODELS[cred.provider],
          language: input.language,
        },
        input.signal,
      );
      return { text };
    },
  };
}

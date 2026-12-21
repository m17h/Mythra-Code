// @mythra/voice: the voice API key in the OS credential store, and dictation via OpenAI or
// OpenRouter transcription.
export { parseRetryAfter, redact, VoiceError, type VoiceErrorKind } from "./errors.ts";
export {
  AUDIO_MIME,
  type AudioMime,
  DEFAULT_ENDPOINTS,
  DEFAULT_MODELS,
  MAX_AUDIO_BYTES,
  normalizeMime,
} from "./http.ts";
export {
  DEFAULT_ACCOUNT,
  type KeyringOptions,
  keyringBackend,
  memoryBackend,
  type OpenRouterKeyRead,
  readOpenRouterKey,
  type SecretBackend,
  type VoiceProvider,
} from "./key-store.ts";
export {
  createVoice,
  DEFAULT_TIMEOUT_MS,
  type TestConnectionInput,
  type TranscribeInput,
  type Voice,
  type VoiceOptions,
  type VoiceStatus,
} from "./voice.ts";

export const packageName = "@mythra/voice";

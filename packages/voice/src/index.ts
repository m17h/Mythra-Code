// @mythra/voice: the voice API key in the OS credential store, and dictation via OpenAI or
// OpenRouter transcription.
export { VoiceError } from "./errors.ts";
export {
  DEFAULT_ACCOUNT,
  GITHUB_ACCOUNT,
  type KeyedProvider,
  keyringBackend,
  memoryBackend,
  PROVIDER_KEY_ACCOUNTS,
  readOpenRouterKey,
  readProviderKey,
  type SecretBackend,
  saveProviderKey,
} from "./key-store.ts";
export {
  createVoice,
  type Voice,
} from "./voice.ts";

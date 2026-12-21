# @mythra/voice

Dictation for the composer (PLAN.md section 1, product.md §2.16): the user's OpenAI or OpenRouter key
in the OS credential store, and transcription of a MediaRecorder clip.

```ts
const voice = createVoice({ backend: keyringBackend({ service: "com.mythra.code.beta" }) });
await voice.setKey("openai", key);          // voice.setKey (host scope)
await voice.testConnection();               // or { candidate: { provider, key } } before saving
await voice.status();                       // voice.status: { configured, provider? }, never the key
await voice.transcribe({ audio, mime, language, model, signal }); // voice.transcribe → { text }
await voice.clearKey();                     // voice.clearKey
```

- **No getter.** The key is read inside `createVoice` for each request and is never returned, logged
  or put in an error. The one exception is `readOpenRouterKey(backend)`: the OpenRouter provider
  (M3.25, decisions/0010) runs on the same entry, so the engine reads an OpenRouter key (never an
  OpenAI one) to put in its Codex process's environment, and nowhere else. Upstream error text is scrubbed of the key and of anything shaped like a key.
- **Errors** are `VoiceError` with a `kind` (`noKey`, `auth`, `rateLimit`, `quota`, `network`,
  `timeout`, `cancelled`, `badRequest`, `upstream`, `keychain`), `retryable`, `retryAfterMs` and the
  `protocolCode` to answer with (`VOICE_KEY_MISSING`, `UPSTREAM_FAILED`, ...). Nothing retries.
- **APIs:** OpenAI `POST /v1/audio/transcriptions` (multipart, default `gpt-4o-mini-transcribe`);
  OpenRouter `POST /api/v1/audio/transcriptions` (JSON, base64 `input_audio`, default
  `openai/gpt-4o-mini-transcribe`). The key probe is `GET /v1/models` or `GET /api/v1/key`.
- **Limits:** 6 MiB of audio (protocol.md), a 60 s default deadline, and the caller's `AbortSignal`.

## Credential store and packaging

`@napi-rs/keyring` 2.1.2 (Rust `keyring` crate through napi-rs; Windows Credential Manager, macOS
Keychain, Secret Service). Prebuilt binaries ship as optional dependencies, so nothing compiles on
install; Windows x64 is `@napi-rs/keyring-win32-x64-msvc` (one 1.9 MB `.node` file). Checked on
2026-12-19: a set/get/delete round trip works on Node 22.18 and on the staged Node 24.24.

The engine is an esbuild bundle, and esbuild can't inline a `.node` file. When the engine starts
using this package, the desktop stage step has to:

1. mark `@napi-rs/keyring` as `external` in `bundleEngine` (`apps/desktop/scripts/desktop.mjs`);
2. copy `node_modules/@napi-rs/keyring/` and the platform package
   (`@napi-rs/keyring-win32-x64-msvc/`) into `binaries/engine/node_modules/@napi-rs/`, which the
   `resources` mapping already ships next to `engine.mjs`;
3. sign the `.node` file with the other sidecars once signing exists (D6).

The module is imported lazily, so a bundle without it still starts; voice then fails with `keychain`.
Tests use `memoryBackend()` and never touch the real credential store.

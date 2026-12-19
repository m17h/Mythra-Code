// The two upstream APIs. OpenAI takes a multipart upload at /v1/audio/transcriptions; OpenRouter
// takes JSON with base64 `input_audio` at /api/v1/audio/transcriptions
// (https://openrouter.ai/docs/guides/overview/multimodal/stt). Nothing here retries.
import { errorFromResponse, redact, VoiceError } from "./errors.ts";
import type { StoredKey, VoiceProvider } from "./key-store.ts";

export const AUDIO_MIME = ["audio/webm", "audio/ogg", "audio/wav", "audio/mp4"] as const;
export type AudioMime = (typeof AUDIO_MIME)[number];

/** protocol.md `voice.transcribe`: at most 6 MiB of decoded audio. */
export const MAX_AUDIO_BYTES = 6 * 1024 * 1024;

export const DEFAULT_MODELS: Record<VoiceProvider, string> = {
  openai: "gpt-4o-mini-transcribe",
  openrouter: "openai/gpt-4o-mini-transcribe",
};

export const DEFAULT_ENDPOINTS: Record<VoiceProvider, string> = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

const EXT: Record<AudioMime, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  // Safari's MediaRecorder writes MP4 audio; OpenRouter calls that format m4a.
  "audio/mp4": "m4a",
};

/** `audio/webm;codecs=opus` → `audio/webm`; anything outside the four formats is refused. */
export function normalizeMime(mime: string): AudioMime {
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  const found = AUDIO_MIME.find((m) => m === base);
  if (!found) throw new VoiceError("badRequest", `Unsupported audio type: ${base || "(none)"}`);
  return found;
}

export interface HttpDeps {
  readonly fetch: typeof fetch;
  readonly endpoints: Record<VoiceProvider, string>;
  readonly timeoutMs: number;
}

export interface TranscribeRequest {
  readonly audio: Uint8Array;
  readonly mime: AudioMime;
  readonly model: string;
  readonly language?: string | undefined;
}

/** Run one request with a deadline and the caller's abort signal, mapping every failure. */
async function call(
  deps: HttpDeps,
  cred: StoredKey,
  path: string,
  init: RequestInit,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  if (signal?.aborted) throw new VoiceError("cancelled", "Cancelled");
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, deps.timeoutMs);
  const onAbort = () => ctl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const label = cred.provider === "openai" ? "OpenAI" : "OpenRouter";
  try {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${cred.key}`);
    if (cred.provider === "openrouter") headers.set("x-title", "Mythra Code");
    const res = await deps.fetch(`${deps.endpoints[cred.provider]}${path}`, {
      ...init,
      headers,
      signal: ctl.signal,
    });
    const text = await res.text();
    if (!res.ok) throw errorFromResponse(label, res.status, text, res.headers, cred.key);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new VoiceError("upstream", `${label} ${res.status}: the reply was not JSON`, {
        status: res.status,
      });
    }
  } catch (err) {
    if (err instanceof VoiceError) throw err;
    if (timedOut) {
      throw new VoiceError("timeout", `${label} did not answer within ${deps.timeoutMs} ms`);
    }
    if (signal?.aborted) throw new VoiceError("cancelled", "Cancelled");
    const cause = err instanceof Error ? (err.cause instanceof Error ? err.cause : err) : undefined;
    const reason = redact(cause?.message ?? String(err), cred.key);
    throw new VoiceError("network", `Could not reach ${label}: ${reason}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function requestInit(cred: StoredKey, req: TranscribeRequest): { path: string; init: RequestInit } {
  if (cred.provider === "openai") {
    const form = new FormData();
    const bytes = new Uint8Array(req.audio); // a copy backed by a plain ArrayBuffer
    form.set("file", new Blob([bytes], { type: req.mime }), `audio.${EXT[req.mime]}`);
    form.set("model", req.model);
    form.set("response_format", "json");
    if (req.language) form.set("language", req.language);
    return { path: "/audio/transcriptions", init: { method: "POST", body: form } };
  }
  const body = {
    model: req.model,
    input_audio: { data: Buffer.from(req.audio).toString("base64"), format: EXT[req.mime] },
    ...(req.language ? { language: req.language } : {}),
  };
  return {
    path: "/audio/transcriptions",
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

export async function postTranscription(
  deps: HttpDeps,
  cred: StoredKey,
  req: TranscribeRequest,
  signal?: AbortSignal,
): Promise<string> {
  const { path, init } = requestInit(cred, req);
  const reply = await call(deps, cred, path, init, signal);
  const text = (reply as { text?: unknown } | null)?.text;
  if (typeof text !== "string") {
    throw new VoiceError("upstream", "The transcription reply had no text");
  }
  return text.trim();
}

/** A cheap authenticated GET: OpenAI lists models, OpenRouter describes the key. */
export async function probeKey(
  deps: HttpDeps,
  cred: StoredKey,
  signal?: AbortSignal,
): Promise<void> {
  const path = cred.provider === "openai" ? "/models" : "/key";
  await call(deps, cred, path, { method: "GET" }, signal);
}

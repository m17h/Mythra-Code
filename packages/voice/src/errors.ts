// Typed voice errors. A message never carries the API key: upstream text is scrubbed and truncated
// before it lands in an error, because errors end up in logs and in RPC error objects.
import type { ERROR_CODES } from "@mythra/protocol";

export type VoiceErrorKind =
  /** No key in the credential store (VOICE_KEY_MISSING). */
  | "noKey"
  /** The provider rejected the key (401/403). */
  | "auth"
  /** 429 without a quota code: try again later. */
  | "rateLimit"
  /** Out of credit or quota (OpenAI `insufficient_quota`, OpenRouter 402). Retrying won't help. */
  | "quota"
  /** The request never got an HTTP answer (DNS, refused, reset, TLS). */
  | "network"
  | "timeout"
  /** The caller aborted. */
  | "cancelled"
  /** Audio or arguments the API refused (400/413/415), or that we refused before sending. */
  | "badRequest"
  /** 5xx, an unexpected status, or a reply we couldn't read. */
  | "upstream"
  /** The OS credential store failed (locked, unavailable, native module missing). */
  | "keychain";

type ProtocolCode = keyof typeof ERROR_CODES;

const PROTOCOL_CODE: Record<VoiceErrorKind, ProtocolCode> = {
  noKey: "VOICE_KEY_MISSING",
  auth: "UPSTREAM_FAILED",
  rateLimit: "UPSTREAM_FAILED",
  quota: "UPSTREAM_FAILED",
  network: "UPSTREAM_FAILED",
  timeout: "UPSTREAM_FAILED",
  cancelled: "UPSTREAM_FAILED",
  badRequest: "INVALID_PARAMS",
  upstream: "UPSTREAM_FAILED",
  keychain: "INTERNAL",
};

const RETRYABLE: ReadonlySet<VoiceErrorKind> = new Set([
  "rateLimit",
  "network",
  "timeout",
  "upstream",
]);

export class VoiceError extends Error {
  override readonly name = "VoiceError";
  readonly kind: VoiceErrorKind;
  /** HTTP status, when there was one. */
  readonly status: number | undefined;
  /** From `Retry-After`, when the provider sent one. */
  readonly retryAfterMs: number | undefined;
  /** Whether trying the same audio again could succeed. Nothing in this package retries. */
  readonly retryable: boolean;
  /** The protocol error code the engine should answer with (protocol.md §4.2). */
  readonly protocolCode: ProtocolCode;

  constructor(
    kind: VoiceErrorKind,
    message: string,
    extra: { status?: number; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.kind = kind;
    this.status = extra.status;
    this.retryAfterMs = extra.retryAfterMs;
    this.retryable = RETRYABLE.has(kind);
    this.protocolCode = PROTOCOL_CODE[kind];
  }
}

const KEY_LIKE = /\b(sk|rk)-[A-Za-z0-9_*.-]{6,}/g;
const MAX_DETAIL = 200;

/** Remove the key (and anything shaped like one, masked or not) from upstream text. */
export function redact(text: string, key: string | undefined): string {
  let out = key ? text.split(key).join("[redacted]") : text;
  out = out.replace(KEY_LIKE, "[redacted]");
  return out.length > MAX_DETAIL ? `${out.slice(0, MAX_DETAIL)}…` : out;
}

/** Parse `Retry-After` (seconds or an HTTP date). */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

interface UpstreamBody {
  error?: { message?: unknown; code?: unknown; type?: unknown } | string;
  message?: unknown;
}

function detailOf(body: string): { message: string; code: string } {
  try {
    const parsed = JSON.parse(body) as UpstreamBody;
    const err = parsed.error;
    if (typeof err === "string") return { message: err, code: "" };
    const message = typeof err?.message === "string" ? err.message : String(parsed.message ?? "");
    const code =
      typeof err?.code === "string" ? err.code : typeof err?.type === "string" ? err.type : "";
    return { message, code };
  } catch {
    return { message: body, code: "" };
  }
}

/** Map a non-2xx response to a typed error. */
export function errorFromResponse(
  provider: string,
  status: number,
  body: string,
  headers: Headers,
  key: string,
): VoiceError {
  const { message, code } = detailOf(body);
  const detail = redact(message || `HTTP ${status}`, key);
  const label = `${provider} ${status}`;
  if (status === 401 || status === 403) {
    return new VoiceError("auth", `${label}: the API key was rejected (${detail})`, { status });
  }
  if (status === 402 || code === "insufficient_quota") {
    return new VoiceError("quota", `${label}: out of credit or quota (${detail})`, { status });
  }
  if (status === 429) {
    const retryAfterMs = parseRetryAfter(headers.get("retry-after"));
    return new VoiceError("rateLimit", `${label}: rate limited (${detail})`, {
      status,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }
  if (status === 400 || status === 413 || status === 415 || status === 422) {
    return new VoiceError("badRequest", `${label}: request refused (${detail})`, { status });
  }
  return new VoiceError("upstream", `${label}: ${detail}`, { status });
}

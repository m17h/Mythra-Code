// JSON-RPC frames as `codex app-server` speaks them: newline-delimited JSON with no `jsonrpc` field
// (decisions/0001 §2.10). Requests carry `id` + `method`, notifications only `method`, responses
// only `id` with `result` or `error`. Server requests use the same shape as client requests.
import type { RequestId } from "./generated/index.ts";

export type JsonObject = Record<string, unknown>;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type Frame =
  | { kind: "request"; id: RequestId; method: string; params: JsonObject }
  | { kind: "notification"; method: string; params: JsonObject }
  | { kind: "response"; id: RequestId; result?: unknown; error?: RpcError }
  | { kind: "junk"; reason: string };

export function classify(data: unknown): Frame {
  if (typeof data === "string")
    return { kind: "junk", reason: `non-JSON line: ${data.slice(0, 200)}` };
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { kind: "junk", reason: "non-object frame" };
  }
  const f = data as JsonObject;
  const id = f.id;
  const hasId = typeof id === "string" || typeof id === "number";
  const params = isObject(f.params) ? f.params : {};
  if (typeof f.method === "string") {
    return hasId
      ? { kind: "request", id, method: f.method, params }
      : { kind: "notification", method: f.method, params };
  }
  if (hasId && ("result" in f || "error" in f)) {
    const error = isObject(f.error)
      ? {
          code: typeof f.error.code === "number" ? f.error.code : -32000,
          message: typeof f.error.message === "string" ? f.error.message : "error",
          data: f.error.data,
        }
      : undefined;
    return error ? { kind: "response", id, error } : { kind: "response", id, result: f.result };
  }
  return { kind: "junk", reason: `unknown frame: ${JSON.stringify(f).slice(0, 200)}` };
}

export function isObject(v: unknown): v is JsonObject {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/**
 * Reads that are safe to send again on a replacement process. Everything else is a write and is
 * never retried: a write in flight when the process dies is "delivery unknown".
 * quirk: CODEX-001
 */
export const SAFE_READS: ReadonlySet<string> = new Set([
  "account/read",
  "account/rateLimits/read",
  "model/list",
  "thread/list",
  "thread/read",
  "thread/turns/list",
  "thread/search",
  "skills/list",
  "mcpServerStatus/list",
  "gitDiffToRemote",
  "fs/readFile",
  "fs/readDirectory",
  "fuzzyFileSearch",
]);

/**
 * Requests that can spend money; the account is checked before each one.
 * quirk: CODEX-003
 */
export const BILLED: ReadonlySet<string> = new Set([
  "thread/start",
  "thread/resume",
  "thread/fork",
  "turn/start",
  "turn/steer",
  "review/start",
  "thread/compact/start",
]);

/** Methods shared mode must never send: they change the user's own Codex. quirk: CODEX-003, CODEX-005 */
export const SHARED_FORBIDDEN: ReadonlySet<string> = new Set([
  "account/logout",
  "config/value/write",
  "config/value/delete",
  "config/batchWrite",
]);

/**
 * Client-side deadline for a request. `command/exec` replies only when its process exits, and
 * without a network `plugin/installed` takes a minute to say it knows nothing, while a thread waits
 * to start. quirk: CODEX-033, CODEX-072
 */
export function deadlineMs(method: string, params: JsonObject): number | null {
  if (method === "plugin/installed") return 15_000;
  if (method !== "command/exec") return 120_000;
  if (params.disableTimeout === true) return null;
  const t = typeof params.timeoutMs === "number" ? params.timeoutMs : 300_000;
  return t + 30_000;
}

/**
 * Codex never answers a `turn/start` whose text holds a lone surrogate, so the start would hang.
 * Every outgoing string is checked before any I/O. quirk: CODEX-017
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function malformedString(value: unknown): string | null {
  if (typeof value === "string") return LONE_SURROGATE.test(value) ? value.slice(0, 40) : null;
  if (Array.isArray(value)) {
    for (const v of value) {
      const bad = malformedString(v);
      if (bad !== null) return bad;
    }
    return null;
  }
  if (isObject(value)) {
    for (const v of Object.values(value)) {
      const bad = malformedString(v);
      if (bad !== null) return bad;
    }
  }
  return null;
}

/** Truncates by code point, never splitting a surrogate pair. quirk: CODEX-017 */
export function truncateCodePoints(s: string, max: number): string {
  const cps = Array.from(s);
  return cps.length <= max ? s : cps.slice(0, max).join("");
}

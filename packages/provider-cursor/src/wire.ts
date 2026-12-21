// The ACP wire: newline-delimited JSON-RPC 2.0 over the agent's stdio. Frames are classified once
// here; everything else works on the classified shape.

export type JsonObject = Record<string, unknown>;
export type RpcId = number | string;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type Frame =
  | { kind: "request"; id: RpcId; method: string; params: JsonObject }
  | { kind: "notification"; method: string; params: JsonObject }
  | { kind: "response"; id: RpcId; result: unknown; error: RpcError | null }
  | { kind: "junk"; text: string };

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function classify(data: unknown): Frame {
  if (!isObject(data)) {
    return { kind: "junk", text: typeof data === "string" ? data : JSON.stringify(data) };
  }
  const id = typeof data.id === "number" || typeof data.id === "string" ? data.id : undefined;
  const method = str(data.method);
  const params = isObject(data.params) ? data.params : {};
  if (method !== undefined) {
    return id === undefined
      ? { kind: "notification", method, params }
      : { kind: "request", id, method, params };
  }
  if (id !== undefined && ("result" in data || "error" in data)) {
    return { kind: "response", id, result: data.result, error: rpcError(data.error) };
  }
  return { kind: "junk", text: JSON.stringify(data) };
}

function rpcError(v: unknown): RpcError | null {
  if (!isObject(v)) return null;
  return {
    code: typeof v.code === "number" ? v.code : 0,
    message: str(v.message) ?? "unknown error",
    ...(v.data === undefined ? {} : { data: v.data }),
  };
}

/** The text of a JSON-RPC error, with the `data.message` detail ACP's errors carry. */
export function errorText(e: RpcError): string {
  const detail = isObject(e.data) ? str(e.data.message) : undefined;
  return detail && detail !== e.message ? `${e.message}: ${detail}` : e.message;
}

/**
 * Cursor's sign-in gate: `-32000 Authentication required` on every session method and the model
 * catalog. It is decided once when the process starts, from the saved credentials.
 * quirk: CURSOR-003
 */
export function isAuthRequired(e: RpcError): boolean {
  return e.code === -32000 && /authentication required/i.test(errorText(e));
}

/** `session/load` of a session the agent doesn't have (`-32602`, "Session … not found"). */
export function isSessionNotFound(e: RpcError): boolean {
  return /not found/i.test(errorText(e));
}

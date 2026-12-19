// Errors a call can reject with: the engine's RpcError (protocol.md §4.2), or one the client raises
// itself without asking the engine.

/** Codes the client raises locally. They never come over the wire. */
export type ClientErrorCode =
  /** A stream command's connection dropped; it isn't re-sent (it has no receipt). */
  | "DISCONNECTED"
  /** `close()` was called, or the connection ended for good (version mismatch, unauthorized). */
  | "CLIENT_CLOSED"
  /** The caller's `timeoutMs` passed before an answer. A command may still have been applied. */
  | "TIMEOUT"
  /** The registry requires `expectRev` and it was neither given nor in the store. */
  | "EXPECT_REV_UNKNOWN"
  /** `loadOlderItems` on a thread whose topic isn't open. */
  | "NOT_SUBSCRIBED"
  /** The engine's answer wasn't a JSON-RPC response this client understands. */
  | "BAD_RESPONSE";

export class CallError extends Error {
  override readonly name = "CallError";
  /** An `ErrorCode` from the engine (or a newer one this build doesn't know), or a ClientErrorCode. */
  readonly code: string;
  /** The JSON-RPC `code`; undefined for client-raised errors. */
  readonly rpcCode: number | undefined;
  readonly retryable: boolean;
  readonly details: unknown;

  constructor(
    code: string,
    message: string,
    opts: { rpcCode?: number; retryable?: boolean; details?: unknown } = {},
  ) {
    super(message);
    this.code = code;
    this.rpcCode = opts.rpcCode;
    this.retryable = opts.retryable ?? false;
    this.details = opts.details;
  }

  /** Builds a CallError from a wire `error` object, tolerating a malformed one. */
  static fromWire(error: unknown): CallError {
    const e = (error ?? {}) as { code?: unknown; message?: unknown; data?: unknown };
    const data = (e.data ?? {}) as { code?: unknown; retryable?: unknown; details?: unknown };
    return new CallError(
      typeof data.code === "string" ? data.code : "INTERNAL",
      typeof e.message === "string" ? e.message : "engine error",
      {
        ...(typeof e.code === "number" ? { rpcCode: e.code } : {}),
        retryable: data.retryable === true,
        details: data.details,
      },
    );
  }
}

export function clientError(code: ClientErrorCode, message: string): CallError {
  return new CallError(code, message, { retryable: code === "DISCONNECTED" });
}

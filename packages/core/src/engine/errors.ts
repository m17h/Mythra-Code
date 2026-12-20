// Engine errors. Every refusal carries a protocol ErrorCode (protocol.md §4.2). A refusal that is a
// domain decision is stored as a rejected command receipt, so a retry with the same cmd.id gets the
// same answer; failures before a decision store nothing and are safe to retry (§4.1).
import { ERROR_CODES, type ErrorCode, type RpcError, rpcError } from "@mythra/protocol";
import type { Rejection } from "../lifecycle/types.ts";
import { CommandIdReused, StorageUnavailable } from "../store/errors.ts";

/** Codes that never produce a receipt: they say nothing about the domain, or depend on the build. */
const NO_RECEIPT: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "PARSE_ERROR",
  "INVALID_REQUEST",
  "METHOD_NOT_FOUND",
  "INVALID_PARAMS",
  "INTERNAL",
  "HELLO_REQUIRED",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "PROTOCOL_UNSUPPORTED",
  "SUBSCRIPTION_LIMIT",
  "RATE_LIMITED",
  "COMMAND_ID_REUSED",
  "CAPABILITY_UNSUPPORTED",
  "ENGINE_DRAINING",
  "DISK_FULL",
]);

/** What a rejected receipt stores, and what a duplicate of it raises again. */
export interface StoredRefusal {
  code: ErrorCode;
  message: string;
  details?: unknown;
  /** Kept so a duplicate says what the first answer said (an upstream's 503 is retryable). */
  retryable?: boolean;
}

export class EngineError extends Error {
  override readonly name = "EngineError";
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly retryable: boolean | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    opts: { details?: unknown; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.code = code;
    this.details = opts.details;
    this.retryable = opts.retryable;
  }

  /** A domain decision: stored as a rejected receipt. */
  get decision(): boolean {
    return !NO_RECEIPT.has(this.code);
  }

  toRpc(): RpcError {
    const opts = {
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.retryable === undefined ? {} : { retryable: this.retryable }),
    };
    try {
      return rpcError(this.code, this.message, opts);
    } catch {
      // A details shape the spec doesn't allow is an engine bug; never hide the error itself.
      return rpcError(this.code, this.message);
    }
  }

  toStored(): StoredRefusal {
    return {
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.retryable === undefined ? {} : { retryable: this.retryable }),
    };
  }

  static fromStored(s: StoredRefusal): EngineError {
    return new EngineError(s.code, s.message, {
      ...(s.details === undefined ? {} : { details: s.details }),
      ...(s.retryable === undefined ? {} : { retryable: s.retryable }),
    });
  }
}

export function notFound(what: string, id: string): EngineError {
  return new EngineError("NOT_FOUND", `${what} ${id} is not known on this host`);
}

export function invalidState(state: string, message: string): EngineError {
  return new EngineError("INVALID_STATE", message, { details: { state } });
}

export function unsupported(feature: string): EngineError {
  return new EngineError(
    "CAPABILITY_UNSUPPORTED",
    `${feature} is not available in this engine build yet`,
  );
}

/** `expectRev` against an aggregate's current revision. */
export function checkRev(current: number, expectRev: number | undefined): void {
  if (expectRev !== undefined && expectRev !== current) {
    throw new EngineError("REVISION_CONFLICT", `expected revision ${expectRev}, it is ${current}`, {
      details: { current },
    });
  }
}

/** Maps a lifecycle reducer's rejection to a protocol error. */
export function fromRejection(r: Rejection, current?: { rev?: number }): EngineError {
  const msg = `${r.machine}: ${r.event} is not allowed in ${r.from}${r.detail ? ` (${r.detail})` : ""}`;
  if (r.code === "REVISION_CONFLICT") {
    return new EngineError("REVISION_CONFLICT", msg, { details: { current: current?.rev ?? 0 } });
  }
  if (r.code in ERROR_CODES && !STATE_DETAIL_CODES.has(r.code as ErrorCode)) {
    return new EngineError(r.code as ErrorCode, msg);
  }
  return invalidState(r.from, msg);
}

const STATE_DETAIL_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "INVALID_STATE",
  "REQUEST_ALREADY_CLAIMED",
  "LEASE_BUSY",
]);

/** Anything thrown while handling a call, as an EngineError. */
export function toEngineError(err: unknown): EngineError {
  if (err instanceof EngineError) return err;
  // A ZodError from the registry's schemas (core doesn't depend on zod directly).
  if (err instanceof Error && err.name === "ZodError" && "issues" in err) {
    return new EngineError("INVALID_PARAMS", "params failed validation", {
      details: (err as { issues: unknown[] }).issues,
    });
  }
  if (err instanceof CommandIdReused) return new EngineError("COMMAND_ID_REUSED", err.message);
  if (err instanceof StorageUnavailable) {
    return err.reason === "full"
      ? new EngineError("DISK_FULL", err.message)
      : new EngineError("INTERNAL", err.message, { retryable: true });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new EngineError("INTERNAL", message, { retryable: true, cause: err });
}

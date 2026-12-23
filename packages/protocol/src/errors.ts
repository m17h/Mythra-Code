// Error codes and the JSON-RPC error object (protocol.md §4.2), plus WebSocket close codes (§1.2).
import { z } from "zod";
import { ThreadId } from "./ids.ts";
import { Iso, ProviderId } from "./primitives.ts";

/**
 * `rpc` is the JSON-RPC `code`; `retryable` is the default for `data.retryable`. The engine may override
 * it per instance where the spec says so (INTERNAL is retryable only without a receipt; UPSTREAM_FAILED
 * follows the HTTP status).
 */
export const ERROR_CODES = {
  PARSE_ERROR: { rpc: -32700, retryable: false },
  INVALID_REQUEST: { rpc: -32600, retryable: false },
  METHOD_NOT_FOUND: { rpc: -32601, retryable: false },
  INVALID_PARAMS: { rpc: -32602, retryable: false },
  INTERNAL: { rpc: -32603, retryable: true },
  HELLO_REQUIRED: { rpc: 1001, retryable: false },
  UNAUTHENTICATED: { rpc: 1002, retryable: false },
  FORBIDDEN: { rpc: 1003, retryable: false },
  PROTOCOL_UNSUPPORTED: { rpc: 1004, retryable: false },
  SUBSCRIPTION_LIMIT: { rpc: 1005, retryable: false },
  RATE_LIMITED: { rpc: 1006, retryable: true },
  NOT_FOUND: { rpc: 2001, retryable: false },
  REVISION_CONFLICT: { rpc: 2002, retryable: false },
  COMMAND_ID_REUSED: { rpc: 2003, retryable: false },
  INVALID_STATE: { rpc: 2004, retryable: false },
  CAPABILITY_UNSUPPORTED: { rpc: 2005, retryable: false },
  TOO_LARGE: { rpc: 2006, retryable: false },
  REQUEST_ALREADY_CLAIMED: { rpc: 3001, retryable: false },
  REQUEST_EXPIRED: { rpc: 3002, retryable: false },
  THREAD_BUSY: { rpc: 3003, retryable: false },
  LEASE_BUSY: { rpc: 3004, retryable: false },
  CHECKOUT_QUARANTINED: { rpc: 3005, retryable: false },
  STALE_EVIDENCE: { rpc: 3006, retryable: false },
  STALE_SOURCE: { rpc: 3007, retryable: false },
  PROJECT_UNTRUSTED: { rpc: 3008, retryable: false },
  NOT_GIT: { rpc: 3009, retryable: false },
  GIT_FAILED: { rpc: 3010, retryable: false },
  PROVIDER_UNAVAILABLE: { rpc: 4001, retryable: false },
  PROVIDER_AUTH: { rpc: 4002, retryable: false },
  BILLING_AMBIGUOUS: { rpc: 4003, retryable: false },
  SPENDING_LIMIT_REACHED: { rpc: 4004, retryable: false },
  VOICE_KEY_MISSING: { rpc: 4005, retryable: false },
  UPSTREAM_FAILED: { rpc: 4006, retryable: false },
  ENGINE_DRAINING: { rpc: 5001, retryable: true },
  DISK_FULL: { rpc: 5002, retryable: true },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
export const ErrorCode = z.enum(Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]]);

export const RpcError = z.object({
  code: z.int(),
  message: z.string(),
  data: z.object({ code: ErrorCode, retryable: z.boolean(), details: z.unknown().optional() }),
});
export type RpcError = z.infer<typeof RpcError>;

/** `details` shapes the spec fixes. Codes not listed carry no details or free-form ones. */
export const ERROR_DETAILS = {
  /** The Zod issues. */
  INVALID_PARAMS: z.array(z.unknown()),
  PROTOCOL_UNSUPPORTED: z.object({ supported: z.array(z.int()) }),
  REVISION_CONFLICT: z.object({ current: z.int().min(0) }),
  INVALID_STATE: z.object({ state: z.string() }),
  REQUEST_ALREADY_CLAIMED: z.object({ claimedBy: z.string(), at: Iso, answerSummary: z.string() }),
  LEASE_BUSY: z.object({ holder: z.unknown() }),
  /** `ran`: a run ended or started, or the queue changed; `files`: the checkout's tree changed. */
  STALE_SOURCE: z.object({ reason: z.enum(["ran", "files"]) }),
  /** `lock`: the Git lock file in the way; with `threadId`, `git.removeLock` takes both. */
  GIT_FAILED: z.object({
    command: z.string(),
    stderrTail: z.string(),
    lock: z.string().optional(),
    threadId: ThreadId.optional(),
  }),
  SPENDING_LIMIT_REACHED: z.object({ budgetId: z.string() }).partial(),
  PROVIDER_UNAVAILABLE: z.object({ provider: ProviderId }).partial(),
} as const satisfies Partial<Record<ErrorCode, z.ZodType>>;

/** Builds a spec-conformant error object; `details` is checked against ERROR_DETAILS when listed. */
export function rpcError(
  code: ErrorCode,
  message: string,
  opts: { details?: unknown; retryable?: boolean } = {},
): RpcError {
  const shape = (ERROR_DETAILS as Partial<Record<ErrorCode, z.ZodType>>)[code];
  const details = shape && opts.details !== undefined ? shape.parse(opts.details) : opts.details;
  const def = ERROR_CODES[code];
  return {
    code: def.rpc,
    message,
    data: {
      code,
      retryable: opts.retryable ?? def.retryable,
      ...(details === undefined ? {} : { details }),
    },
  };
}

export const WS_CLOSE_CODES = {
  authFailed: 4001,
  helloRequired: 4002,
  noCommonProtocol: 4003,
  slowConsumer: 4008,
  engineDraining: 4009,
  deviceRevoked: 4010,
} as const;

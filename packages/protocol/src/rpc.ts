// JSON-RPC 2.0 framing (protocol.md §1.2), `hello` (§2) and the command envelope (§4.1).
import { z } from "zod";
import { RpcError } from "./errors.ts";
import { HostId, ThreadId, TurnId } from "./ids.ts";
import { EngineCapability, Iso, Scope, Uuid, Watermark } from "./primitives.ts";

export const JsonRpcId = z.union([z.string().min(1), z.int()]);
export type JsonRpcId = z.infer<typeof JsonRpcId>;

/** Client → engine. `id` is required: the protocol has no client notifications and no batches. */
export const JsonRpcRequest = z.object({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcId,
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type JsonRpcRequest = z.infer<typeof JsonRpcRequest>;

export const JsonRpcSuccess = z.object({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcId,
  result: z.unknown(),
});

/** `id` is null only when the request could not be parsed far enough to read it. */
export const JsonRpcFailure = z.object({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcId.nullable(),
  error: RpcError,
});

export const JsonRpcResponse = z.union([JsonRpcSuccess, JsonRpcFailure]);
export type JsonRpcResponse = z.infer<typeof JsonRpcResponse>;

/** Engine → client. */
export const JsonRpcNotification = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.unknown(),
});
export type JsonRpcNotification = z.infer<typeof JsonRpcNotification>;

/** Any frame the engine sends. */
export const EngineFrame = z.union([JsonRpcSuccess, JsonRpcFailure, JsonRpcNotification]);

// ── hello ────────────────────────────────────────────────────────────────────

export const ClientKind = z.enum(["desktop", "web", "phone", "test"]);

export const HelloParams = z.object({
  /** Versions the client can speak, e.g. [3, 2]. */
  protocols: z.array(z.int().positive()).min(1),
  client: z.object({
    kind: ClientKind,
    version: z.string(),
    /** UUID per tab or window. */
    instanceId: z.string().min(1),
  }),
  auth: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ticket"), ticket: z.string().min(1) }),
    /** [M6] */
    z.object({ kind: z.literal("device"), token: z.string().min(1) }),
  ]),
});
export type HelloParams = z.infer<typeof HelloParams>;

export const Principal = z.object({
  /** "local:<hostId>" | "device:<deviceId>" | "agent:<threadId>". */
  id: z.string().regex(/^(?:local|device|agent):.+$/),
  /**
   * `agent` is never a connection's principal: it's the engine calling its own command bus for an
   * agent's `/mcp` tool call, so features can tell an agent from Morgan (protocol.md §5.8).
   */
  kind: z.enum(["local", "device", "agent"]),
  scopes: z.array(Scope),
  /** Set for `agent`: the thread and the run whose tool call this is. */
  agent: z.object({ threadId: ThreadId, turnId: TurnId }).optional(),
});
export type Principal = z.infer<typeof Principal>;

export const HelloResult = z.object({
  protocol: z.int().positive(),
  engine: z.object({
    version: z.string(),
    instanceId: z.string(),
    hostId: HostId,
    hostName: z.string(),
    platform: z.enum(["win32", "darwin"]),
  }),
  principal: Principal,
  capabilities: z.array(EngineCapability),
  limits: z.object({
    maxInboundFrame: z.int().positive(),
    maxSubscriptions: z.int().positive(),
    maxOutboundBuffer: z.int().positive(),
  }),
  serverTime: Iso,
});
export type HelloResult = z.infer<typeof HelloResult>;

/** Limits from §1.2 and §3.3, as the engine reports them in `hello`. */
export const WIRE_LIMITS = {
  // 6 MiB of image or audio is exactly 8 MiB of base64; the 64 KiB covers the JSON-RPC envelope.
  maxInboundFrame: 8 * 1024 * 1024 + 64 * 1024,
  maxOutboundFrame: 4 * 1024 * 1024,
  maxOutboundBuffer: 16 * 1024 * 1024,
  maxSubscriptionPending: 2 * 1024 * 1024,
  maxSubscriptions: 64,
  helloTimeoutMs: 5_000,
  maxRequestsPerSecond: 200,
} as const;

// ── command envelope ─────────────────────────────────────────────────────────

export const CommandMeta = z.object({
  /** Client-generated, v4 or v7. Reused only to re-send the same intent after a lost response. */
  id: Uuid,
  /** Revision of the command's target aggregate. */
  expectRev: z.int().min(0).optional(),
});
export type CommandMeta = z.infer<typeof CommandMeta>;

export function commandParams<A extends z.ZodType>(args: A) {
  return z.object({ cmd: CommandMeta, args });
}

export function commandResult<R extends z.ZodType>(result: R) {
  return z.object({
    commandId: Uuid,
    /** True = the stored receipt of an earlier identical command; nothing ran again. */
    duplicate: z.boolean(),
    appliedAt: Iso,
    /** Changes from this command are visible at or after this watermark. */
    watermark: Watermark,
    /** New revisions of the aggregates it changed, keyed "type:id". */
    revs: z.record(z.string().regex(/^[A-Za-z]+:.+$/), z.int().min(0)),
    result,
  });
}

export interface CommandParams<A> {
  cmd: CommandMeta;
  args: A;
}
export interface CommandResult<R> {
  commandId: Uuid;
  duplicate: boolean;
  appliedAt: Iso;
  watermark: Watermark;
  revs: Record<string, number>;
  result: R;
}

/** The key used in `CommandResult.revs`. */
export function revKey(type: string, id: string): string {
  return `${type}:${id}`;
}

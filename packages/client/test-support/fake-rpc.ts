// Small pieces of the fake engine's wire behaviour: handler errors, the hello result, and the
// canonical JSON its receipts hash.
import {
  type EngineCapability,
  type ErrorCode,
  type HelloResult,
  WIRE_LIMITS,
} from "@mythra/protocol";
import { TEST_TIME } from "./builders.ts";

/** Throw from a handler to answer with an engine error (stored in the receipt like a real one). */
export class FakeRpcError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  constructor(code: ErrorCode, message: string = code, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** What the fake engine says it can do, unless a test passes its own. */
export const FAKE_CAPABILITIES: readonly EngineCapability[] = [
  "subagents",
  "runSessions",
  "usage",
  "relay",
  "voice",
];

export function helloResult(
  protocol: number,
  instanceId: string,
  hostId: string,
  capabilities: readonly EngineCapability[] = FAKE_CAPABILITIES,
) {
  return {
    protocol,
    engine: { version: "2.0.0-test", instanceId, hostId, hostName: "TEST-PC", platform: "win32" },
    principal: {
      id: `local:${hostId}`,
      kind: "local",
      scopes: ["view", "answer", "stop", "send", "host"],
    },
    capabilities: [...capabilities],
    limits: {
      maxInboundFrame: WIRE_LIMITS.maxInboundFrame,
      maxSubscriptions: WIRE_LIMITS.maxSubscriptions,
      maxOutboundBuffer: WIRE_LIMITS.maxOutboundBuffer,
    },
    serverTime: TEST_TIME,
  } satisfies Record<keyof HelloResult, unknown>;
}

/** JSON with sorted keys: the fake's `canonicalJson` for receipt payload hashes. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

// How the `/mcp` tools reach the engine: its agent API, and the command bus the UI uses, as the
// agent principal. A write is sent once and never replayed (PLAN §2).
import { randomUUID } from "node:crypto";
import type { engine } from "@mythra/core";
import type { Principal, RpcError, Scope, TopicName } from "@mythra/protocol";
import type { McpErrorCode, McpToolError } from "@mythra/protocol/mcp";

/** What the endpoint needs from the engine; `core.Engine` satisfies it. */
export interface McpEngine {
  readonly agent: engine.AgentApi;
  readonly store: engine.Engine["store"];
  dispatch(p: Principal, e: engine.Envelope): Promise<engine.DispatchReply>;
  snapshot(topic: TopicName, params?: Record<string, string>): Promise<{ snapshot: unknown }>;
}

export class ToolFailure extends Error {
  readonly body: McpToolError;
  constructor(body: McpToolError) {
    super(body.message);
    this.body = body;
  }
}

export const fail = (code: McpErrorCode, message: string, next?: string) =>
  new ToolFailure({ code, message, ...(next ? { next } : {}) });

const AGENT_SCOPES: Scope[] = ["view", "host", "stop"];

export async function principalFor(e: McpEngine, c: engine.AgentCaller): Promise<Principal> {
  const { turnId } = await e.agent.activeRun(c);
  return {
    id: `agent:${c.threadId}`,
    kind: "agent",
    scopes: AGENT_SCOPES,
    agent: { threadId: c.threadId, turnId },
  };
}

export async function command<T>(
  e: McpEngine,
  p: Principal,
  method: string,
  args: object,
  expectRev?: number,
): Promise<T> {
  // A fresh command id per tool call.
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  const r = await e.dispatch(p, { method, params: { cmd, args } });
  if (!r.ok) throw fromRpc(r.error);
  return (r.result as { result: T }).result;
}

export async function query<T>(
  e: McpEngine,
  p: Principal,
  method: string,
  params: object,
): Promise<T> {
  const r = await e.dispatch(p, { method, params });
  if (!r.ok) throw fromRpc(r.error);
  return r.result as T;
}

function fromRpc(err: RpcError): ToolFailure {
  const map: Record<string, McpErrorCode> = {
    NOT_FOUND: "not_found",
    INVALID_STATE: "invalid_state",
    CAPABILITY_UNSUPPORTED: "unsupported",
    METHOD_NOT_FOUND: "unsupported",
    FORBIDDEN: "refused",
    ENGINE_DRAINING: "refused",
    REQUEST_ALREADY_CLAIMED: "invalid_state",
    REQUEST_EXPIRED: "invalid_state",
    REVISION_CONFLICT: "invalid_state",
  };
  return fail(map[err.data.code] ?? "refused", err.message);
}

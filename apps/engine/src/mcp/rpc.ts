// The MCP methods the `/mcp` server answers (Streamable HTTP, stateless): initialize, ping,
// tools/list and tools/call. Notifications get no reply. Tool names are unique and prefixed, and
// the server is named `mythra` (quirk: CODEX-007).
import { engine as core } from "@mythra/core";
import { AGENT_TOOL_NAMES, type AgentToolName, agentToolJsonSchema } from "@mythra/protocol/mcp";
import { ALWAYS_LOAD, instructionBlocks, offeredTools, TOOL_DESCRIPTIONS } from "./descriptions.ts";
import type { McpEngine } from "./engine-calls.ts";
import type { Credential } from "./registry.ts";
import { type CallContext, callTool, isToolName } from "./tools.ts";

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST = SUPPORTED_VERSIONS[0] as string;
export const SERVER_NAME = "mythra";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export type JsonRpcReply =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const error = (id: JsonRpcRequest["id"], code: number, message: string): JsonRpcReply => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const toolDefinitions = new Map<AgentToolName, object>();

/** The advertised definition; JSON Schema generated from the Zod input, so the two can't drift. */
function toolDefinition(name: AgentToolName): object {
  let def = toolDefinitions.get(name);
  if (!def) {
    const { $schema: _s, ...inputSchema } = agentToolJsonSchema(name) as Record<string, unknown>;
    def = {
      name,
      description: TOOL_DESCRIPTIONS[name],
      inputSchema,
      ...(ALWAYS_LOAD.includes(name) ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
    };
    toolDefinitions.set(name, def);
  }
  return def;
}

function toolsFor(cred: Credential): AgentToolName[] {
  return offeredTools(AGENT_TOOL_NAMES, cred);
}

/**
 * What a session's agent is told about the tools, for a provider that takes no instructions but
 * passes on its MCP servers' (quirk: CURSOR-018): the same blocks the others get in the prompt.
 */
async function serverInstructions(engine: McpEngine, cred: Credential): Promise<string> {
  const guidance = core.guidanceBlock(await core.readGuidance(engine.store), cred);
  return [...instructionBlocks(cred), ...(guidance ? [guidance] : [])].join("\n\n");
}

/** One JSON-RPC message; null for notifications and responses (nothing to send back). */
export async function handleMessage(
  msg: unknown,
  engine: McpEngine,
  ctx: CallContext & { version: string; instruct: boolean },
): Promise<JsonRpcReply | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg))
    return error(null, -32600, "Invalid Request");
  const m = msg as JsonRpcRequest;
  const isRequest = m.id !== undefined && m.id !== null;
  if (typeof m.method !== "string")
    return isRequest ? error(m.id, -32600, "Invalid Request") : null;
  if (!isRequest) return null; // notifications/initialized, cancelled, ...
  const params = m.params ?? {};
  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST;
      return reply(m.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: ctx.version },
        ...(ctx.instruct ? { instructions: await serverInstructions(engine, ctx.cred) } : {}),
      });
    }
    case "ping":
      return reply(m.id, {});
    case "tools/list":
      return reply(m.id, { tools: toolsFor(ctx.cred).map(toolDefinition) });
    case "tools/call": {
      const name = params.name;
      if (!isToolName(name)) return error(m.id, -32602, `Unknown tool: ${String(name)}`);
      // A hidden tool still answers: `depth_limit` at maximum depth (§6), `refused` in a chat.
      return reply(m.id, await callTool(engine, name, params.arguments, ctx));
    }
    default:
      return error(m.id, -32601, `Method not found: ${m.method}`);
  }
}

const reply = (id: JsonRpcRequest["id"], result: unknown): JsonRpcReply => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result,
});

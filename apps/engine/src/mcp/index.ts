// The engine's `/mcp` server: managed sub-agents and the other agent tools (PLAN M3.5, M3.11).
export { projectAgentConfig } from "./agent-config.ts";
export { agentInstructions, TOOL_DESCRIPTIONS } from "./descriptions.ts";
export {
  createMcpEndpoint,
  type McpEndpoint,
  type McpEndpointOptions,
  type McpHandler,
} from "./endpoint.ts";
export type { Credential, TokenRegistry } from "./registry.ts";
export type { McpEngine } from "./tools.ts";

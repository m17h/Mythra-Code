// Mythra's `/mcp` tools as an in-process SDK MCP server: the tools run in the engine and never leave
// it, so there's no URL or token to protect. The HTTP form (url plus bearer token) goes through
// `OpenOptions.mcpServers` instead (see options.ts).
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  type SdkMcpToolDefinition,
} from "@anthropic-ai/claude-agent-sdk";

/** Claude Code truncates tool descriptions at 4,096 UTF-16 units; keep a margin.
 * quirk: CLAUDE-065 */
export const TOOL_DESCRIPTION_BUDGET = 3_800;

/** Throws when a description would be truncated; JS string length counts UTF-16 units. */
export function checkToolDescription(name: string, description: string): void {
  if (description.length > TOOL_DESCRIPTION_BUDGET) {
    throw new Error(
      `tool ${name}: description is ${description.length} UTF-16 units, over ${TOOL_DESCRIPTION_BUDGET}`,
    );
  }
}

// biome-ignore lint/suspicious/noExplicitAny: the SDK's tool type is generic over each schema.
type AnyTool = SdkMcpToolDefinition<any>;

export function mythraMcpServer(
  name: string,
  tools: readonly AnyTool[],
  version = "1.0.0",
): Record<string, McpSdkServerConfigWithInstance> {
  for (const t of tools) checkToolDescription(t.name, t.description);
  return { [name]: createSdkMcpServer({ name, version, tools: [...tools] }) };
}

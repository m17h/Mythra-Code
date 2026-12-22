// What an adapter can do, for one model and one account. The UI reads these, never provider names
// (AGENTS.md). `toProtocolCapabilities` projects them onto the wire shape of protocol.md §5.2.
import { type Capabilities, PermissionMode } from "@mythra/protocol";
import { z } from "zod";

export const AdapterCapabilities = z.object({
  steer: z.object({
    supported: z.boolean(),
    /**
     * The steer reaches the model inside the running turn, not after it. Results from managed
     * sub-agents are steered only when this is true (subagents.md §4.3); otherwise they queue.
     */
    midTurnSafe: z.boolean(),
  }),
  interrupt: z.boolean(),
  resume: z.boolean(),
  approvals: z.boolean(),
  questions: z.boolean(),
  /** Agents get `mythra_ask`: the provider's own question tool is missing or takes only choices. */
  mythraAsk: z.boolean().optional(),
  images: z.boolean(),
  permissionModes: z.array(PermissionMode),
  efforts: z.array(z.string()).nullable(),
  /** Native sub-agents run inside the provider and show as `subagent` tool items. */
  nativeSubagents: z.boolean(),
  mcp: z.object({
    supported: z.boolean(),
    /**
     * How the engine's `/mcp` server reaches the provider: an SDK option per session (Claude's
     * `mcpServers`) or a per-thread config override (Codex's `mcp_servers`).
     */
    injection: z.enum(["sessionOption", "threadConfig", "none"]),
  }),
  skills: z.enum(["native", "injected", "none"]),
  instructions: z.object({
    /**
     * Where appended instructions go: a system-prompt append, developer instructions, or, for a
     * provider with neither, Mythra's own (its tools, sub-agent guidance) through its MCP server.
     */
    injection: z.enum(["systemPromptAppend", "developerInstructions", "mcpServer", "none"]),
    /** Largest single block the provider accepts, if it has a limit. */
    maxBlockBytes: z.int().positive().optional(),
  }),
});
export type AdapterCapabilities = z.infer<typeof AdapterCapabilities>;

/**
 * An `mcpServer` adapter puts this on Mythra's MCP server, so that `initialize` answers with the
 * instructions. The others get them in the prompt, and would have them twice.
 */
export const MCP_INSTRUCTIONS_HEADER = "x-mythra-instructions";

export function toProtocolCapabilities(c: AdapterCapabilities): Capabilities {
  return {
    steer: c.steer.supported,
    interrupt: c.interrupt,
    resume: c.resume,
    approvals: c.approvals,
    questions: c.questions,
    images: c.images,
    permissionModes: c.permissionModes,
    efforts: c.efforts,
    mythraTools: c.mcp.supported,
    ...(c.mythraAsk ? { mythraAsk: true } : {}),
    nativeSubagents: c.nativeSubagents,
    skills: c.skills,
  };
}

/** The narrowest set: what an adapter that knows nothing yet may claim. */
export const NO_CAPABILITIES: AdapterCapabilities = {
  steer: { supported: false, midTurnSafe: false },
  interrupt: false,
  resume: false,
  approvals: false,
  questions: false,
  images: false,
  permissionModes: [],
  efforts: null,
  nativeSubagents: false,
  mcp: { supported: false, injection: "none" },
  skills: "none",
  instructions: { injection: "none" },
};

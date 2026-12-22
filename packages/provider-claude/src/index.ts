// @mythra/provider-claude: the Claude adapter over the official Agent SDK (M3.1–M3.4).
export { accountEmail, claudeAccounts } from "./accounts.ts";
export { type ClaudeAdapterOptions, claudeCapabilities, createClaudeAdapter } from "./adapter.ts";
export { type BillingCheck, type ClaudeBilling, checkBilling } from "./billing.ts";
export { type ResolvedBinary, resolveClaudeBinary } from "./binary.ts";
export { buildClaudeEnv, withClaudeEnv } from "./env.ts";
export { checkToolDescription, mythraMcpServer, TOOL_DESCRIPTION_BUDGET } from "./mcp.ts";
export { CLAUDE_PERMISSION_MODES } from "./permissions.ts";
export { MIN_CLAUDE_VERSION, newerModels } from "./version.ts";

export const packageName = "@mythra/provider-claude";

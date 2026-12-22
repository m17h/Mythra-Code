// The SDK options for one Claude session, built from Mythra's OpenOptions and the user's Claude
// settings. Every choice that differs from the SDK default is deliberate and cited.
import { existsSync } from "node:fs";
import type {
  CanUseTool,
  EffortLevel,
  McpSdkServerConfigWithInstance,
  McpServerConfig,
  OnElicitation,
  OnUserDialog,
  Options,
  SettingSource,
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { OpenOptions } from "@mythra/provider-kit";
import { ProviderError } from "@mythra/provider-kit";
import { sdkPermissionMode } from "./permissions.ts";

export interface SessionOptionsInput {
  open: OpenOptions;
  executablePath: string;
  /** D1: the user's own settings, unless the Isolated switch is on. */
  isolated: boolean;
  /** Fresh session id (a UUID we allocate) or the id to resume. */
  sessionId: string;
  resume: boolean;
  inProcessMcp?: Record<string, McpSdkServerConfigWithInstance>;
  canUseTool: CanUseTool;
  onElicitation: OnElicitation;
  onUserDialog: OnUserDialog;
  spawn: (o: SpawnOptions) => SpawnedProcess;
  stderr: (text: string) => void;
  platform: NodeJS.Platform;
}

/**
 * A value Mythra puts on the CLI's command line must not look like a flag (the SDK still builds
 * argv for model, session id and resume).
 * quirk: CLAUDE-060
 */
export function argvValue(name: string, value: string): string {
  if (value.trim() === "" || value.trimStart().startsWith("-")) {
    throw new ProviderError("protocol", `refusing ${name} "${value}": empty or flag-like`);
  }
  return value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sessionIdValue(id: string): string {
  if (!UUID.test(id)) throw new ProviderError("resumeFailed", `"${id}" is not a Claude session id`);
  return id;
}

/** UI effort names to Claude's; unknown values get `medium`.
 * quirk: CLAUDE-051 */
export function claudeEffort(effort: string | null | undefined): EffortLevel | undefined {
  if (!effort) return undefined;
  const map: Record<string, EffortLevel> = {
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    extra: "xhigh",
    max: "max",
    ultra: "max",
  };
  return map[effort.toLowerCase()] ?? "medium";
}

/**
 * `managed-mcp.json` excludes other MCP config and forbids `--strict-mcp-config`, so the flag
 * would break startup there.
 * quirk: CLAUDE-049
 */
export function managedMcpPresent(platform: NodeJS.Platform): boolean {
  const path =
    platform === "win32"
      ? "C:\\Program Files\\ClaudeCode\\managed-mcp.json"
      : platform === "darwin"
        ? "/Library/Application Support/ClaudeCode/managed-mcp.json"
        : "/etc/claude-code/managed-mcp.json";
  return existsSync(path);
}

/**
 * Mythra's `/mcp` servers. HTTP servers carry the per-session bearer token in headers, which the
 * SDK sends in the initialize request over stdin, never on argv (`mcpServersDelivery`). In-process
 * SDK servers never leave the engine.
 * quirk: CLAUDE-049
 */
export function mcpServers(input: SessionOptionsInput): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  for (const s of input.open.mcpServers ?? []) {
    out[s.name] = {
      type: "http",
      url: s.url,
      headers: s.headers,
      ...(s.toolTimeoutSec ? { timeout: s.toolTimeoutSec * 1000 } : {}),
      ...(s.alwaysLoad?.length ? { alwaysLoad: true } : {}),
    };
  }
  for (const [name, server] of Object.entries(input.inProcessMcp ?? {})) out[name] = server;
  return out;
}

/** What a session that may only read files gets of Claude Code's own tools. quirk: CLAUDE-035 */
const READING_TOOLS = ["Read", "Glob", "Grep"];

/**
 * Claude Code's own ways to start or steer a sub-agent. Every sub-agent goes through Mythra
 * (`mythra_delegate`), so each has a thread, a place in the Agents panel and a Stop. `Task` is
 * `Agent`'s older name; `SendMessage` can wake an agent of a session started before this list.
 * quirk: CLAUDE-081
 */
export const OWN_AGENT_TOOLS = ["Agent", "Task", "Workflow", "SendMessage", "ListAgents"];

export function buildSessionOptions(input: SessionOptionsInput): Options {
  const o = input.open;
  const modeId = o.permissionMode;
  const mode = sdkPermissionMode(modeId);
  const servers = mcpServers(input);
  const effort = claudeEffort(o.effort);
  const append = (o.instructions ?? []).filter((s) => s.trim() !== "").join("\n\n");
  // D1 keeps the user's own Claude setup; the Isolated switch drops every settings file. Either way
  // the list is explicit, and billing is re-checked from the running process.
  // quirk: CLAUDE-003
  // A session that may only read leaves the folder's own settings out: a hook there runs its command,
  // whatever tools the session has. quirk: CLAUDE-035
  const own: SettingSource[] = o.readsOnly ? ["user"] : ["user", "project", "local"];
  const settingSources: SettingSource[] = input.isolated ? [] : own;
  const onlyMythraMcp = input.isolated || o.readsOnly;
  return {
    pathToClaudeCodeExecutable: input.executablePath,
    spawnClaudeCodeProcess: input.spawn,
    stderr: input.stderr,
    cwd: o.cwd,
    env: o.env,
    model: argvValue("model", o.model),
    ...(effort ? { effort } : {}),
    ...(input.resume
      ? { resume: sessionIdValue(input.sessionId) }
      : { sessionId: sessionIdValue(input.sessionId) }),
    // A one-off session leaves no transcript and no project folder in the user's Claude Code
    // history. A thread's session keeps the default: resume reads its transcript.
    // quirk: CLAUDE-074
    ...(o.ephemeral ? { persistSession: false } : {}),
    settingSources,
    // Without a preset the SDK sends an empty system prompt. `snapshot: false` makes a resumed
    // session use the current append instead of the one recorded at its start.
    // quirk: CLAUDE-040
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      ...(append ? { append } : {}),
      snapshot: false,
    },
    permissionMode: mode,
    // Full access needs both the mode and the explicit opt-in.
    // quirk: CLAUDE-033
    ...(mode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    canUseTool: input.canUseTool,
    // Every callback the SDK offers is supplied, so no request waits on an answer.
    // quirk: CLAUDE-031
    onElicitation: input.onElicitation,
    onUserDialog: input.onUserDialog,
    // Summaries instead of empty thinking blocks in print mode.
    // quirk: CLAUDE-026
    thinking: { type: "adaptive", display: "summarized" },
    includePartialMessages: true,
    // Child text arrives tagged with its parent tool, so it never lands in the root answer.
    // quirk: CLAUDE-036
    forwardSubagentText: true,
    mcpServers: servers,
    mcpServersDelivery: "initialize",
    ...(onlyMythraMcp && !managedMcpPresent(input.platform) ? { strictMcpConfig: true } : {}),
    // An allowlist: a deny list misses every tool Claude Code adds or renames.
    // quirk: CLAUDE-035
    ...(o.readsOnly ? { tools: READING_TOOLS } : {}),
    disallowedTools: OWN_AGENT_TOOLS,
    // No `allowedTools`: Mythra's own tools are allowed by the permission callback (autoDecision),
    // which an allow-list entry would make the SDK skip.
  };
}

/**
 * A slash command is held for its own turn even at `next` priority, so it can't be a steer; a
 * path such as `/src/foo` is just text and is sent verbatim.
 * quirk: CLAUDE-013
 */
export function classifySlash(text: string): "command" | "path" | "text" {
  const t = text.trimStart();
  if (!t.startsWith("/")) return "text";
  return /^\/[^\s/]*\//.test(t) ? "path" : "command";
}

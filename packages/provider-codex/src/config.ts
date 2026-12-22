// Building `thread/start|resume` and `turn/start` params. Mythra's settings travel only in each
// thread's own params and `config` object: shared mode never writes the user's config.toml.
// quirk: CODEX-005
import type { PermissionMode } from "@mythra/protocol";
import {
  type McpServerConfig,
  messageText,
  type OpenOptions,
  ProviderError,
  type TurnSend,
} from "@mythra/provider-kit";
import type { AskForApproval, SandboxMode, SandboxPolicy } from "./generated/index.ts";
import { writableRoots } from "./sandbox.ts";
import { isObject, type JsonObject } from "./wire.ts";

/**
 * Read only and Auto run every command in Codex's OS sandbox, which reads most of the disk. Read
 * only writes nowhere; Auto writes only in the guarded roots (the checkout and its Git data) and
 * the temp folder. Ask has no sandbox, like Claude Code's: Codex asks before each edit and each
 * command its rules don't allow, and what the user allows can act anywhere their account can
 * (decisions/0009). Full access has no sandbox and never asks.
 */
export const PERMISSION_MODES: PermissionMode[] = [
  { id: "read-only", label: "Read only", level: "readOnly", enforcement: "osSandbox" },
  { id: "ask", label: "Ask before changes", level: "ask", enforcement: "approvalOnly" },
  { id: "auto", label: "Auto in this checkout", level: "autoEdit", enforcement: "osSandbox" },
  { id: "full", label: "Full access", level: "full", enforcement: "none" },
];

interface ModeSettings {
  approvalPolicy: AskForApproval;
  sandbox: SandboxMode;
}

const MODES: Record<string, ModeSettings> = {
  // subagents.md §5: read-only is `sandbox: read-only`, `approval_policy: never`.
  "read-only": { approvalPolicy: "never", sandbox: "read-only" },
  // `untrusted` asks before every edit and every command Codex's rules don't allow, whatever the
  // sandbox. With a sandbox, an approved command still ran in it and failed outside the checkout,
  // so Ask has none (decisions/0009).
  // quirk: CODEX-060
  ask: { approvalPolicy: "untrusted", sandbox: "danger-full-access" },
  auto: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  full: { approvalPolicy: "never", sandbox: "danger-full-access" },
};

export function modeSettings(id: string): ModeSettings {
  const m = MODES[id];
  if (!m) throw new ProviderError("unsupported", `unknown Codex permission mode "${id}"`);
  return m;
}

/**
 * Efforts Mythra offers. `ultra` turns on Codex's own task delegation, a second delegation system
 * beside Mythra's, so it's never offered or sent. quirk: CODEX-006
 */
export function offeredEfforts(efforts: readonly string[]): string[] {
  return efforts.filter((e) => e !== "ultra");
}

/**
 * An explicit sandbox policy for every turn. Ask and Full access have none, Read only writes
 * nowhere, and Auto's checkout is writable, plus a linked worktree's shared Git dir so `git commit`
 * works. Each of Auto's roots passes `writableRoots`' guard (never a drive, the home folder or a
 * folder above it, or anything else outside the checkout); a refusal throws `unsupported` before
 * anything is written. quirk: CODEX-032
 */
export function sandboxPolicy(modeId: string, cwd: string, home: string): SandboxPolicy {
  const { sandbox } = modeSettings(modeId);
  if (sandbox === "danger-full-access") return { type: "dangerFullAccess" };
  if (sandbox === "read-only") return { type: "readOnly", networkAccess: false };
  return {
    type: "workspaceWrite",
    writableRoots: writableRoots(cwd, home),
    networkAccess: false,
    // The temp folder stays writable, as Codex has it by default: tools that write temp files need
    // it (docs/providers/codex.md, "What each Access level allows").
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

/**
 * Codex's own sub-agents are pinned off on every start, resume and fork, because project or
 * profile config layers can turn them back on. quirk: CODEX-006
 */
export function delegationPins(): JsonObject {
  return { agents: { enabled: false }, features: { multi_agent_v2: false } };
}

/** Refuses config that would re-enable native delegation through dotted keys. quirk: CODEX-006 */
export function assertNoDelegationOverride(config: JsonObject): void {
  for (const key of Object.keys(config)) {
    if (/^agents\./.test(key) || /^features\.multi_agent/.test(key)) {
      throw new ProviderError("unsupported", `config key "${key}" would change Codex delegation`);
    }
  }
}

/**
 * Mythra's `/mcp` server as a per-thread `mcp_servers` override (subagents.md §2.2). The server is
 * named `mythra` and its tools are `mythra_*`, so no tool shadows a Codex built-in. Codex may use
 * them at every access level without asking, as Claude Code may (`autoDecision` there): the engine
 * asks the user itself where one of them needs it. Without that, Codex refuses them everywhere but
 * in Full access.
 * quirk: CODEX-007, CODEX-069
 */
export function mcpServersConfig(servers: readonly McpServerConfig[]): JsonObject {
  const out: JsonObject = {};
  for (const s of servers) {
    out[s.name] = {
      url: s.url,
      http_headers: { ...s.headers },
      tool_timeout_sec: s.toolTimeoutSec ?? 3900,
      default_tools_approval_mode: "approve",
    };
  }
  return out;
}

/**
 * Codex's own question tool answers "unavailable in Default mode" outside its plan mode, which
 * Mythra doesn't use, unless this is on: without it a Codex agent can't ask the user anything.
 * quirk: CODEX-076
 */
const ASK_THE_USER = { default_mode_request_user_input: true };

/** The per-thread `config` object: delegation pins, questions on, plus injected MCP servers. */
export function threadConfig(o: Pick<OpenOptions, "mcpServers">): JsonObject {
  const pins = delegationPins();
  const config: JsonObject = {
    ...pins,
    features: { ...(pins.features as JsonObject), ...ASK_THE_USER },
  };
  if (o.mcpServers && o.mcpServers.length > 0) {
    config.mcp_servers = mcpServersConfig(o.mcpServers);
  }
  assertNoDelegationOverride(config);
  return config;
}

/**
 * What a session that may only read (a second opinion) goes without: everything but Codex's own
 * shell, which the sandbox keeps from writing. Codex uses a tool of the user's own servers, ChatGPT
 * apps and plugins without asking when the tool calls itself harmless or the user allowed it before,
 * in Read only too. No switch turns off all servers, so each is named. quirk: CODEX-071
 */
export function readingConfig(servers: readonly string[]): JsonObject {
  return {
    // Nobody answers a second opinion's questions, so Codex isn't given its question tool either.
    features: {
      apps: false,
      plugins: false,
      image_generation: false,
      default_mode_request_user_input: false,
    },
    web_search: "disabled",
    mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
  };
}

/**
 * A model provider a thread is routed to (OpenRouter, decisions/0010): the `model_providers` id it
 * names and the config it adds. Both travel in the thread's own params. quirk: CODEX-005
 */
export interface ThreadRoute {
  modelProvider: string;
  config: JsonObject;
}

/** Two tables as one. Tables both have are merged too; of anything else, `own`'s wins. */
export function mergeTables(extra: JsonObject, own: JsonObject): JsonObject {
  const out: JsonObject = { ...extra };
  for (const [k, v] of Object.entries(own)) {
    const e = out[k];
    out[k] = isObject(e) && isObject(v) ? mergeTables(e, v) : v;
  }
  return out;
}

/**
 * A route's config under Mythra's own: a table both name is merged, and Mythra's keys win, so a
 * route can never turn Codex's own delegation back on. quirk: CODEX-006
 */
export function mergeConfig(extra: JsonObject, own: JsonObject): JsonObject {
  const out = mergeTables(extra, own);
  assertNoDelegationOverride(out);
  return out;
}

/**
 * Params shared by `thread/start` and `thread/resume`. Instructions are only the layers the engine
 * hands over: in shared mode Codex reads AGENTS.md itself, so the adapter never injects it.
 * quirk: CODEX-041
 */
export function threadParams(o: OpenOptions, route?: ThreadRoute): JsonObject {
  const mode = modeSettings(o.permissionMode);
  if (o.effort === "ultra") throw new ProviderError("unsupported", 'effort "ultra" is not offered');
  const params: JsonObject = {
    model: o.model,
    cwd: o.cwd,
    approvalPolicy: mode.approvalPolicy,
    sandbox: mode.sandbox,
    config: route ? mergeConfig(route.config, threadConfig(o)) : threadConfig(o),
    serviceName: "mythra_code",
  };
  if (route) params.modelProvider = route.modelProvider;
  if (o.instructions && o.instructions.length > 0) {
    params.developerInstructions = o.instructions.join("\n\n");
  }
  return params;
}

/**
 * A message as `UserInput[]`: each attached image as a `data:` URL (`image`), then the text.
 * `localImage` would make Codex read a file by path, and the engine's blob files have no extension
 * to tell it the type, so the bytes travel inline. quirk: CODEX-053
 *
 * A file the user mentioned stays `@path` in the text, where the model reads the path and opens the
 * file itself: Codex's `mention` input names an app or a plugin, not a file.
 * quirk: CODEX-061
 */
export function userInput(input: Pick<TurnSend, "text" | "images" | "feedback">): JsonObject[] {
  return [
    ...(input.images ?? []).map((i) => ({
      type: "image",
      url: `data:${i.mime};base64,${i.dataBase64}`,
    })),
    { type: "text", text: messageText(input), text_elements: [] },
  ];
}

/**
 * `turn/start` params. Model and effort go on every turn, since Codex applies effort from the turn
 * and a resume drops a pinned one. The working folder and the sandbox policy are explicit every
 * time, so a turn never runs anywhere but the thread's checkout. Builds before anything is written:
 * a guard refusal throws `unsupported`, which proves nothing was sent.
 * quirk: CODEX-021, CODEX-032
 */
export function turnParams(
  threadId: string,
  input: Pick<TurnSend, "text" | "images">,
  o: Pick<OpenOptions, "model" | "effort" | "cwd" | "permissionMode">,
  effort: string | null | undefined,
  home: string,
): JsonObject {
  const e = effort === undefined ? (o.effort ?? null) : effort;
  if (e === "ultra") throw new ProviderError("unsupported", 'effort "ultra" is not offered');
  const mode = modeSettings(o.permissionMode);
  return {
    threadId,
    input: userInput(input),
    cwd: o.cwd,
    model: o.model,
    effort: e,
    approvalPolicy: mode.approvalPolicy,
    sandboxPolicy: sandboxPolicy(o.permissionMode, o.cwd, home),
  };
}

/** Removes header values before a frame reaches a recorder or a log. */
export function redactFrame(data: unknown): unknown {
  if (!isObject(data)) return data;
  const params = isObject(data.params) ? data.params : null;
  const config = params && isObject(params.config) ? params.config : null;
  const servers = config && isObject(config.mcp_servers) ? config.mcp_servers : null;
  if (!servers) return data;
  const redacted: JsonObject = {};
  for (const [name, s] of Object.entries(servers)) {
    redacted[name] =
      isObject(s) && isObject(s.http_headers)
        ? {
            ...s,
            http_headers: Object.fromEntries(
              Object.keys(s.http_headers).map((k) => [k, "[scrubbed]"]),
            ),
          }
        : s;
  }
  return { ...data, params: { ...params, config: { ...config, mcp_servers: redacted } } };
}

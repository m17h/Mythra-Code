// Building `thread/start|resume` and `turn/start` params. Mythra's settings travel only in each
// thread's own params and `config` object: shared mode never writes the user's config.toml.
// quirk: CODEX-005
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, parse, resolve } from "node:path";
import type { PermissionMode } from "@mythra/protocol";
import {
  type McpServerConfig,
  type OpenOptions,
  ProviderError,
  type TurnSend,
} from "@mythra/provider-kit";
import type { AskForApproval, SandboxMode, SandboxPolicy } from "./generated/index.ts";
import { isObject, type JsonObject } from "./wire.ts";

export const PERMISSION_MODES: PermissionMode[] = [
  { id: "read-only", label: "Read only", level: "readOnly" },
  { id: "ask", label: "Ask before changes", level: "ask" },
  { id: "auto", label: "Auto in this checkout", level: "autoEdit" },
  { id: "full", label: "Full access", level: "full" },
];

interface ModeSettings {
  approvalPolicy: AskForApproval;
  sandbox: SandboxMode;
}

const MODES: Record<string, ModeSettings> = {
  // subagents.md §5: read-only is `sandbox: read-only`, `approval_policy: never`.
  "read-only": { approvalPolicy: "never", sandbox: "read-only" },
  ask: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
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
 * The common Git dir of a linked worktree (`.git` is a file pointing into the main repository),
 * read from disk without running Git. Null for a plain repository or a non-Git folder.
 */
export function gitCommonDir(cwd: string): string | null {
  try {
    const dotGit = resolve(cwd, ".git");
    if (!statSync(dotGit).isFile()) return null;
    const m = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
    if (!m?.[1]) return null;
    const gitDir = resolve(cwd, m[1]);
    const common = readFileSync(resolve(gitDir, "commondir"), "utf8").trim();
    return resolve(gitDir, common);
  } catch {
    return null;
  }
}

/**
 * An explicit sandbox policy for every turn: the checkout is writable, plus a linked worktree's
 * shared Git dir so `git commit` works. Nothing else outside the checkout, never a filesystem
 * root, 1-16 roots. quirk: CODEX-032
 */
export function sandboxPolicy(
  modeId: string,
  cwd: string,
  commonDir: string | null,
): SandboxPolicy {
  const { sandbox } = modeSettings(modeId);
  if (sandbox === "danger-full-access") return { type: "dangerFullAccess" };
  if (sandbox === "read-only") return { type: "readOnly", networkAccess: false };
  const roots = [cwd, ...(commonDir ? [commonDir] : [])];
  for (const r of roots) {
    if (!isAbsolute(r)) throw new ProviderError("protocol", `sandbox root must be absolute: ${r}`);
    if (parse(r).root === r || dirname(r) === r) {
      throw new ProviderError("protocol", `refusing a filesystem root as a sandbox root: ${r}`);
    }
  }
  return {
    type: "workspaceWrite",
    writableRoots: roots.slice(0, 16),
    networkAccess: false,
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
 * named `mythra` and its tools are `mythra_*`, so no tool shadows a Codex built-in.
 * quirk: CODEX-007
 */
export function mcpServersConfig(servers: readonly McpServerConfig[]): JsonObject {
  const out: JsonObject = {};
  for (const s of servers) {
    out[s.name] = {
      url: s.url,
      http_headers: { ...s.headers },
      tool_timeout_sec: s.toolTimeoutSec ?? 3900,
    };
  }
  return out;
}

/** The per-thread `config` object: delegation pins plus injected MCP servers. */
export function threadConfig(o: Pick<OpenOptions, "mcpServers">): JsonObject {
  const config: JsonObject = { ...delegationPins() };
  if (o.mcpServers && o.mcpServers.length > 0) {
    config.mcp_servers = mcpServersConfig(o.mcpServers);
  }
  assertNoDelegationOverride(config);
  return config;
}

/**
 * Params shared by `thread/start` and `thread/resume`. Instructions are only the layers the engine
 * hands over: in shared mode Codex reads AGENTS.md itself, so the adapter never injects it.
 * quirk: CODEX-041
 */
export function threadParams(o: OpenOptions): JsonObject {
  const mode = modeSettings(o.permissionMode);
  if (o.effort === "ultra") throw new ProviderError("unsupported", 'effort "ultra" is not offered');
  const params: JsonObject = {
    model: o.model,
    cwd: o.cwd,
    approvalPolicy: mode.approvalPolicy,
    sandbox: mode.sandbox,
    config: threadConfig(o),
    serviceName: "mythra_code",
  };
  if (o.instructions && o.instructions.length > 0) {
    params.developerInstructions = o.instructions.join("\n\n");
  }
  return params;
}

/**
 * `turn/start` params. Model and effort go on every turn, since Codex applies effort from the turn
 * and a resume drops a pinned one; the sandbox policy is explicit every time.
 * quirk: CODEX-021, CODEX-032
 */
/**
 * A message as `UserInput[]`: each attached image as a `data:` URL (`image`), then the text.
 * `localImage` would make Codex read a file by path, and the engine's blob files have no extension
 * to tell it the type, so the bytes travel inline. quirk: CODEX-053
 */
export function userInput(input: Pick<TurnSend, "text" | "images">): JsonObject[] {
  return [
    ...(input.images ?? []).map((i) => ({
      type: "image",
      url: `data:${i.mime};base64,${i.dataBase64}`,
    })),
    { type: "text", text: input.text, text_elements: [] },
  ];
}

export function turnParams(
  threadId: string,
  input: Pick<TurnSend, "text" | "images">,
  o: Pick<OpenOptions, "model" | "effort" | "cwd" | "permissionMode">,
  effort: string | null | undefined,
): JsonObject {
  const e = effort === undefined ? (o.effort ?? null) : effort;
  if (e === "ultra") throw new ProviderError("unsupported", 'effort "ultra" is not offered');
  const mode = modeSettings(o.permissionMode);
  return {
    threadId,
    input: userInput(input),
    model: o.model,
    effort: e,
    approvalPolicy: mode.approvalPolicy,
    sandboxPolicy: sandboxPolicy(o.permissionMode, o.cwd, gitCommonDir(o.cwd)),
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

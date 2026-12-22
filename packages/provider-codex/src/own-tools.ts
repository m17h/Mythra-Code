// The user's own MCP tools: their servers, what plugins bring, and ChatGPT's apps. Codex believes
// what a tool says about itself, so one that calls itself harmless runs without a question at every
// level. A thread at Ask first tells Codex to ask about each use, and a second opinion has none of
// them. No setting of Codex's covers them all, so each place that can hold one is named, in the
// thread's own config. quirk: CODEX-005, CODEX-071, CODEX-072
import type { OpenOptions } from "@mythra/provider-kit";
import { readingConfig } from "./config.ts";
import { installedPlugins, pluginsOnDisk } from "./plugins.ts";
import type { CodexRuntime } from "./runtime.ts";
import { isObject, type JsonObject } from "./wire.ts";

/**
 * What a session's thread is told about them; each call asks Codex for its config again.
 * `account`: the thread can use the plugins installed on the ChatGPT account.
 */
export async function ownTools(
  rt: CodexRuntime,
  o: OpenOptions,
  account: boolean,
): Promise<() => Promise<JsonObject>> {
  if (o.readsOnly) {
    return async () => readingConfig(Object.keys(table((await rt.ownConfig(o.cwd)).mcp_servers)));
  }
  if (o.permissionMode !== "ask") return async () => ({});
  const [onDisk, installed] = await Promise.all([
    pluginsOnDisk(rt.codexHome),
    account ? installedPlugins(rt, o.cwd) : [],
  ]);
  const mine = (o.mcpServers ?? []).map((s) => s.name);
  return async () => askingConfig({ config: await rt.ownConfig(o.cwd), onDisk, installed, mine });
}

export interface OwnTools {
  /** What Codex says its config is, in the thread's folder. */
  config: JsonObject;
  /** The plugins Codex has on disk, each with the servers its maker names. */
  onDisk: ReadonlyMap<string, JsonObject>;
  /** The plugins that are on without the config naming them: the ChatGPT account's. */
  installed: readonly string[];
  /** Mythra's own servers, which never ask (CODEX-069). */
  mine: readonly string[];
}

/**
 * Codex's `prompt` for every tool of the user's own. What they allowed for good (`approve` in their
 * config) still runs. A mode in which Codex decides (`auto`, `writes`) gives way wherever it is,
 * since the one nearest to a tool counts.
 */
export function askingConfig({ config, onDisk, installed, mine }: OwnTools): JsonObject {
  const servers = Object.entries(table(config.mcp_servers)).filter(
    ([name]) => !mine.includes(name),
  );
  const { _default: anyApp, ...apps } = table(config.apps);
  const { _default: anyPlugin, ...plugins } = table(config.plugins);
  const on = Object.keys(plugins).filter(
    (id) => table(plugins[id]).enabled ?? table(anyPlugin).enabled ?? true,
  );
  const plugin = (id: string) => {
    const made = onDisk.get(id);
    if (!made) return { enabled: false };
    const own = table(table(plugins[id]).mcp_servers);
    const named = each({ ...made, ...own }, (_, name) => server(own[name], made[name]));
    return { enabled: true, mcp_servers: named };
  };
  return withoutEmpty({
    mcp_servers: each(Object.fromEntries(servers), (own) => server(own)),
    // Only the plugins whose servers are named here are on. Any other could join the running thread
    // once Codex has it, and its tools wouldn't ask.
    plugins: {
      _default: { enabled: false },
      ...Object.fromEntries([...new Set([...on, ...installed])].map((id) => [id, plugin(id)])),
    },
    // Naming an app turns it on, unless it says otherwise.
    apps: {
      _default: server(anyApp),
      ...each(apps, (own) => (own.enabled === false ? { enabled: false } : app(own))),
    },
  });
}

/** One server's settings, or all apps'. What a plugin's maker allowed isn't what the user allowed. */
function server(own: unknown, made?: unknown): JsonObject {
  const allowed = table(own).default_tools_approval_mode === "approve";
  const tools = table(table(own).tools);
  const theirs = allowed ? {} : table(table(made).tools);
  return {
    default_tools_approval_mode: allowed ? null : "prompt",
    tools: each({ ...theirs, ...tools }, (_, name) => {
      const mode = table(tools[name]).approval_mode;
      return { approval_mode: mode ? ask(mode) : table(theirs[name]).approval_mode && "prompt" };
    }),
  };
}

/** One app with settings of its own: for all of it, for one of its accounts, or for a tool. */
function app(own: JsonObject): JsonObject {
  const all = (o: JsonObject) => ({
    default_tools_approval_mode: ask(o.default_tools_approval_mode),
  });
  return {
    ...all(own),
    links: each(own.links, all),
    tools: each(own.tools, (tool) => ({ approval_mode: ask(tool.approval_mode) })),
  };
}

const ask = (mode: unknown) => (mode && mode !== "approve" ? "prompt" : null);

const table = (v: unknown): JsonObject => (isObject(v) ? v : {});

const each = (of: unknown, f: (entry: JsonObject, name: string) => JsonObject): JsonObject =>
  Object.fromEntries(Object.entries(table(of)).map(([name, v]) => [name, f(table(v), name)]));

function withoutEmpty(o: JsonObject): JsonObject {
  const kept = Object.entries(o).map(([k, v]) => [k, isObject(v) ? withoutEmpty(v) : v] as const);
  return Object.fromEntries(
    kept.filter(([, v]) => (isObject(v) ? Object.keys(v).length > 0 : (v ?? null) !== null)),
  );
}

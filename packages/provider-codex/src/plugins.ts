// The Codex plugins a thread could have, and the MCP servers each brings. Codex tells which plugins
// are on, but no quick call says what's in one, so that's read where Codex reads it.
// quirk: CODEX-072
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { mergeTables } from "./config.ts";
import type { CodexRuntime } from "./runtime.ts";
import { isObject, type JsonObject } from "./wire.ts";

/** The ids (`<plugin>@<marketplace>`) of those that are on. None if Codex can't say. */
export async function installedPlugins(rt: CodexRuntime, cwd: string): Promise<string[]> {
  const reply: JsonObject = await rt
    .request<JsonObject>("plugin/installed", { cwds: [cwd] })
    .catch(() => ({}));
  return tables(reply.marketplaces)
    .flatMap((m) => tables(m.plugins))
    .flatMap((p) => (p.installed && p.enabled && typeof p.id === "string" ? [p.id] : []));
}

const tables = (v: unknown): JsonObject[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** Where a plugin's manifest can be. Its servers are in it, in a file it names, or in `.mcp.json`. */
const MANIFESTS = ["", ".codex-plugin", ".claude-plugin", ".cursor-plugin"];

/**
 * Those on disk (`plugins/cache/<marketplace>/<plugin>/<version>`), with the servers each names.
 * Every version and every place counts: a server too many does no harm, one too few would.
 */
export async function pluginsOnDisk(codexHome: string): Promise<Map<string, JsonObject>> {
  const cache = join(codexHome, "plugins", "cache");
  const found = (await names(cache)).map(async (marketplace) => {
    const plugins = (await names(join(cache, marketplace))).map(async (plugin) => {
      const root = join(cache, marketplace, plugin);
      const versions = await Promise.all((await names(root)).map((v) => serversOf(join(root, v))));
      return [`${plugin}@${marketplace}`, versions.reduce(mergeTables, {})] as const;
    });
    return Promise.all(plugins);
  });
  return new Map((await Promise.all(found)).flat());
}

async function serversOf(plugin: string): Promise<JsonObject> {
  const manifests = MANIFESTS.map(async (dir) => {
    const { mcpServers } = await json(join(plugin, dir, "plugin.json"));
    if (typeof mcpServers === "string") return json(join(plugin, mcpServers));
    return isObject(mcpServers) ? mcpServers : {};
  });
  const found = await Promise.all([json(join(plugin, ".mcp.json")), ...manifests]);
  // Codex takes them as they are, or one level down under `mcpServers`.
  return found.map((f) => (isObject(f.mcpServers) ? f.mcpServers : f)).reduce(mergeTables, {});
}

// What Mythra can't read here, Codex can't either: it runs as the same user.
const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
const json = async (file: string): Promise<JsonObject> => {
  try {
    const data: unknown = JSON.parse(await readFile(file, "utf8"));
    return isObject(data) ? data : {};
  } catch {
    return {};
  }
};

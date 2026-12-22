// A plugin as Codex keeps it on disk, for tests and for the loopback recorder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Puts `<plugin>@<marketplace>`, which brings these MCP servers, in a Codex home. */
export function writePlugin(
  codexHome: string,
  id: string,
  mcpServers: Record<string, unknown>,
  version = "1.0.0",
): void {
  const [name = "", marketplace = ""] = id.split("@");
  const root = join(codexHome, "plugins", "cache", marketplace, name, version);
  const manifest = { name, version, description: `The ${name} plugin.`, mcpServers: "./.mcp.json" };
  mkdirSync(join(root, ".codex-plugin"), { recursive: true });
  writeFileSync(join(root, ".codex-plugin", "plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers }));
}

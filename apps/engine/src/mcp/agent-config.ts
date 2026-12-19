// Per-project sub-agent limits for the engine (subagents.md §6, M3.18): `.mythra/project.json`
// merged over the built-in defaults by @mythra/project-config. The personal override lives in the
// engine's database once settings exist; until then only the project file and presets count.
import type { engine } from "@mythra/core";
import { readProjectConfig, resolveAgentConfig } from "@mythra/project-config";

export function projectAgentConfig(): engine.AgentConfigPort {
  return {
    async subagents(projectPath) {
      const read = await readProjectConfig(projectPath);
      // A missing or unreadable file never widens anything: the built-in defaults apply.
      const project = read.status === "ok" ? read.settings : null;
      return resolveAgentConfig({ project }).effective.subagents;
    },
  };
}

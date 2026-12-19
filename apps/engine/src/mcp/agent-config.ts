// Per-project sub-agent limits and follow-up policy for the engine (subagents.md §6, followups.md
// §2, M3.18): `.mythra/project.json` merged over the built-in defaults by @mythra/project-config.
// The personal override lives in the engine's database once settings exist; until then only the
// project file and presets count.
import type { engine } from "@mythra/core";
import { readProjectConfig, resolveAgentConfig } from "@mythra/project-config";

export function projectAgentConfig(): engine.AgentConfigPort {
  const effective = async (projectPath: string) => {
    const read = await readProjectConfig(projectPath);
    // A missing or unreadable file never widens anything: the built-in defaults apply.
    const project = read.status === "ok" ? read.settings : null;
    return resolveAgentConfig({ project }).effective;
  };
  return {
    subagents: async (projectPath) => (await effective(projectPath)).subagents,
    followUps: async (projectPath) => (await effective(projectPath)).followUps,
  };
}

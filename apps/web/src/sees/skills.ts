// The skill picker's write (M3.6): a skill turned on or off for you in this project. It goes in your
// personal layer of the project's agent config (`skills.disabled`), never in the shared project file
// and never in Relay's folders. A layer's list replaces the one below it, so the new list starts
// from the effective one (project file and preset included).
import type { AgentSettingsLayer, ProjectId } from "@mythra/protocol";
import { useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";

/** The effective disabled list with `name` turned on or off; names compare case-insensitively. */
export function nextDisabled(effective: readonly string[], name: string, on: boolean): string[] {
  const key = name.toLowerCase();
  const rest = effective.filter((n) => n.toLowerCase() !== key);
  return on ? rest : [...rest, name];
}

/** The personal layer with only `skills.disabled` replaced; everything else in it is kept. */
export function withDisabled(
  layer: AgentSettingsLayer | null,
  disabled: readonly string[],
): AgentSettingsLayer {
  return { ...(layer ?? {}), skills: { ...(layer?.skills ?? {}), disabled: [...disabled] } };
}

interface ConfigRead {
  personal: { layer: AgentSettingsLayer | null; rev: number };
  resolved: { effective: { skills: { disabled: string[] } } };
}

export function useSkillToggle(projectId: ProjectId, onDone: () => void) {
  const client = useClient();
  const write = useCommand("projectConfig.setPersonal");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  const toggle = async (name: string, on: boolean) => {
    if (busy || write.disabled) return;
    setBusy(name);
    setError(undefined);
    try {
      // A query (safe to retry): the layer and revision this write replaces.
      const cfg = (await client.call("projectConfig.get", { projectId })) as ConfigRead;
      const disabled = nextDisabled(cfg.resolved.effective.skills.disabled, name, on);
      const done = await write.run({
        projectId,
        layer: withDisabled(cfg.personal.layer, disabled),
        expectedRev: cfg.personal.rev,
      });
      if (done) onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return { toggle, busy, error: error ?? write.error, disabled: write.disabled };
}

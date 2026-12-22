import type { ProjectId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { applyPatch, type Patch } from "./config.ts";
import { agentConfigChanged, isConflict, message, type useAgentConfig } from "./data.ts";

/** Who a change is for: the project file everyone shares, or this user's own override. */
export type Scope = "project" | "personal";

/**
 * Writes agent-config changes against the revision on screen. A stale revision is refused by the
 * engine (REVISION_CONFLICT): nothing is retried, the screen re-reads, and the user is told to
 * make the change again on what is there now. One write at a time.
 */
export function useConfigWrite(
  projectId: ProjectId,
  config: ReturnType<typeof useAgentConfig>,
  scope: Scope,
) {
  const client = useClient();
  const canProject = useCanCall("projectConfig.update");
  const canPersonal = useCanCall("projectConfig.setPersonal");
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const data = config.data;
  const newer = scope === "project" && data?.file.newer === true;

  async function write(patch: Patch, to: Scope = scope): Promise<boolean> {
    if (!data || lock.current) return false;
    if (to === "project" && data.file.newer) {
      setError("A newer Mythra wrote this project's settings, so this one won't change them.");
      return false;
    }
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      if (to === "project") {
        await client.call("projectConfig.update", {
          projectId,
          patch,
          expectedRevision: data.file.revision ? String(data.file.revision) : null,
        });
      } else {
        const layer = applyPatch(data.personal.layer as never, patch);
        await client.call("projectConfig.setPersonal", {
          projectId,
          layer: Object.keys(layer).length ? layer : null,
          expectedRev: Number(data.personal.rev),
        });
      }
      return true;
    } catch (err) {
      setError(
        isConflict(err)
          ? "These settings changed somewhere else, so nothing was saved. This is what's there now; make your change again."
          : message(err),
      );
      return false;
    } finally {
      lock.current = false;
      setPending(false);
      agentConfigChanged();
    }
  }

  async function clearPersonal() {
    if (!data || lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      await client.call("projectConfig.setPersonal", {
        projectId,
        layer: null,
        expectedRev: Number(data.personal.rev),
      });
    } catch (err) {
      setError(message(err));
    } finally {
      lock.current = false;
      setPending(false);
      agentConfigChanged();
    }
  }

  const allowed = scope === "project" ? canProject : canPersonal;
  return {
    write,
    clearPersonal,
    pending,
    error,
    disabled: pending || !allowed || !data || newer,
  };
}

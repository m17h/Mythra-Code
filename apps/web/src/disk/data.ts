// What Disk space, the Inbox's line and the warnings before a start read from the engine (M4.6): the
// `disk` topic's sizes, the budget in the settings, and the worktrees that can go.
import { selectConnection, selectDiskUsage } from "@mythra/client";
import { overBudgetText, overDiskBudget } from "@mythra/protocol";
import { useCallback, useEffect, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { callFailure, useEngineSettings } from "../settings/data.ts";
import { useCapability } from "../thread-about/data.ts";
import type { DiskUsage, Folder } from "./words.ts";

/**
 * What Mythra's folders take, measured again in the background while a caller is mounted. Null until
 * the engine says, and with an engine that doesn't measure.
 */
export function useDiskUsage(active = true): DiskUsage | null {
  const client = useClient();
  const on = useCapability("disk") && active;
  useEffect(() => (on ? client.subscribe("disk").unsubscribe : undefined), [client, on]);
  const usage = useSelector(selectDiskUsage);
  return on ? usage : null;
}

export const useDiskBudget = (): number | undefined =>
  useEngineSettings().settings?.worktrees.diskBudgetBytes;

/**
 * Why `count` more worktrees in a project would go over the disk budget, in a sentence, or null when
 * they fit, there's no budget, or nothing was measured yet.
 */
export function useDiskWarning(projectId: string, count: number): string | null {
  const budget = useDiskBudget();
  const usage = useDiskUsage(count > 0 && budget !== undefined);
  if (!usage || count < 1) return null;
  const over = overDiskBudget(usage, budget, { projectId, count });
  return over && overBudgetText(over);
}

/**
 * `disk.preview`: every worktree Mythra made, and whether it can go. Asked again when `since`
 * changes; the list on screen stays until the new one is here. A query, so asking again is safe.
 */
export function useFolders(since: string | null | undefined) {
  const client = useClient();
  const ready = useSelector(selectConnection).phase === "ready";
  const [state, setState] = useState<{ folders?: readonly Folder[]; error?: string }>({});
  const [asked, setAsked] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new measurement and `again` ask again
  useEffect(() => {
    if (!ready) return;
    let live = true;
    client.call("disk.preview", {}).then(
      (r) => live && setState({ folders: r.folders }),
      (err) => live && setState((s) => ({ ...s, error: callFailure(err) })),
    );
    return () => {
      live = false;
    };
  }, [client, ready, since, asked]);
  const again = useCallback(() => setAsked((n) => n + 1), []);
  return { ...state, again };
}

// Ticking an item whose work landed: the preview (`plan.tickPreview`), then one `plan.tick` for
// exactly that preview, or `plan.leaveOpen`. A refusal is shown in the engine's words and never sent
// again on its own: when the plan or the branch moved on, the new preview is shown and the user
// decides again.
import { CallError, type CallResult } from "@mythra/client";
import type { TaskId } from "@mythra/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { type GitLock, lockOf } from "../git/RemoveLock.tsx";
import { message } from "../project/data.ts";

export type TickPreview = CallResult<"plan.tickPreview">;

export function useTick(taskId: string) {
  const client = useClient();
  const allowed = useCanCall("plan.tick");
  const [preview, setPreview] = useState<TickPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The Git lock the tick stopped on. */
  const [locked, setLocked] = useState<GitLock | null>(null);
  // The first look starts with the dialog.
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"tick" | "leave" | null>(null);
  /** The items that could be it, when several could, and the one the user picked. */
  const [choices, setChoices] = useState<TickPreview["choices"]>([]);
  const [picked, setPicked] = useState<string>();
  const lock = useRef(false);
  const asked = useRef(0);
  const task = taskId as TaskId;

  /** What ticking would do now. A newer ask replaces an older one still on its way. */
  const look = useCallback(
    async (item?: string) => {
      const ask = ++asked.current;
      setPicked(item);
      setLoading(true);
      try {
        const p = await client.call("plan.tickPreview", {
          taskId: task,
          ...(item ? { item } : {}),
        });
        if (ask !== asked.current) return;
        setPreview(p);
        if (p.state === "choose") {
          setChoices(p.choices);
          setPicked(undefined);
        } else if (item === undefined) setChoices([]);
      } catch (err) {
        if (ask === asked.current) setError(message(err));
      } finally {
        if (ask === asked.current) setLoading(false);
      }
    },
    [client, task],
  );
  useEffect(() => void look(), [look]);

  async function once(what: "tick" | "leave", send: () => Promise<unknown>): Promise<boolean> {
    if (lock.current || !allowed) return false;
    lock.current = true;
    setBusy(what);
    setError(null);
    setLocked(null);
    try {
      await send();
      return true;
    } catch (err) {
      setError(message(err));
      setLocked(lockOf(err));
      if (err instanceof CallError && err.code === "STALE_SOURCE") await look(picked);
      return false;
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  return {
    preview,
    choices,
    picked,
    error,
    locked,
    lockRemoved: () => {
      setError(null);
      setLocked(null);
    },
    loading,
    busy,
    allowed,
    /** Looks again; `item` is the user's pick among `choices`. */
    look: (item?: string) => {
      setError(null);
      setLocked(null);
      void look(item);
    },
    /** Ticks what the preview shows. The click is the decision, so one that asks for it gets it. */
    tick: () => {
      const p = preview;
      if (!p) return Promise.resolve(false);
      return once("tick", () =>
        client.call("plan.tick", {
          taskId: task,
          previewId: p.previewId,
          ...(picked ? { item: picked } : {}),
          ...(p.state === "decision" ? { accept: true } : {}),
        }),
      );
    },
    leaveOpen: () => once("leave", () => client.call("plan.leaveOpen", { taskId: task })),
  };
}

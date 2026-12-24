// Land's commands from the Receipt: the preview (`land.preview`), one `land.start` per gesture at
// the thread revision and preview on screen, a look at an open pull request (`land.refresh`), and
// handing a conflict to the agent (`turn.send`). Each sends once: a lock covers the gesture, and
// the client keeps the command's id if the reply is lost (protocol §4.1). A refusal is shown as the
// engine's reason and never sent again on its own; the preview is asked for again, and Morgan decides
// again on that one.
import { CallError, type EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import {
  conflictBrief,
  type LandMine,
  type LandMode,
  type LandPreview,
  needsLook,
} from "./land.ts";

type Thread = EntityOf<"thread">;
type Busy = "start" | "refresh" | "hand";

const describe = (err: unknown) => {
  if (!(err instanceof CallError)) return String(err);
  if (err.code !== "STALE_SOURCE") return err.message;
  return "Not landed: the attempt or your branch changed since this was shown. This is how it is now.";
};

export function useLand(thread: Thread) {
  const client = useClient();
  const canStart = useCanCall("land.start");
  const canLook = useCanCall("land.refresh");
  const canSend = useCanCall("turn.send");
  const threadId = thread.id as ThreadId;
  const [preview, setPreview] = useState<LandPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const lock = useRef(false);
  const asked = useRef(0);

  /** What Land would do now. A newer ask replaces an older one still on its way. */
  const load = useCallback(async () => {
    const ask = ++asked.current;
    setLoading(true);
    setLoadError(null);
    try {
      const p = await client.call("land.preview", { threadId });
      if (ask === asked.current) setPreview(p);
    } catch (err) {
      if (ask === asked.current) setLoadError(describe(err));
    } finally {
      if (ask === asked.current) setLoading(false);
    }
  }, [client, threadId]);

  async function once(what: Busy, fn: () => Promise<unknown>): Promise<boolean> {
    if (lock.current) return false;
    lock.current = true;
    setBusy(what);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(describe(err));
      return false;
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  /**
   * One `land.start` for this preview, ticking its plan item too when the user left that on, with what they
   * chose for their own changes in the way. True once the engine claimed it. Refused: looks again, since
   * the same preview would only be refused again.
   */
  const start = async (mode: LandMode, tickPlan: boolean, mine?: LandMine) => {
    const p = preview;
    if (!p?.target || !canStart || loading) return false;
    const args = {
      threadId,
      mode,
      target: p.target,
      previewId: p.previewId,
      ...(tickPlan ? { tickPlan: true as const } : {}),
      ...(mine ? { mine } : {}),
    };
    const sent = await once("start", () =>
      client.call("land.start", args, { expectRev: thread.rev }).catch((err: unknown) => {
        void load();
        throw err;
      }),
    );
    return sent;
  };

  const refresh = () =>
    canLook
      ? once("refresh", () => client.call("land.refresh", { threadId }))
      : Promise.resolve(false);

  const handToAgent = () => {
    const land = thread.land;
    if (!land || !canSend) return Promise.resolve(false);
    const branch = preview?.branch ?? "";
    const input = { text: conflictBrief(land, branch) };
    return once("hand", () => client.call("turn.send", { threadId, input }));
  };

  return {
    preview,
    loading,
    loadError,
    error,
    busy,
    canStart,
    canLook,
    canSend,
    load,
    start,
    refresh,
    handToAgent,
    clearError: () => setError(null),
  };
}

/**
 * Looks again at an open pull request (or a push or pull request Mythra couldn't confirm) once each
 * time the thread is opened: when Morgan returns to it. Never on a timer.
 */
export function useLandLook(thread: Pick<Thread, "id" | "land"> | undefined): void {
  const client = useClient();
  const can = useCanCall("land.refresh");
  const threadId = thread?.id;
  const landId = thread?.land?.id;
  const look = needsLook(thread?.land);
  const looked = useRef<string | null>(null);
  useEffect(() => {
    if (!can || !look || !threadId || !landId || looked.current === landId) return;
    looked.current = landId;
    void client.call("land.refresh", { threadId: threadId as ThreadId }).catch(() => {});
  }, [can, look, threadId, landId, client]);
}

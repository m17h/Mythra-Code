// Undo this turn (decisions/0010, PLAN M3.28): `undo.preview` says which files go back, and the
// confirm sends `turn.undo` once, pinned to that preview. When the thread ran or the files changed
// since, the engine refuses (STALE_SOURCE) and the preview is fetched again: an undo is never sent
// again on its own. Redo sends `turn.redo` for the undo's notice.
import {
  CallError,
  type CallResult,
  type EntityOf,
  type MythraClient,
  selectThread,
} from "@mythra/client";
import type { ItemId, ThreadId, TurnId } from "@mythra/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";

export type UndoPreview = CallResult<"undo.preview">;
type Thread = EntityOf<"thread">;
type Turn = EntityOf<"turn">;

const TERMINAL: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "abandoned",
]);

/**
 * Whether a turn offers Undo: it finished, in an open thread of yours (not a sub-agent's), and
 * the engine took a snapshot when it started, which it does only in a Git checkout. A chat without
 * a project has none, so the action isn't there.
 */
export function offersUndo(thread: Thread, turn: Turn): boolean {
  return (
    thread.state === "open" &&
    thread.lineage.kind !== "child" &&
    TERMINAL.has(turn.status) &&
    !!turn.startSnapshotId
  );
}

function describe(err: unknown): string {
  return err instanceof CallError ? err.message : String(err);
}

/** Why `turn.undo` was refused, in words; the preview is fetched again for the stale ones. */
function refusalOf(err: unknown): { text: string; reload: boolean } {
  if (err instanceof CallError && err.code === "STALE_SOURCE") {
    const ran = (err.details as { reason?: unknown } | undefined)?.reason === "ran";
    const what = ran ? "The thread ran" : "The files changed";
    return { text: `${what} since this was shown. Here's what undo does now.`, reload: true };
  }
  const busy =
    err instanceof CallError && (err.code === "THREAD_BUSY" || err.code === "LEASE_BUSY");
  return { text: describe(err), reload: busy };
}

export interface UndoState {
  preview: UndoPreview | null;
  loadError: string | null;
  /** Why the last undo was refused. */
  refusal: string | null;
  undoing: boolean;
}

const initial: UndoState = { preview: null, loadError: null, refusal: null, undoing: false };

/** The preview for one turn, loaded each time the confirm opens, and the undo it confirms. */
export function useUndo(threadId: ThreadId, turnId: TurnId, open: boolean) {
  const client = useClient();
  const [state, setState] = useState<UndoState>(initial);
  const asked = useRef(0);
  const lock = useRef(false);

  const load = useCallback(async () => {
    const ask = ++asked.current;
    setState((s) => ({ ...s, loadError: null }));
    try {
      const preview = await client.call("undo.preview", { threadId, turnId });
      if (ask === asked.current) setState((s) => ({ ...s, preview }));
    } catch (err) {
      if (ask === asked.current)
        setState((s) => ({ ...s, preview: null, loadError: describe(err) }));
    }
  }, [client, threadId, turnId]);

  useEffect(() => {
    if (!open) return;
    setState(initial);
    void load();
  }, [open, load]);

  /** Sends the undo once; null when it was refused (the reason is in `refusal`). */
  const undo = useCallback(async () => {
    const p = state.preview;
    if (!p || lock.current) return null;
    lock.current = true;
    setState((s) => ({ ...s, undoing: true, refusal: null }));
    try {
      const expectRev = selectThread(client.store.getSnapshot(), threadId)?.rev;
      const r = await client.call(
        "turn.undo",
        { threadId, turnId, previewId: p.previewId },
        expectRev === undefined ? {} : { expectRev },
      );
      return r.result;
    } catch (err) {
      const refusal = refusalOf(err);
      setState((s) => ({ ...s, refusal: refusal.text }));
      if (refusal.reload) void load();
      return null;
    } finally {
      lock.current = false;
      setState((s) => ({ ...s, undoing: false }));
    }
  }, [client, threadId, turnId, state.preview, load]);

  return { ...state, undo };
}

/** Redo for an undo's notice. Resolves to an error message, or null once it's redone. */
export async function redo(
  client: MythraClient,
  threadId: string,
  itemId: string,
): Promise<string | null> {
  try {
    const expectRev = selectThread(client.store.getSnapshot(), threadId)?.rev;
    await client.call(
      "turn.redo",
      { threadId: threadId as ThreadId, itemId: itemId as ItemId },
      expectRev === undefined ? {} : { expectRev },
    );
    return null;
  } catch (err) {
    return describe(err);
  }
}

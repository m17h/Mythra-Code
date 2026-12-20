// Hand off (product.md §2.12, M3.7): the engine writes a deterministic briefing from its own
// records (`handoff.preview`), Morgan edits it, and `handoff.start` continues the task as a new
// attempt on the chosen provider. The briefing is pinned to the source's state by `previewId` and
// `sourceTree`; when the source ran or its files changed since, the engine refuses (STALE_SOURCE)
// and this says why. A refused hand-off is never retried or continued on its own: Morgan rebuilds
// the briefing (which replaces it) and decides again.
import { CallError, type CallResult } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { bindingOf, type Target } from "./target.ts";

export type Refusal =
  | { kind: "stale"; reason: "ran" | "files" | "unknown" }
  | { kind: "busy" }
  | { kind: "other"; message: string };

type Preview = CallResult<"handoff.preview">;

export interface HandoffState {
  preview: Preview | null;
  loading: boolean;
  /** Why the preview couldn't be built. */
  loadError: string | null;
  briefing: string;
  edited: boolean;
  starting: boolean;
  refusal: Refusal | null;
}

const initial: HandoffState = {
  preview: null,
  loading: true,
  loadError: null,
  briefing: "",
  edited: false,
  starting: false,
  refusal: null,
};

function describe(err: unknown): string {
  return err instanceof CallError ? `${err.message} (${err.code})` : String(err);
}

/** What a refused `handoff.start` means, from the engine's code and details. */
export function refusalOf(err: unknown): Refusal {
  if (err instanceof CallError) {
    if (err.code === "STALE_SOURCE") {
      const reason = (err.details as { reason?: unknown } | undefined)?.reason;
      return { kind: "stale", reason: reason === "ran" || reason === "files" ? reason : "unknown" };
    }
    if (err.code === "THREAD_BUSY") return { kind: "busy" };
  }
  return { kind: "other", message: describe(err) };
}

export function useHandoff(sourceThreadId: ThreadId, target: Target | null) {
  const client = useClient();
  const [state, setState] = useState<HandoffState>(initial);
  const lock = useRef(false);
  const asked = useRef(0);
  const targetRef = useRef(target);
  targetRef.current = target;

  /** Builds (or rebuilds) the briefing. Replaces any edits; the caller says so first. */
  const rebuild = useCallback(async () => {
    const t = targetRef.current;
    if (!t) return;
    const ask = ++asked.current;
    setState((s) => ({ ...s, loading: true, loadError: null }));
    try {
      const preview = await client.call("handoff.preview", {
        sourceThreadId,
        target: bindingOf(t),
      });
      if (ask !== asked.current) return;
      setState((s) => ({
        ...s,
        preview,
        briefing: preview.briefing,
        edited: false,
        loading: false,
        refusal: null,
      }));
    } catch (err) {
      if (ask !== asked.current) return;
      setState((s) => ({ ...s, loading: false, loadError: describe(err) }));
    }
  }, [client, sourceThreadId]);

  // The first briefing, once there's a target to ask about.
  const ready = target !== null;
  useEffect(() => {
    if (ready && asked.current === 0) void rebuild();
  }, [ready, rebuild]);

  const edit = (briefing: string) =>
    setState((s) => ({ ...s, briefing, edited: briefing !== s.preview?.briefing }));
  const reset = () =>
    setState((s) => ({ ...s, briefing: s.preview?.briefing ?? "", edited: false }));

  /** Sends `handoff.start` once. The new thread's id, or null when it was refused. */
  const start = async (checkout: "same" | "newWorktree"): Promise<string | null> => {
    const { preview, briefing, refusal } = state;
    const t = targetRef.current;
    if (lock.current || !preview || !t || refusal || !briefing.trim()) return null;
    lock.current = true;
    setState((s) => ({ ...s, starting: true }));
    try {
      const result = await client.call("handoff.start", {
        sourceThreadId,
        previewId: preview.previewId,
        sourceTree: preview.sourceTree,
        briefing,
        target: bindingOf(t),
        checkout,
      });
      setState((s) => ({ ...s, starting: false }));
      return result.result.threadId;
    } catch (err) {
      setState((s) => ({ ...s, starting: false, refusal: refusalOf(err) }));
      return null;
    } finally {
      lock.current = false;
    }
  };

  return { ...state, rebuild, edit, reset, start };
}

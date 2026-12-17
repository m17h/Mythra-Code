import { useEffect, useRef } from "react";
import { toast, type ToastInput } from "./ui/Toast";
import { CHECKPOINT_GIT_NOTICE_MS } from "../lib/checkpointGitNotice";
import type { CheckpointGitNotice } from "../hooks/useCheckpointGitNotice";

/**
 * The notice that a folder has no Git, so automatic checkpoints cannot
 * revert its changes, shown on the shared toast queue. Renders nothing
 * itself. An untouched notice leaves after 30 seconds (the queue pauses the
 * timer on hover, focus and a blurred window); Initialize Git turns it into a
 * progress toast, and a failure stays until it is dismissed.
 */
export function CheckpointGitToast({ notice, onInitialize, onDismiss }: {
  notice: CheckpointGitNotice;
  onInitialize: (key: string) => void;
  onDismiss: (key: string) => void;
}) {
  const idRef = useRef<string | null>(null);
  const callbacks = useRef({ onInitialize, onDismiss });
  callbacks.current = { onInitialize, onDismiss };
  const { key, phase, projectName, error, workspacePath } = notice;

  useEffect(() => {
    // Each toast carries its own close handler, so a toast replaced below
    // can't speak for the one that follows it.
    let current: string | null = null;
    const onClose = (reason: "action" | "dismiss" | "timeout") => {
      if (idRef.current !== current) return;
      idRef.current = null;
      // An action runs its own handler right after; the close button and
      // the timer mean "not now".
      if (reason !== "action") callbacks.current.onDismiss(key);
    };
    const initialize = { label: phase === "failed" ? "Try again" : "Initialize Git", run: () => callbacks.current.onInitialize(key) };
    const dismiss = { label: "Dismiss", run: () => callbacks.current.onDismiss(key) };
    const input: ToastInput = phase === "initializing"
      ? { kind: "progress", title: `Initializing Git for ${projectName}…`, detail: workspacePath, actions: [], onClose }
      : phase === "failed"
        ? { kind: "error", title: `Git couldn’t be initialized for ${projectName}`, detail: error || "Git could not be initialized. The thread and its work are unchanged.", actions: [initialize, dismiss], durationMs: 0, onClose }
        : { kind: "warning", title: `Git isn’t initialized for ${projectName}`, detail: "Checkpoints can’t be used to revert changes here. Initializing Git turns them on from the next run; it can’t restore work already done.", actions: [initialize, dismiss], durationMs: CHECKPOINT_GIT_NOTICE_MS, onClose };
    if (idRef.current) {
      current = idRef.current;
      toast.update(current, input);
    } else {
      current = toast.show(input);
      idRef.current = current;
    }
  }, [error, key, phase, projectName, workspacePath]);

  // The notice went away on its own (Git appeared, the thread changed):
  // take the toast down without reporting a dismissal.
  useEffect(() => () => {
    const id = idRef.current;
    idRef.current = null;
    if (id) toast.dismiss(id);
  }, []);

  return null;
}

// Mounts the Hand off dialog for the thread on screen, whichever opener asked (the thread menu or
// About this thread). Once the engine has created the new attempt, it opens it.
import { selectThread } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { useSelector } from "../data/hooks.ts";
import { bumpThreads } from "../frame/clock.ts";
import { threadPath } from "../routes/nav.ts";
import { HandoffDialog } from "./HandoffDialog.tsx";
import { closeHandoff, pickedTarget, useHandoffOpen } from "./open.ts";

export function HandoffHost({ threadId }: { threadId: string }) {
  const open = useHandoffOpen() === threadId;
  const thread = useSelector((s) => selectThread(s, threadId));
  const navigate = useNavigate();
  if (!thread) return null;
  return (
    <HandoffDialog
      thread={thread}
      open={open}
      first={pickedTarget()}
      onClose={closeHandoff}
      onStarted={(id) => {
        closeHandoff();
        bumpThreads();
        void navigate(threadPath(thread.projectId, id));
      }}
    />
  );
}

/** Why this thread can't be handed off, or undefined when it can (the engine has the last word). */
export function handoffBlocked(thread: { state: string; lineage: { kind: string } }) {
  if (thread.lineage.kind === "child") return "A sub-agent can't be handed off";
  if (thread.state === "handedOff") return "Already handed off";
  if (thread.state === "archived") return "Archived threads can't be handed off";
  return undefined;
}

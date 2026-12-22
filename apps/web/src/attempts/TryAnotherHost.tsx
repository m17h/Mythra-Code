// Mounts Try another approach for the thread on screen, whichever opener asked, and opens the new
// attempt once the engine created it.
import { selectThread } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { useSelector } from "../data/hooks.ts";
import { bumpThreads } from "../frame/clock.ts";
import { threadPath } from "../routes/nav.ts";
import { closeTryAnother, useTryAnotherOpen } from "./open.ts";
import { TryAnotherDialog } from "./TryAnotherDialog.tsx";

export function TryAnotherHost({ threadId }: { threadId: string }) {
  const open = useTryAnotherOpen() === threadId;
  const thread = useSelector((s) => selectThread(s, threadId));
  const navigate = useNavigate();
  if (!thread) return null;
  return (
    <TryAnotherDialog
      thread={thread}
      open={open}
      onClose={closeTryAnother}
      onStarted={(id) => {
        closeTryAnother();
        bumpThreads();
        void navigate(threadPath(thread.projectId, id));
      }}
    />
  );
}

import type { ProjectId, ThreadId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { noteOpened } from "./agents/back.ts";
import { Composer } from "./composer/Composer.tsx";
import { useThread } from "./data/hooks.ts";
import { Requests } from "./Requests.tsx";
import { Timeline } from "./timeline/Timeline.tsx";
import { Button } from "./ui/Button.tsx";

// A sub-agent's thread opens in the main window, pushed over this one (feedback rule 20); Back
// returns focus to the record row it was opened from (agents/back.ts).
function useOpenAgent(projectId: ProjectId, threadId: ThreadId) {
  const navigate = useNavigate();
  return (agentId: string) => {
    noteOpened(agentId, "record");
    void navigate({
      to: "/projects/$projectId/threads/$threadId/agents/$agentId",
      params: { projectId, threadId, agentId },
    });
  };
}

export function Thread({ projectId, threadId }: { projectId: ProjectId; threadId: ThreadId }) {
  const { thread, status, deliveryUnknown } = useThread(threadId);
  const openAgent = useOpenAgent(projectId, threadId);
  const navigate = useNavigate();
  // The app reopens the last thread on screen; one the engine doesn't have (removed, or another
  // engine's) gets plain words and a way on, not an error code.
  if (status?.phase === "error" && status.reason === "NOT_FOUND")
    return (
      <div className="flex flex-col items-start gap-3">
        <p>This thread isn't here any more.</p>
        <Button size="sm" onClick={() => void navigate({ to: "/new" })}>
          Start a new thread
        </Button>
      </div>
    );
  if (status?.phase === "error" || status?.phase === "closed")
    return <p role="alert">This thread can't be opened right now ({status.reason}).</p>;
  if (!thread) return <p>Loading thread…</p>;
  if (thread.projectId !== projectId)
    return <p role="alert">This thread belongs to a different project.</p>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {status?.phase !== "live" && (
        <p role="status">Waiting for a fresh snapshot. Showing the last known state.</p>
      )}
      {deliveryUnknown && (
        <p role="alert">Delivery unknown. Check the previous turn before sending again.</p>
      )}
      <Timeline threadId={threadId} openThread={openAgent} />
      <Requests threadId={threadId} />
      <Composer threadId={threadId} />
    </div>
  );
}

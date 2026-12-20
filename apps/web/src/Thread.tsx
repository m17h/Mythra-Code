import type { ProjectId, ThreadId } from "@mythra/protocol";
import { Composer } from "./composer/Composer.tsx";
import { useThread } from "./data/hooks.ts";
import { Requests } from "./Requests.tsx";
import { Transcript } from "./Transcript.tsx";

export function Thread({ projectId, threadId }: { projectId: ProjectId; threadId: ThreadId }) {
  const { thread, status, deliveryUnknown } = useThread(threadId);
  if (status?.phase === "error" || status?.phase === "closed")
    return <p role="alert">Thread unavailable · {status.reason}</p>;
  if (!thread) return <p>Loading thread…</p>;
  if (thread.projectId !== projectId)
    return <p role="alert">This thread belongs to a different project.</p>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <h1>
        {thread.title} · {thread.activity === "waitingOnYou" ? "Waiting on you" : thread.activity}
      </h1>
      {status?.phase !== "live" && (
        <p role="status">Waiting for a fresh snapshot. Showing the last known state.</p>
      )}
      {deliveryUnknown && (
        <p role="alert">Delivery unknown. Check the previous turn before sending again.</p>
      )}
      <Transcript threadId={threadId} />
      <Requests threadId={threadId} />
      <Composer threadId={threadId} />
    </div>
  );
}

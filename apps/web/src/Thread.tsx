import type { ProjectId, ThreadId } from "@mythra/protocol";
import { Root as Label } from "@radix-ui/react-label";
import { useId } from "react";
import { useDraft } from "./data/draft.ts";
import { useThread } from "./data/hooks.ts";
import { Requests } from "./Requests.tsx";
import { Timeline } from "./timeline/Timeline.tsx";

function DraftEditor({ threadId }: { threadId: ThreadId }) {
  const field = useId();
  const draft = useDraft(threadId);
  return (
    <div className="grid gap-1">
      <div>
        <Label htmlFor={field}>Draft</Label>
        {draft.saving && <span> · Saving…</span>}
      </div>
      <textarea
        id={field}
        rows={3}
        value={draft.text}
        readOnly={!draft.canSave}
        onChange={(event) => draft.setText(event.target.value)}
      />
      {draft.error && (
        <div role="alert">
          Draft unsaved · {draft.error}
          <button type="button" disabled={!draft.canSave} onClick={() => draft.setText(draft.text)}>
            Save draft
          </button>
        </div>
      )}
    </div>
  );
}

// A sub-agent's thread opens in the main window (feedback rule 20). Until M2.7's router wiring
// passes its own opener, the hash route is the one way in that needs no router context here.
function openThread(projectId: ProjectId, threadId: string) {
  window.location.hash = `#/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}`;
}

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
      <Timeline threadId={threadId} openThread={(id) => openThread(projectId, id)} />
      <Requests threadId={threadId} />
      <DraftEditor threadId={threadId} />
    </div>
  );
}

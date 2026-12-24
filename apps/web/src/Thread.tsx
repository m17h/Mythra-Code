import type { ProjectId, ThreadId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { noteOpened } from "./agents/back.ts";
import { Composer } from "./composer/Composer.tsx";
import { useThread } from "./data/hooks.ts";
import { dropGlide, landGlide } from "./frame/glide.ts";
import { useStarting } from "./frame/settling.ts";
import { HeldCard } from "./held/HeldCard.tsx";
import { Requests } from "./Requests.tsx";
import { useLandLook } from "./receipt/useLand.ts";
import { reopenedOnGone } from "./routes/last.ts";
import { threadPath } from "./routes/nav.ts";
import styles from "./Thread.module.css";
import { Timeline } from "./timeline/Timeline.tsx";
import { Button } from "./ui/Button.tsx";

// A sub-agent's thread opens in the main window, pushed over this one (feedback rule 20); Back
// returns focus to the row or line it was opened from (agents/back.ts).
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

/**
 * The thread's own states (primitives.md › Empty, loading and error states): the conversation's
 * shape while it loads, never a line of text above the chat (feedback rule 18); one quiet card when
 * the engine can't show it. A stale snapshot needs no line of its own: the engine banner says the
 * engine is away, and the last known state stays readable.
 */
export function Thread({
  projectId,
  threadId,
  showAgents,
}: {
  projectId: ProjectId;
  threadId: ThreadId;
  /** Opens the Agents panel on the sub-agents a turn started. */
  showAgents?: ((turnId: string) => void) | undefined;
}) {
  const { thread, status } = useThread(threadId);
  const starting = useStarting();
  // Returning to a thread whose pull request is open looks at it again (Land), never on a timer.
  useLandLook(thread);
  const openAgent = useOpenAgent(projectId, threadId);
  const navigate = useNavigate();
  const startNew = (
    <Button size="sm" onClick={() => void navigate({ to: "/new" })}>
      Start a new thread
    </Button>
  );
  // The app reopens the last thread on screen; one the engine doesn't have (removed, or another
  // engine's) opens New thread instead. Reached any other way, it gets plain words and a way on.
  const gone = status?.phase === "error" && status.reason === "NOT_FOUND";
  useEffect(() => {
    if (gone && reopenedOnGone(`/projects/${projectId}/threads/${threadId}`))
      void navigate({ to: "/new", replace: true });
  }, [gone, projectId, threadId, navigate]);
  // Sent from New thread: its composer glides to where this one is, once this one is here.
  const view = useRef<HTMLDivElement>(null);
  // The agents panel knows threads this window hasn't opened, so a thread can be here before its
  // conversation is. Drawn empty first, all of it then slid in from the top (composerGlide.ts).
  const opening = status === undefined || status.phase === "opening";
  const shown = thread?.projectId === projectId && !starting && !opening;
  useLayoutEffect(() => {
    if (shown && view.current) landGlide(threadId, view.current);
  }, [shown, threadId]);
  useLayoutEffect(() => () => dropGlide(threadId), [threadId]);
  if (gone)
    return (
      <Problem title="This thread isn't here any more" action={startNew}>
        It may have been deleted, or it belongs to another engine.
      </Problem>
    );
  if (status?.phase === "error" || status?.phase === "closed")
    return (
      <Problem title="This thread can't be opened right now" detail={status.reason}>
        The engine couldn't load it.
      </Problem>
    );
  if (!thread || starting || opening) return <Loading />;
  if (thread.projectId !== projectId)
    return (
      <Problem
        title="This thread belongs to a different project"
        action={
          <Button size="sm" onClick={() => void navigate(threadPath(thread.projectId, threadId))}>
            Open it in its project
          </Button>
        }
      >
        The link pointed at another project.
      </Problem>
    );
  return (
    <div
      ref={view}
      className="flex h-full min-h-0 flex-col gap-3"
      data-composer-room=""
      data-composer-settled={status?.phase === "live" ? "" : undefined}
    >
      <Timeline threadId={threadId} openThread={openAgent} showAgents={showAgents} />
      <HeldCard threadId={threadId} />
      <Requests threadId={threadId} />
      <Composer threadId={threadId} />
    </div>
  );
}

/** The conversation's shape while the thread's snapshot arrives: a message, its run, a reply. */
function Loading() {
  return (
    <div className={styles.loading} role="status" aria-busy="true" aria-label="Loading the thread">
      <div className={styles.conversation}>
        <span className={styles.bubble} />
        <span className={`${styles.bar} ${styles.run}`} />
        <span className={`${styles.bar} ${styles.long}`} />
        <span className={`${styles.bar} ${styles.long}`} />
        <span className={`${styles.bar} ${styles.short}`} />
      </div>
      <span className={styles.composer} />
    </div>
  );
}

/** One quiet card: what happened in words, the exact detail in mono, and the action that helps. */
function Problem({
  title,
  detail,
  action,
  children,
}: {
  title: string;
  detail?: string | undefined;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.problem}>
      <p className={styles.problemTitle}>{title}</p>
      <p className={styles.problemText}>{children}</p>
      {detail && <p className={styles.problemDetail}>{detail}</p>}
      {action && <div className={styles.problemActions}>{action}</div>}
    </div>
  );
}

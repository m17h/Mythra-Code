import { ProjectId, ThreadId } from "@mythra/protocol";
import { useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { cameBack } from "../agents/back.ts";
import { Drawer } from "../frame/Drawer.tsx";
import { useFrame } from "../frame/state.tsx";
import { Thread } from "../Thread.tsx";
import { usePresence } from "../ui/presence.ts";
import { forwardMarginWheel } from "./marginWheel.ts";
import styles from "./ThreadPage.module.css";

/**
 * A thread, and a sub-agent's thread pushed over it (screens.md › A sub-agent's thread, with Back).
 * The thread stays mounted under the agent's view, hidden and inert, so popping back returns it at
 * the exact scroll position you left. Push: the thread slides 12 px left and clears; the agent's
 * view comes in from 24 px right, 72 ms later. Back is the mirror image.
 *
 * The drawer belongs to the thread (its checkout), so it stays put across the push.
 */
export function ThreadPage() {
  const params = useParams({ strict: false }) as {
    projectId: string;
    threadId: string;
    agentId?: string;
  };
  const frame = useFrame();
  const projectId = ProjectId.safeParse(params.projectId);
  const threadId = ThreadId.safeParse(params.threadId);
  const agentId = params.agentId ? ThreadId.safeParse(params.agentId) : undefined;
  const pushed = agentId?.success ? agentId.data : undefined;

  // Keep the last agent on screen while its view leaves.
  const [shownAgent, setShownAgent] = useState(pushed);
  if (pushed && pushed !== shownAgent) setShownAgent(pushed);
  const agentView = usePresence(pushed !== undefined, "dur-exit");

  // Back in the thread: focus returns to the row that opened the agent, which glows once.
  const was = useRef(pushed);
  useEffect(() => {
    const left = was.current;
    was.current = pushed;
    if (left && !pushed) cameBack(left);
  }, [pushed]);

  if (!projectId.success || !threadId.success) {
    return <p className={styles.notice}>This link doesn't point at a thread.</p>;
  }
  const drawerOpen = frame.drawer(threadId.data).open;
  return (
    <div className={styles.page}>
      <div className={styles.content} data-drawer={drawerOpen ? "open" : undefined}>
        <section
          className={styles.view}
          data-pushed={pushed ? "" : undefined}
          inert={pushed !== undefined}
          aria-hidden={pushed ? true : undefined}
          onWheel={marginWheel}
          data-flip={pushed ? undefined : "thread"}
          data-flip-x="center"
          data-flip-y="bottom"
        >
          <ThreadColumn projectId={projectId.data} threadId={threadId.data} />
        </section>
        {agentView.mounted && shownAgent && (
          <section
            key={shownAgent}
            className={`${styles.view} ${styles.agent}`}
            data-state={agentView.state}
            onWheel={marginWheel}
            data-flip={pushed ? "agent" : undefined}
            data-flip-x="center"
            data-flip-y="bottom"
          >
            <ThreadColumn projectId={projectId.data} threadId={shownAgent} />
          </section>
        )}
      </div>
      <Drawer threadId={threadId.data} />
    </div>
  );
}

const marginWheel = (e: React.WheelEvent<HTMLElement>) =>
  forwardMarginWheel(
    e.currentTarget,
    e.currentTarget.querySelector<HTMLElement>("[data-thread-column]"),
    e.nativeEvent,
  );

/** The conversation column, centred at --measure. The timeline inside it is M2.8's. */
function ThreadColumn({ projectId, threadId }: { projectId: ProjectId; threadId: ThreadId }) {
  const frame = useFrame();
  // All the agents, from the conversation's count of those it has no room for: focus goes with it.
  const showAgents = () => {
    if (frame.layout.agents === "hidden") frame.toggleAgents();
    frame.agentsEl.current
      ?.querySelector<HTMLElement>('[data-nav][tabindex="0"]')
      ?.focus({ preventScroll: true });
  };
  return (
    <div className={styles.column} data-thread-column="">
      <Thread key={threadId} projectId={projectId} threadId={threadId} showAgents={showAgents} />
    </div>
  );
}

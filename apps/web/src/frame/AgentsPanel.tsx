import { useParams } from "@tanstack/react-router";
import listStyles from "../agents/Agents.module.css";
import { AgentsList } from "../agents/AgentsList.tsx";
import { useAgentsTopic, useThreadAgents } from "../agents/data.ts";
import { totals } from "../agents/model.ts";
import styles from "./AgentsPanel.module.css";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { useFrame } from "./state.tsx";

/**
 * The Agents panel (rule 21; screens.md › The Agents panel): the one right-side panel, docked under
 * the toolbar, shown only when asked (its toolbar button, Ctrl+Shift+A), remembered across threads
 * and restarts, hidden on first run. Below ~800 px it lies over the conversation instead.
 *
 * One purpose: the sub-agents of the thread you're in (in a sub-agent, its thread's), for watching
 * and jumping, never for approving and never the accent. It stays mounted while hidden, so the
 * engine's `agents` topic keeps the toolbar's count live (agents/).
 */
export function AgentsPanel() {
  const frame = useFrame();
  const state = frame.layout.agents;
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  useAgentsTopic();
  const agents = useThreadAgents(threadId);
  const sum = totals(agents.active);
  return (
    <aside
      ref={frame.agentsEl}
      className={styles.panel}
      data-state={state}
      data-agents-panel=""
      aria-labelledby="agents-title"
      inert={state === "hidden"}
    >
      <div className={styles.head}>
        <h2 id="agents-title" className={styles.title}>
          Agents
        </h2>
        {sum && <span className={listStyles.totals}>{sum}</span>}
      </div>
      <div className={styles.body}>
        {/* A list per thread: opening another one is no change to this one, so nothing moves. */}
        <AgentsList
          key={threadId ?? ""}
          threadId={threadId}
          agents={agents}
          shown={state !== "hidden"}
          // Lying over the conversation, it would cover the thread just opened (layout.md).
          onOpen={() => state === "over" && frame.toggleAgents()}
        />
      </div>
      <ResizeHandle
        which="agentsW"
        label="Resize the Agents panel"
        target={() => frame.agentsEl.current}
        min="agents-min"
        max="agents-max"
      />
    </aside>
  );
}

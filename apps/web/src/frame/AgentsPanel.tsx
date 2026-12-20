import styles from "./AgentsPanel.module.css";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { useFrame } from "./state.tsx";

/**
 * The Agents panel (rule 21; screens.md › The Agents panel): the one right-side panel, docked under
 * the toolbar, shown only when asked (its toolbar button, Ctrl+Shift+A), remembered across threads
 * and restarts, hidden on first run. Below ~800 px it lies over the conversation instead.
 *
 * One purpose: every sub-agent at work, grouped by the thread that started it, for watching and
 * jumping, never for approving and never the accent. The groups and rows arrive with M3.12; until
 * then it shows its empty state.
 */
export function AgentsPanel() {
  const frame = useFrame();
  const state = frame.layout.agents;
  return (
    <aside
      ref={frame.agentsEl}
      className={styles.panel}
      data-state={state}
      aria-labelledby="agents-title"
      inert={state === "hidden"}
    >
      <div className={styles.head}>
        <h2 id="agents-title" className={styles.title}>
          Agents
        </h2>
      </div>
      <div className={styles.body}>
        <p className={styles.empty}>
          No agents are working. When a thread starts sub-agents, each one shows up here while it
          works. Click one to open its thread.
        </p>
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

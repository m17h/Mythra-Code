import { useRef } from "react";
import { IconButton } from "../ui/Button.tsx";
import { Tabs } from "../ui/Tabs.tsx";
import styles from "./Drawer.module.css";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { useFrame } from "./state.tsx";

/**
 * The Run and Terminal drawer (layout.md, screens.md): under the conversation, exactly as wide as
 * it, only when asked (Ctrl+J, the toolbar button). It takes height, never width; the conversation
 * rides up with it. Each thread remembers whether its drawer is open; the height is global.
 *
 * Its tabs and output arrive with Run (M2.13) and the terminal (M3.13); until then it shows the
 * idle Run tab's empty state.
 */
export function Drawer({ threadId }: { threadId: string }) {
  const frame = useFrame();
  const { open } = frame.drawer(threadId);
  const box = useRef<HTMLElement>(null);
  return (
    <section
      ref={box}
      className={styles.drawer}
      data-state={open ? "open" : "closed"}
      data-drawer={threadId}
      aria-label="Run and terminal"
      inert={!open}
    >
      <ResizeHandle
        which="drawerH"
        label="Resize the drawer"
        target={() => box.current}
        min="drawer-min"
        max={() => 0.7 * (box.current?.parentElement?.clientHeight ?? 0)}
      />
      <div className={styles.head}>
        <Tabs
          label="Run and terminal"
          idPrefix={`drawer-${threadId}`}
          items={[{ id: "run", label: "Run", icon: "play" }]}
          value="run"
          onChange={() => {}}
        />
        <span className={styles.spacer} />
        <IconButton
          icon="chevron-down"
          label="Hide Run and terminal"
          tip="Hide"
          kbd="Ctrl+J"
          size="sm"
          onClick={() => frame.toggleDrawer(threadId, false)}
        />
      </div>
      <div
        className={styles.body}
        role="tabpanel"
        id={`drawer-${threadId}-panel-run`}
        aria-labelledby={`drawer-${threadId}-tab-run`}
      >
        <p className={styles.empty}>Nothing is running in this checkout.</p>
      </div>
    </section>
  );
}

import { useRef } from "react";
import { DrawerContent } from "../drawer/DrawerContent.tsx";
import { IconButton } from "../ui/Button.tsx";
import styles from "./Drawer.module.css";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { useFrame } from "./state.tsx";

/**
 * The Run and Terminal drawer (layout.md, screens.md): under the conversation, exactly as wide as
 * it, only when asked (Ctrl+J, the toolbar button). It takes height, never width; the conversation
 * rides up with it. Each thread remembers whether its drawer is open; the height is global.
 *
 * Its tabs and their bodies (Run's output, the terminals) are src/drawer/'s (M2.13, M3.13).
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
      <DrawerContent
        key={threadId}
        threadId={threadId}
        hide={
          <IconButton
            icon="chevron-down"
            label="Hide Run and terminal"
            tip="Hide"
            kbd="Ctrl+J"
            size="sm"
            onClick={() => frame.toggleDrawer(threadId, false)}
          />
        }
      />
    </section>
  );
}

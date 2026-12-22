import type { MouseEvent } from "react";

/** For a control whose text can be selected: the click that ends a drag over it isn't a press. */
export const unlessSelecting = (press: () => void) => (e: MouseEvent) => {
  const s = e.detail > 0 ? document.getSelection() : null; // 0: the keyboard's
  if (!s || s.isCollapsed || !s.containsNode(e.currentTarget, true)) press();
};

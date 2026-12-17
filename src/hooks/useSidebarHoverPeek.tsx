import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { hasModalLayer } from "./useModalFocus";

const OPEN_DELAY = 250;
const CLOSE_DELAY = 300;

/** Something opened from the floating sidebar (a row menu, a rename field's popover) keeps it up. */
function peekInUse(): boolean {
  const sidebar = document.querySelector<HTMLElement>(".sidebar.peek-hover");
  if (!sidebar) return false;
  return sidebar.matches(":hover")
    || Boolean(sidebar.querySelector("[aria-expanded='true']"))
    || Boolean(document.querySelector("[role='menu']"));
}

/**
 * 01 P19: resting a mouse pointer in the left 8px of the window for 250ms
 * floats the hidden (or tucked) sidebar in over the chat: same width, a
 * drawer shadow, no scrim, nothing behind it made inert. It goes away 300ms
 * after the pointer leaves it, on Escape, or when a thread opens (App clears
 * the peek on navigation). Touch and pen never trigger it.
 */
export function useSidebarHoverPeek({ enabled, peeking, hovering, open, close }: {
  /** The sidebar is hidden or tucked and nothing modal is up. */
  enabled: boolean;
  /** Any peek is showing (hover or the modal one from the toggle). */
  peeking: boolean;
  /** The hover peek is showing. */
  hovering: boolean;
  open: () => void;
  close: () => void;
}): { edge: ReactNode; sidebarProps: { onPointerEnter?: () => void; onPointerLeave?: () => void } } {
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const actions = useRef({ open, close });
  actions.current = { open, close };

  const clearTimers = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  };
  useEffect(() => clearTimers, []);
  useEffect(() => { if (!enabled || !hovering) window.clearTimeout(closeTimer.current); }, [enabled, hovering]);
  useEffect(() => { if (!enabled || peeking) window.clearTimeout(openTimer.current); }, [enabled, peeking]);
  useEffect(() => { if (!enabled && hovering) actions.current.close(); }, [enabled, hovering]);

  useEffect(() => {
    if (!hovering) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasModalLayer()) return;
      // An open row menu takes Escape first.
      if (document.querySelector("[role='menu'], .sidebar.peek-hover [aria-expanded='true']")) return;
      event.preventDefault();
      event.stopPropagation();
      actions.current.close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [hovering]);

  const scheduleClose = () => {
    window.clearTimeout(closeTimer.current);
    const check = () => {
      if (peekInUse()) closeTimer.current = window.setTimeout(check, CLOSE_DELAY);
      else actions.current.close();
    };
    closeTimer.current = window.setTimeout(check, CLOSE_DELAY);
  };

  const onEdgeEnter = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse" || document.body.hasAttribute("data-pane-resizing")) return;
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => actions.current.open(), OPEN_DELAY);
  };
  const onEdgeLeave = () => window.clearTimeout(openTimer.current);

  return {
    edge: enabled && !peeking
      ? <div className="sidebar-peek-edge" aria-hidden="true" onPointerEnter={onEdgeEnter} onPointerLeave={onEdgeLeave} />
      : null,
    sidebarProps: hovering
      ? { onPointerEnter: () => window.clearTimeout(closeTimer.current), onPointerLeave: scheduleClose }
      : {},
  };
}

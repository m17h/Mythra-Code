import { useEffect, useRef, useState } from "react";
import { type DurationToken, readNumber } from "../theme/tokens.ts";

/**
 * Keeps a surface mounted long enough to play its exit. `open` drives it; the result says whether
 * to render and which phase the CSS should play (`data-state="open" | "closed"`). Reopening during
 * the exit cancels it at once, so the surface is interruptible and nothing waits on an animation.
 */
export function usePresence(open: boolean, exit: DurationToken = "dur-exit") {
  const [mounted, setMounted] = useState(open);
  const timer = useRef(0);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (open) setMounted(true);
    else if (mounted) {
      timer.current = window.setTimeout(() => setMounted(false), readNumber(exit));
    }
    return () => window.clearTimeout(timer.current);
  }, [open, mounted, exit]);
  return { mounted: open || mounted, state: open ? ("open" as const) : ("closed" as const) };
}

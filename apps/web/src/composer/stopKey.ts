import { type RefObject, useEffect } from "react";

/**
 * Ctrl+. and the palette's Stop (keyboard.md › Global): stop the agent of the thread on screen. A
 * thread stays mounted under a sub-agent pushed over it (routes/ThreadPage.tsx), so two composers
 * can be mounted at once; only the one that isn't under the pushed view answers, which makes it the
 * sub-agent's only, never its thread's too (stopping the thread would stop all its agents).
 */
interface Stopper {
  field: RefObject<HTMLElement | null>;
  stop: RefObject<(() => unknown) | undefined>;
}

const stoppers = new Set<Stopper>();

function onScreen({ field }: Stopper): boolean {
  const el = field.current;
  return !!el?.isConnected && !el.closest("[data-pushed]");
}

/** Stops the agent of the thread on screen. False when nothing on screen can be stopped. */
export function stopOnScreen(): boolean {
  for (const s of stoppers) {
    const stop = s.stop.current;
    if (stop && onScreen(s)) {
      void stop();
      return true;
    }
  }
  return false;
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "." || !(event.ctrlKey || event.metaKey) || event.repeat) return;
  event.preventDefault();
  stopOnScreen();
}

/** A thread's composer offers its Stop while mounted; `stop` is unset while it can't stop. */
export function useStopKey(
  field: RefObject<HTMLElement | null>,
  stop: RefObject<(() => unknown) | undefined>,
) {
  useEffect(() => {
    const s = { field, stop };
    if (!stoppers.size) window.addEventListener("keydown", onKey);
    stoppers.add(s);
    return () => {
      stoppers.delete(s);
      if (!stoppers.size) window.removeEventListener("keydown", onKey);
    };
  }, [field, stop]);
}

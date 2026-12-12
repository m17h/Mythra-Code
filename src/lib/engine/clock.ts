import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// Share one wake-up source between services. Their durable deadlines, not the
// number of ticks, determine what is due after sleep or an event-loop stall.
const subscribers = new Set<() => void>();
let disconnect: (() => void) | undefined;

function connect() {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let fallback: ReturnType<typeof setInterval> | undefined;
  const wake = () => {
    if (disposed) return;
    for (const tick of [...subscribers]) {
      try { tick(); } catch (error) { console.error("Engine clock subscriber failed", error); }
    }
  };
  const useFallback = () => {
    if (!disposed) fallback = setInterval(wake, 30_000);
  };
  if (isTauri()) {
    void listen("mythra://engine-tick", wake).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }, useFallback);
  } else useFallback();
  const visible = () => { if (!document.hidden) wake(); };
  globalThis.addEventListener?.("focus", wake);
  globalThis.document?.addEventListener("visibilitychange", visible);
  return () => {
    disposed = true;
    unlisten?.();
    clearInterval(fallback);
    globalThis.removeEventListener?.("focus", wake);
    globalThis.document?.removeEventListener("visibilitychange", visible);
  };
}

export function subscribeEngineClock(tick: () => void): () => void {
  const subscriber = () => tick();
  subscribers.add(subscriber);
  disconnect ??= connect();
  return () => {
    if (!subscribers.delete(subscriber) || subscribers.size) return;
    disconnect?.();
    disconnect = undefined;
  };
}

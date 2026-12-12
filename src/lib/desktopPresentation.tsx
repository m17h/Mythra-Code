import { StrictMode, useEffect, useSyncExternalStore, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { failStartup, hasStartupFailed, markStartupReady } from "./startup";

type Surface = () => ReactElement;
export type DesktopPresentation = ReturnType<typeof createDesktopPresentation>;

/** A disposable local view. It has no authority to start/stop the engine,
 * register native listeners or rehydrate a second copy of application state.
 * Keep only the latest committed view while a client is absent or failed. */
export function createDesktopPresentation(container: HTMLElement) {
  const readers = new Set<() => void>();
  const observers = new Set<() => void>();
  let surface: Surface | undefined;
  let client: Root | undefined;
  let generation = 0;
  let available = false;
  let committed = false;
  let failed = false;
  let replacing = false;
  let releaseBackground: (() => void) | undefined;

  function subscribe(set: Set<() => void>, callback: () => void) {
    set.add(callback);
    return () => { set.delete(callback); };
  }
  function setAvailable(next: boolean) {
    if (available === next) return;
    available = next;
    for (const listener of [...observers]) listener();
  }
  const subscribeSurface = (listener: () => void) => subscribe(readers, listener);
  const read = () => surface;

  function SurfaceReader({ epoch }: { epoch: number }) {
    const render = useSyncExternalStore(subscribeSurface, read);
    const ready = Boolean(render);
    useEffect(() => {
      if (!ready) return;
      let live = true;
      // A sibling's effect can fail during this flush. Never acknowledge a
      // failed first mount or a client that has already been replaced.
      queueMicrotask(() => {
        if (!live || generation !== epoch || failed || hasStartupFailed()) return;
        setAvailable(true);
        if (!committed) {
          committed = true;
          markStartupReady();
        }
      });
      return () => { live = false; };
    }, [ready, epoch]);
    return render?.() ?? null;
  }

  function connect() {
    if (client || failed || hasStartupFailed()) return;
    const epoch = ++generation;
    client = createRoot(container);
    client.render(
      <StrictMode>
        <ErrorBoundary label="workspace" onError={() => {
          if (generation !== epoch) return;
          setAvailable(false);
          if (!committed) failStartup("render");
        }} onRetry={() => { if (generation === epoch) reload(); }}>
          <SurfaceReader epoch={epoch} />
        </ErrorBoundary>
      </StrictMode>,
    );
  }

  function detach() {
    ++generation;
    setAvailable(false);
    const previous = client;
    client = undefined;
    previous?.unmount();
  }

  /** Deliberate background mode drops the client tree. A normal Close
   * retains open editors. Arm the way back *before* asking native to hide. */
  async function background(canLeave: () => boolean) {
    if (!client || replacing || failed || !available) return;
    replacing = true;
    let shown = false;
    const reveal = () => {
      if (shown || failed) return;
      shown = true;
      releaseBackground?.();
      connect();
    };
    try {
      const stop = await listen("mythra://show-workspace", reveal);
      if (shown || failed || !canLeave()) { stop(); return; }
      const resume = document.createElement("button");
      resume.type = "button";
      resume.className = "secondary-button";
      resume.textContent = "Show workspace";
      resume.onclick = reveal;
      releaseBackground = () => {
        shown = true;
        releaseBackground = undefined;
        window.removeEventListener("focus", reveal);
        resume.remove();
        stop();
      };
      window.addEventListener("focus", reveal);
      await invoke("tray_background");
      // A simultaneous Show or preference change wins. If a phone session
      // or dialog opened in the meantime, keep the hidden client mounted.
      if (shown || failed || !canLeave()) { releaseBackground?.(); return; }
      detach();
      // An OS restore can bypass both the menu and window focus events.
      container.append(resume);
    } catch (reason) {
      releaseBackground?.();
      connect();
      throw reason;
    } finally {
      replacing = false;
    }
  }

  function reload() {
    if (!client || replacing || failed) return;
    replacing = true;
    // A retry can originate in the failing tree itself. Let the current
    // commit finish before releasing its subscriptions, editors and portals.
    queueMicrotask(() => {
      replacing = false;
      if (failed) return;
      detach();
      connect();
    });
  }

  return {
    connect, reload, background,
    publish(next: Surface) {
      if (failed) return;
      surface = next;
      for (const listener of [...readers]) listener();
    },
    unavailable: () => !available,
    subscribeAvailability: (listener: () => void) => subscribe(observers, listener),
    coordinatorFailed() {
      failed = true;
      releaseBackground?.();
      surface = undefined;
      ++generation;
      setAvailable(false);
      if (!committed) failStartup("render");
      // No controls may remain attached to a retired execution owner.
      client ??= createRoot(container);
      client.render(<div role="alert" className="view-error">The workspace stopped responding. Reopen Mythra Code to reconnect.</div>);
    },
  };
}

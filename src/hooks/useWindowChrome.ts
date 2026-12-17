import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { isMacPlatform } from "../lib/platform";

/**
 * The window's own title row (01 P2).
 *
 * On macOS the app window uses Tauri's overlay title bar (tauri.conf.json:
 * `titleBarStyle: "Overlay"`, `hiddenTitle`, `trafficLightPosition`), so the
 * traffic lights sit inside the 48px title row the panes draw. This marks the
 * document with `data-titlebar="overlay"`, which gives the title row its
 * `--traffic-inset` (chrome.css), and with `data-fullscreen` while the window
 * is full screen, where the lights are gone and the inset drops to 0.
 *
 * Windows keeps native decorations; the browser build and the theme preview
 * window have no title bar of their own. Neither gets the attribute.
 *
 * Returns true when the overlay title bar is in use.
 */
export function overlayTitleBar(): boolean {
  try {
    return isTauri() && isMacPlatform();
  } catch {
    return false;
  }
}

export function useWindowChrome(): boolean {
  const [overlay] = useState(overlayTitleBar);

  useEffect(() => {
    if (!overlay) return;
    const root = document.documentElement;
    root.setAttribute("data-titlebar", "overlay");
    let disposed = false;
    let unlisten: (() => void) | undefined;
    // The window API is loaded on demand so the browser build and tests never
    // touch it. isFullscreen needs core:window:allow-is-fullscreen (in
    // core:default); dragging the title row needs allow-start-dragging.
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      if (disposed) return;
      const appWindow = getCurrentWindow();
      const sync = async () => {
        try {
          const fullscreen = await appWindow.isFullscreen();
          if (disposed) return;
          if (fullscreen) root.setAttribute("data-fullscreen", "");
          else root.removeAttribute("data-fullscreen");
        } catch {
          // A failed read keeps the last known inset; the next resize retries.
        }
      };
      await sync();
      const stop = await appWindow.onResized(() => { void sync(); });
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      root.removeAttribute("data-titlebar");
      root.removeAttribute("data-fullscreen");
    };
  }, [overlay]);

  return overlay;
}

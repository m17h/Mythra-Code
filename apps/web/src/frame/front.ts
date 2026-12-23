// Whether the user has the window in front of them, for what should wait until it's seen.
import { isTauri } from "@tauri-apps/api/core";
import { onWindowState, windowState } from "./chrome.ts";

export interface Front {
  /** False while another window is in front, or this one is hidden. */
  now(): boolean;
  stop(): void;
}

/** In the desktop app only the shell knows: WebView2 calls a minimized window visible, and one that
 *  opened behind another program focused. A browser gets both right. */
function inFront(): boolean {
  // quirk: PLATFORM-048
  const active = isTauri() ? windowState().inFront : document.hasFocus();
  return active && document.visibilityState === "visible";
}

export function followFront(onChange: () => void): Front {
  let front = inFront();
  const check = () => {
    const now = inFront();
    if (now === front) return;
    front = now;
    onChange();
  };
  // A press or a key only reaches a window that's in front, whatever the shell last heard: what waits
  // for the user, and can't be skipped, must never be left waiting with them there.
  const here = () => {
    if (front) return;
    front = true;
    onChange();
  };
  const forget = onWindowState(check);
  window.addEventListener("pointerdown", here, true);
  window.addEventListener("keydown", here, true);
  window.addEventListener("focus", check);
  window.addEventListener("blur", check);
  document.addEventListener("visibilitychange", check);
  return {
    now: () => front,
    stop() {
      forget();
      window.removeEventListener("pointerdown", here, true);
      window.removeEventListener("keydown", here, true);
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
      document.removeEventListener("visibilitychange", check);
    },
  };
}

// Whether the user has the window in front of them, for what should wait until it's seen.
import { isTauri } from "@tauri-apps/api/core";
import { onWindowState, windowState } from "./chrome.ts";

export interface Front {
  /** Since when, as an event's `timeStamp`; null while another window is in front, or this one is hidden. */
  since(): number | null;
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
  // In front from before anyone asked.
  let since = inFront() ? Number.NEGATIVE_INFINITY : null;
  const check = () => {
    const now = inFront();
    if (now === (since !== null)) return;
    since = now ? performance.now() : null;
    onChange();
  };
  const forget = onWindowState(check);
  window.addEventListener("focus", check);
  window.addEventListener("blur", check);
  document.addEventListener("visibilitychange", check);
  return {
    since: () => since,
    stop() {
      forget();
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
      document.removeEventListener("visibilitychange", check);
    },
  };
}

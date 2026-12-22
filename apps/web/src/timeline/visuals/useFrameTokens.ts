// Mythra's tokens for a page to use, following Settings › Appearance (theme, accent, sizes; the mode is in
// the values themselves).
import { useSyncExternalStore } from "react";
import { frameTokens } from "../../visuals/index.ts";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  const attributeFilter = ["data-theme", "data-accent", "data-density", "data-text-size", "style"];
  observer.observe(document.documentElement, { attributes: true, attributeFilter });
  return () => observer.disconnect();
}

export const useFrameTokens = () => useSyncExternalStore(subscribe, frameTokens);

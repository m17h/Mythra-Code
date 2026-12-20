// The mode on screen ("light" | "dark"), for frames that must be built for one. Follows the
// appearance attribute on <html> and, in System mode, the OS.
import { useSyncExternalStore } from "react";
import { resolvedMode } from "../../theme/appearance.ts";

function subscribe(onChange: () => void) {
  const query = matchMedia("(prefers-color-scheme: dark)");
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  query.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    query.removeEventListener("change", onChange);
  };
}

export function useColorMode(): "light" | "dark" {
  return useSyncExternalStore(subscribe, () => resolvedMode());
}

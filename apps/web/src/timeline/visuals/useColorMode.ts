// The mode on screen ("light" | "dark"), for frames that must be built for one. Follows the
// appearance attribute on <html>.
import { useSyncExternalStore } from "react";
import { resolvedMode } from "../../theme/appearance.ts";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  return () => observer.disconnect();
}

export function useColorMode(): "light" | "dark" {
  return useSyncExternalStore(subscribe, () => resolvedMode());
}

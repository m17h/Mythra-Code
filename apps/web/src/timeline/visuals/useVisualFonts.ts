// The fonts visuals are drawn in: the user's Chat font (the interface font until it has one of its
// own) and Code font. Follows Settings › Appearance.
import { useSyncExternalStore } from "react";
import { getAppearance, subscribeAppearance } from "../../theme/persist.ts";

export function useVisualFonts() {
  const { uiFont, chatFont, codeFont } = useSyncExternalStore(subscribeAppearance, getAppearance);
  return { chat: chatFont === "interface" ? uiFont : chatFont, code: codeFont };
}

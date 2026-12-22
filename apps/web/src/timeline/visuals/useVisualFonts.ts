// The fonts visuals are drawn in: the user's Chat font (the interface font until it has one of its
// own) and Code font. The hook follows Settings › Appearance.
import { useSyncExternalStore } from "react";
import { getAppearance, subscribeAppearance } from "../../theme/persist.ts";

export function visualFonts({ uiFont, chatFont, codeFont } = getAppearance()) {
  return { chat: chatFont === "interface" ? uiFont : chatFont, code: codeFont };
}

export const useVisualFonts = () =>
  visualFonts(useSyncExternalStore(subscribeAppearance, getAppearance));

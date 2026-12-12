import { useLayoutEffect } from "react";
import type { CursorEventContext } from "../lib/cursorEvents";
import { desktopSession } from "./desktopSession";

export function useCursorEvents(context: CursorEventContext) {
  useLayoutEffect(() => desktopSession.updateCursor(context));
}

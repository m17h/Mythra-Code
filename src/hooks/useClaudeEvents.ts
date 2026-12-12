import { useLayoutEffect } from "react";
import type { ClaudeEventContext } from "../lib/claudeEvents";
import { desktopSession } from "./desktopSession";

export function useClaudeEvents(context: ClaudeEventContext) {
  useLayoutEffect(() => desktopSession.updateClaude(context));
  return desktopSession.deliverClaude;
}

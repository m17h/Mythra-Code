import { useLayoutEffect } from "react";
import type { ThreadHealthContext } from "../lib/engine/threadHealth";
import { desktopSession } from "./desktopSession";

export { latestCodexTurn, terminalTurnStatus, THREAD_HEALTH_INTERVAL_MS, THREAD_HEALTH_STALE_MS } from "../lib/engine/threadHealth";
export type { ThreadHealthContext } from "../lib/engine/threadHealth";

export function useThreadHealth(context: ThreadHealthContext): void {
  useLayoutEffect(() => desktopSession.updateHealth(context));
}

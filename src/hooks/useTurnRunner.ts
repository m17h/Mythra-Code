import { useLayoutEffect, useSyncExternalStore } from "react";
import type { TurnRunnerContext } from "../lib/engine/turnRunner";
import { desktopSession } from "./desktopSession";

export type { ParentResumeRequest, TurnRunnerContext } from "../lib/engine/turnRunner";

const { runner } = desktopSession;
export const forgetQueuedDeliveries = runner.forgetQueuedDeliveries;

export function useTurnRunner(context: TurnRunnerContext) {
  useLayoutEffect(() => runner.update(context));
  const snapshot = useSyncExternalStore(runner.subscribe, runner.getSnapshot, runner.getSnapshot);
  return { ...runner.commands, ...snapshot };
}

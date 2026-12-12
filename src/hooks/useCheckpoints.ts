import { useLayoutEffect, useSyncExternalStore } from "react";
import type { CheckpointsContext } from "../lib/engine/checkpoints";
import { desktopSession } from "./desktopSession";

export type { CheckpointsContext } from "../lib/engine/checkpoints";

export function useCheckpoints(context: CheckpointsContext) {
  const engine = desktopSession.checkpoints;
  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  useLayoutEffect(() => engine.update(context));
  return { ...state, ...engine.commands };
}

import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { ChildAgentContext } from "../lib/engine/childAgents";
import { desktopSession } from "./desktopSession";

export * from "../lib/engine/childAgents";

const { children } = desktopSession;

export function useChildAgents(context: ChildAgentContext) {
  const view = useRef(context);
  view.current = context;
  const commands = useMemo(() => children.commands(() => view.current), []);
  const managedSubagentV2LockRevision = useSyncExternalStore(children.subscribeLocks, children.lockRevision);
  useLayoutEffect(() => children.update(context));
  return { ...commands, managedSubagentV2LockRevision };
}

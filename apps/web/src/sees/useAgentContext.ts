// `thread.agentContext` (a query: side-effect free, safe to retry). Read when the panel opens, again
// whenever the thread's session can have changed (its active turn or binding changed in the engine's
// own snapshot), and on demand after the user changed something. Never on a timer.
import { selectConnection } from "@mythra/client";
import type { AgentContext, ThreadId } from "@mythra/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient, useSelector, useThread } from "../data/hooks.ts";

export type AgentContextState =
  | { status: "loading" }
  | { status: "ready"; context: AgentContext }
  | { status: "error"; message: string };

export function useAgentContext(threadId: ThreadId, open: boolean) {
  const client = useClient();
  const ready = useSelector(selectConnection).phase === "ready";
  const { thread } = useThread(threadId);
  // What can open a new session: a turn starting, a binding change. The engine reports both.
  const signal = thread
    ? `${thread.activeTurnId ?? ""}|${thread.providerSession?.runtimeGeneration ?? 0}|${thread.rev}`
    : "";
  const [state, setState] = useState<AgentContextState>({ status: "loading" });
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const context = (await client.call("thread.agentContext", { threadId })) as AgentContext;
      if (mine === seq.current) setState({ status: "ready", context });
    } catch (err) {
      if (mine === seq.current) {
        setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      }
    }
  }, [client, threadId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `signal` is the re-read trigger
  useEffect(() => {
    if (open && ready) void reload();
  }, [open, ready, reload, signal]);

  return { state, reload };
}

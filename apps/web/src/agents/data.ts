// The Agents panel's data: the engine's `agents` topic (every sub-agent across all threads, M3.12)
// and the viewed thread's own items, the requests their parents answered (`child.requests`), and the few words on what each is doing.
import {
  type ClientState,
  type EntityOf,
  type MythraClient,
  selectConnection,
  selectThread,
  selectThreadItems,
  selectTopic,
} from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";
import {
  AGENT_GLYPH,
  agentNow,
  agentState,
  type Child,
  isActive,
  isNative,
  type Native,
  type ThreadAgents,
  threadAgents,
} from "./model.ts";

type Thread = EntityOf<"thread">;
type Request = EntityOf<"request">;

/**
 * Holds the `agents` topic open for the window's life (the frame mounts the panel, hidden or not):
 * the sidebar's nested rows and the palette cover threads this window never opened.
 */
export function useAgentsTopic() {
  const client = useClient();
  useEffect(() => client.subscribe("agents").unsubscribe, [client]);
  return useSelector((s) => selectTopic(s, "agents"));
}

const children = (s: ClientState) => s.entities.childTask;

const NO_NATIVES: readonly Native[] = [];

/** The provider's own sub-agents in a thread this window holds; the same list until one changes. */
function useNatives(threadId: string | undefined): readonly Native[] {
  const last = useRef(NO_NATIVES);
  return useSelector((s) => {
    const next = threadId ? selectThreadItems(s, threadId).items.filter(isNative) : NO_NATIVES;
    const was = last.current;
    if (next.length !== was.length || next.some((n, i) => n !== was[i])) last.current = next;
    return last.current;
  });
}

/** A thread's own sub-agents, for the panel, its count and the palette. */
export function useThreadAgents(threadId: string | undefined): ThreadAgents {
  const table = useSelector(children);
  const natives = useNatives(threadId);
  const busy = useSelector((s) => {
    const thread = threadId ? selectThread(s, threadId) : undefined;
    return thread !== undefined && thread.activity !== "idle";
  });
  return useMemo(
    () => threadAgents(threadId, table.values(), natives, busy),
    [table, natives, busy, threadId],
  );
}

/** The same with the last ones to finish, also once the thread is done with them. */
export function useLatestAgents(threadId: string): ThreadAgents {
  const table = useSelector(children);
  const natives = useNatives(threadId);
  return useMemo(
    () => threadAgents(threadId, table.values(), natives, true),
    [table, natives, threadId],
  );
}

/** How many of the thread's sub-agents are working, waiting or queued (the toolbar's count). */
export function useAgentsAtWork(threadId: string | undefined): number {
  return useThreadAgents(threadId).active.length;
}

/** Whether what this window knows of a thread's sub-agents is all there is, not still loading. */
export function useAgentsLoaded(threadId: string | undefined): boolean {
  return useSelector((s) => {
    const thread = threadId ? selectTopic(s, `thread:${threadId}`) : undefined;
    return selectTopic(s, "agents")?.phase === "live" && (!thread || thread.phase === "live");
  });
}

/** The state glyph of the sub-agent whose thread this is (the sidebar's nested row). */
export function useAgentGlyph(childThreadId: string | undefined): GlyphKind | null {
  return useSelector((s) => {
    if (!childThreadId) return null;
    let latest: Child | undefined;
    for (const c of s.entities.childTask.values()) {
      if (c.childThreadId === childThreadId && (!latest || c.createdAt > latest.createdAt))
        latest = c;
    }
    return latest ? AGENT_GLYPH[agentState(latest)] : null;
  });
}

/** Every sub-agent at work, in any thread, the newest first (the palette finds them by typing). */
export function useAllAtWork(): readonly { child: Child; parent: Thread | undefined }[] {
  const table = useSelector(children);
  const threads = useSelector((s) => s.entities.thread);
  return useMemo(
    () =>
      [...table.values()]
        .filter((c) => isActive(agentState(c)))
        .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
        .map((child) => ({ child, parent: threads.get(child.parentThreadId) })),
    [table, threads],
  );
}

/** Who runs a thread's own sub-agents that Mythra didn't start: its provider, by product name. */
export function useRunBy(threadId: string) {
  const id = useSelector((s) => selectThread(s, threadId)?.binding.provider);
  const known = useSelector((s) => (id ? s.entities.provider.get(String(id)) : undefined));
  return {
    provider: known ?? (id ? { id } : undefined),
    name: known?.displayName ?? "The provider",
  };
}

/** A thread's agent by its model's label ("Opus 5.5"), as the composer names it. */
export function useAgentNames(threads: readonly (Thread | undefined)[]): (t?: Thread) => string {
  const providers = [...new Set(threads.flatMap((t) => (t ? [String(t.binding.provider)] : [])))];
  const models = useModels(providers.sort());
  return (t) =>
    t ? agentName(models.get(String(t.binding.provider)), t.binding.model) : "its thread";
}

/**
 * What an agent is doing now. While it works and `watch` is on (its row is on screen), this window
 * holds its thread so the current step is live; otherwise a state word.
 */
export function useAgentNow(child: Child, parentAgent: string, watch: boolean): string {
  const client = useClient();
  const working = child.status === "running";
  const threadId = child.childThreadId as ThreadId;
  useEffect(() => {
    if (!watch || !working) return;
    return client.subscribe("thread", { threadId }).unsubscribe;
  }, [client, threadId, watch, working]);
  const items = useSelector((s) => (working ? selectThreadItems(s, threadId).items : undefined));
  return agentNow(child, parentAgent, items);
}

/** One `child.requests` call per thread and version, shared by every row that asks. */
const routedCalls = new WeakMap<object, Map<string, Promise<readonly Request[]>>>();

function readRouted(client: MythraClient, threadId: string, key: string) {
  let calls = routedCalls.get(client);
  if (!calls) {
    calls = new Map();
    routedCalls.set(client, calls);
  }
  let call = calls.get(key);
  if (!call) {
    for (const k of calls.keys()) if (k.startsWith(`${threadId}|`)) calls.delete(k);
    call = client.call("child.requests", { threadId: threadId as ThreadId }).then(
      (r) => (Array.isArray(r?.requests) ? (r.requests as Request[]) : []),
      () => {
        calls?.delete(key);
        return []; // an older engine without the query: the live entities still count
      },
    );
    calls.set(key, call);
  }
  return call;
}

/**
 * Requests routed to a parent agent (decisions/0006): for a parent, the ones its agents sent it;
 * for a sub-agent, the ones it sent. Read with `child.requests` (closed ones aren't in a thread
 * snapshot) and read again when `version` moves (a task's revision moves when a request is
 * answered); live entities in the store win over what the query returned.
 */
export function useRoutedRequests(threadId: string, version: string): readonly Request[] {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const [fetched, setFetched] = useState<readonly Request[]>();
  const key = `${threadId}|${version}`;
  useEffect(() => {
    if (connection.phase !== "ready") return;
    let live = true;
    void readRouted(client, threadId, key).then((list) => {
      if (live) setFetched(list);
    });
    return () => {
      live = false;
    };
  }, [client, connection, threadId, key]);
  const store = useSelector((s) => s.entities.request);
  return useMemo(() => {
    const out = new Map<string, Request>();
    for (const r of fetched ?? []) {
      if (r.routedTo?.parentThreadId === threadId || r.threadId === threadId) out.set(r.id, r);
    }
    for (const r of store.values()) {
      if (!r.routedTo) continue;
      const mine = r.routedTo.parentThreadId === threadId || r.threadId === threadId;
      const known = out.get(r.id);
      if (mine && (!known || r.rev >= known.rev)) out.set(r.id, r);
    }
    return [...out.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }, [fetched, store, threadId]);
}

export interface Answered {
  request: Request;
  allowed: boolean;
  /** Who answered: the parent agent, or the engine when nobody could (fail closed). */
  byEngine: boolean;
}

/** The routed requests that got an answer, each allowed or denied. */
export function answered(requests: readonly Request[]): Answered[] {
  const out: Answered[] = [];
  for (const r of requests) {
    const a = r.claim?.answer;
    if (!a) continue;
    let allowed = true;
    if (a.kind === "approval") {
      allowed = r.options.find((o) => o.id === a.optionId)?.kind !== "deny";
    } else if ("approve" in a) allowed = a.approve !== false;
    out.push({ request: r, allowed, byEngine: !String(r.claim?.by ?? "").startsWith("agent:") });
  }
  return out;
}

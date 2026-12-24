// What the Agents panel, its toolbar count and the agents records show about sub-agents, as pure
// functions of what the engine reported (child tasks, threads, items). Nothing here reads a clock to
// decide a state (AGENTS.md: the UI never infers state from timers).
import type { EntityOf } from "@mythra/client";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

export type Child = EntityOf<"childTask">;
type Item = EntityOf<"item">;

/** The five words the design uses for a sub-agent's state, plus failed. */
export type AgentState = "working" | "waiting" | "queued" | "done" | "stopped" | "failed";

const STATE: Record<string, AgentState> = {
  starting: "working",
  running: "working",
  waitingChildren: "working",
  // Blocked on a request it sent its parent agent (decisions/0006): waiting, never "needs you".
  blocked: "waiting",
  queued: "queued",
  awaitingLaunchApproval: "queued",
  completed: "done",
  cancelled: "stopped",
  interrupted: "stopped",
  launchDenied: "stopped",
  failed: "failed",
};

const STATE_ORDER: readonly AgentState[] = [
  "working",
  "waiting",
  "queued",
  "done",
  "stopped",
  "failed",
];

export const agentState = (c: Pick<Child, "status">): AgentState => STATE[c.status] ?? "working";

export const isActive = (s: AgentState) => s === "working" || s === "waiting" || s === "queued";

/** Queued by a limit on sub-agents at work. Its row says which one, in place of the model. */
export const waitsForSlot = (c: Pick<Child, "status" | "waitsForSlot">): boolean =>
  c.status === "queued" && c.waitsForSlot !== undefined;

/** One glyph per state, from the shared set (primitives.md › State glyphs); never the accent. */
export const AGENT_GLYPH: Record<AgentState, GlyphKind> = {
  working: "working",
  waiting: "queued",
  queued: "queued",
  done: "done",
  stopped: "stopped",
  failed: "failed",
};

/** "7 working · 1 waiting · 2 queued" (only what's at work), or "" when nothing is. */
export function totals(agents: Iterable<Listed>): string {
  const n = { working: 0, waiting: 0, queued: 0 };
  for (const { state: s } of agents) {
    if (s === "working" || s === "waiting" || s === "queued") n[s]++;
  }
  return (["working", "waiting", "queued"] as const)
    .filter((k) => n[k])
    .map((k) => `${n[k]} ${k}`)
    .join(" · ");
}

/** "Started 12 agents · 3 working · 1 waiting · 2 queued · 5 done · 1 stopped". */
export function stateCounts(children: readonly Child[]): string {
  const n = new Map<AgentState, number>();
  for (const c of children) n.set(agentState(c), (n.get(agentState(c)) ?? 0) + 1);
  return STATE_ORDER.flatMap((s) => (n.get(s) ? [`${n.get(s)} ${s}`] : [])).join(" · ");
}

/** "5 done · 1 stopped" for the folded line. */
export function finishedLabel(finished: readonly Listed[]): string {
  const stopped = finished.filter((a) => a.state === "stopped").length;
  const failed = finished.filter((a) => a.state === "failed").length;
  const done = finished.length - stopped - failed;
  return [done && `${done} done`, stopped && `${stopped} stopped`, failed && `${failed} failed`]
    .filter(Boolean)
    .join(" · ");
}

/**
 * A sub-agent the provider started by itself, not through Mythra: a tool call in the thread, with
 * no thread of its own to open. Mythra turns these off, but a few can't be (CLAUDE-082).
 */
export type Native = Extract<Item, { type: "tool" | "unknown" }>;

export const isNative = (i: Item): i is Native => i.type === "tool" && i.tool === "subagent";

const NATIVE_STATE: Record<string, AgentState> = {
  running: "working",
  done: "done",
  failed: "failed",
  cancelled: "stopped",
};

export const nativeState = (n: Pick<Native, "status">): AgentState =>
  NATIVE_STATE[n.status] ?? "done";

/** One sub-agent of a thread: Mythra's, with a thread, or the provider's own. */
export type Listed = {
  id: string;
  turnId: string;
  at: string;
  state: AgentState;
} & ({ child: Child; native?: never } | { native: Native; child?: never });

export interface ThreadAgents {
  /** Working, waiting or queued, the newest first: a new one pushes the others down. */
  active: Listed[];
  /** Finished in the thread's latest turn that started any, shown folded until the thread lands. */
  finished: Listed[];
}

const newestFirst = (a: Listed, b: Listed) =>
  a.at > b.at ? -1 : a.at < b.at ? 1 : a.id > b.id ? -1 : 1;

/** What the panel lists for a thread: its own sub-agents, and no other thread's. */
export function threadAgents(
  threadId: string | undefined,
  children: Iterable<Child>,
  natives: readonly Native[],
  busy: boolean,
): ThreadAgents {
  const all: Listed[] = natives.map((n) => ({
    ...{ id: n.id, turnId: String(n.turnId), at: n.at, state: nativeState(n) },
    native: n,
  }));
  for (const c of children) {
    if (c.parentThreadId !== threadId) continue;
    all.push({ id: c.id, turnId: c.parentTurnId, at: c.createdAt, state: agentState(c), child: c });
  }
  all.sort(newestFirst);
  const active = all.filter((a) => isActive(a.state));
  const latest = all[0]?.turnId;
  const finished =
    busy || active.length ? all.filter((a) => !isActive(a.state) && a.turnId === latest) : [];
  return { active, finished };
}

export interface AtWork {
  /** In the order they started, so what's on screen keeps its place. */
  shown: Listed[];
  /** At work without a place. */
  hidden: Listed[];
}

/**
 * The agents the conversation shows in `cols` × `rows` places (AgentsAtWork.tsx). When not all of those
 * at work fit, the last place is the count of the rest. Finished ones stay where they are while there's a
 * place to spare, the latest to finish first; they never take one from an agent at work, or add a row.
 */
export function atWork({ active, finished }: ThreadAgents, cols: number, rows: number): AtWork {
  const oldest = [...active].reverse();
  const places = cols * rows;
  if (oldest.length > places)
    return { shown: oldest.slice(0, places - 1), hidden: oldest.slice(places - 1) };
  const spare = cols * Math.max(1, Math.ceil(oldest.length / cols)) - oldest.length;
  const ended = (a: Listed) => a.child?.endedAt ?? a.at;
  const kept = [...finished].sort((a, b) => (ended(a) > ended(b) ? -1 : 1)).slice(0, spare);
  return { shown: [...oldest, ...kept].sort((a, b) => newestFirst(b, a)), hidden: [] };
}

/** "+7 more running", or what they are when some only wait: "+7 more", "4 working · 3 queued". */
export function moreLabel(hidden: readonly Listed[]): { more: string; what: string } {
  const running = hidden.every((a) => a.state === "working");
  return {
    more: `+${hidden.length} more${running ? " running" : ""}`,
    what: running ? "Show all" : totals(hidden),
  };
}

function toolNow(item: Extract<Item, { type: "tool" | "unknown" }>): string {
  const path = "paths" in item ? item.paths?.[0] : undefined;
  switch (item.tool) {
    case "command":
      return item.command?.cmd ? `Running ${item.command.cmd}` : item.title;
    case "edit":
      return path ? `Editing ${path}` : item.title;
    case "read":
      return path ? `Reading ${path}` : item.title;
    case "search":
      return `Searching ${item.title}`;
    default:
      return item.title;
  }
}

/**
 * What an agent is doing now, in a few words: a short state word that always fits ("Queued",
 * "Waits for a slot in this thread",
 * "Waiting for Opus 5.5"), or, while it works, its current step from its own thread's latest items
 * when this window holds them ("Running pnpm vitest run", "Writing a reply").
 */
export function agentNow(
  child: Pick<Child, "status" | "waitsForSlot">,
  parentAgent: string,
  items: readonly Item[] = [],
): string {
  switch (child.status) {
    case "awaitingLaunchApproval":
      return "Waiting to launch";
    case "queued":
      if (!child.waitsForSlot) return "Queued";
      return `Waits for a slot ${child.waitsForSlot === "thread" ? "in this thread" : "on this computer"}`;
    case "starting":
      return "Starting";
    case "blocked":
      return `Waiting for ${parentAgent}`;
    case "completed":
      return `Finished: ${parentAgent} has the result`;
    case "failed":
      return "Failed";
    case "cancelled":
    case "interrupted":
    case "launchDenied":
      return "Stopped";
  }
  for (let i = items.length - 1; i >= Math.max(0, items.length - 40); i--) {
    const item = items[i];
    if (!item) continue;
    if (item.type === "tool" && item.status === "running") return toolNow(item);
    if (item.type === "assistant" && item.streaming) return `Writing a reply for ${parentAgent}`;
    if (item.type === "reasoning" && item.streaming) return "Thinking";
    if (item.type === "user") break;
  }
  return "Working";
}

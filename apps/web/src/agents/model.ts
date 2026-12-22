// What the Agents panel, its toolbar count and the agents record show about sub-agents, as pure
// functions of what the engine reported (child tasks, threads, items). Nothing here reads a clock to
// decide a state (AGENTS.md: the UI never infers state from timers).
import type { EntityOf } from "@mythra/client";
import { byText } from "../locale.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

export type Child = EntityOf<"childTask">;
type Thread = EntityOf<"thread">;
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

export const STATE_ORDER: readonly AgentState[] = [
  "working",
  "waiting",
  "queued",
  "done",
  "stopped",
  "failed",
];

export const agentState = (c: Pick<Child, "status">): AgentState => STATE[c.status] ?? "working";

export const isActive = (s: AgentState) => s === "working" || s === "waiting" || s === "queued";

/** One glyph per state, from the shared set (primitives.md › State glyphs); never the accent. */
export const AGENT_GLYPH: Record<AgentState, GlyphKind> = {
  working: "working",
  waiting: "queued",
  queued: "queued",
  done: "done",
  stopped: "stopped",
  failed: "failed",
};

/** The toolbar's count: agents working, waiting or queued, across every thread it heard of. */
export function atWork(children: Iterable<Child>): number {
  let n = 0;
  for (const c of children) if (isActive(agentState(c))) n++;
  return n;
}

/** "7 working · 1 waiting · 2 queued" (only what's at work), or "" when nothing is. */
export function totals(children: Iterable<Child>): string {
  const n = { working: 0, waiting: 0, queued: 0 };
  for (const c of children) {
    const s = agentState(c);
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

/** "5 done · 1 stopped" for a group's folded line. */
export function finishedLabel(finished: readonly Child[]): string {
  const stopped = finished.filter((c) => agentState(c) === "stopped").length;
  const failed = finished.filter((c) => agentState(c) === "failed").length;
  const done = finished.length - stopped - failed;
  return [done && `${done} done`, stopped && `${stopped} stopped`, failed && `${failed} failed`]
    .filter(Boolean)
    .join(" · ");
}

export interface AgentGroup {
  parentThreadId: string;
  parent: Thread | undefined;
  /** Working, waiting or queued, in launch order. */
  active: Child[];
  /** Finished in the parent's latest launching turn, shown folded until the parent lands. */
  finished: Child[];
}

const byCreated = (a: Child, b: Child) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1;

/**
 * The panel's groups: one per thread that started agents, while any is at work, or while its
 * agents have all finished but the thread hasn't landed (its activity isn't idle). In sidebar
 * order: by project, then the most recently active thread first.
 */
export function agentGroups(
  children: Iterable<Child>,
  threads: ReadonlyMap<string, Thread>,
  projectOrder: readonly string[],
): AgentGroup[] {
  const byParent = new Map<string, Child[]>();
  for (const c of children) {
    const list = byParent.get(c.parentThreadId);
    if (list) list.push(c);
    else byParent.set(c.parentThreadId, [c]);
  }
  const groups: AgentGroup[] = [];
  for (const [parentThreadId, list] of byParent) {
    list.sort(byCreated);
    const parent = threads.get(parentThreadId);
    const latestTurn = list.at(-1)?.parentTurnId;
    const active = list.filter((c) => isActive(agentState(c)));
    const busy = parent !== undefined && parent.activity !== "idle";
    const finished =
      busy || active.length
        ? list.filter((c) => !isActive(agentState(c)) && c.parentTurnId === latestTurn)
        : [];
    if (!active.length && !(busy && finished.length)) continue;
    groups.push({ parentThreadId, parent, active, finished });
  }
  const rank = (g: AgentGroup) => {
    const i = projectOrder.indexOf(String(g.parent?.projectId ?? ""));
    return i < 0 ? projectOrder.length : i;
  };
  return groups.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      byText(String(b.parent?.updatedAt ?? ""), String(a.parent?.updatedAt ?? "")),
  );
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
 * "Waiting for Opus 5.5"), or, while it works, its current step from its own thread's latest items
 * when this window holds them ("Running pnpm vitest run", "Writing a reply").
 */
export function agentNow(
  child: Pick<Child, "status" | "result">,
  parentAgent: string,
  items: readonly Item[] = [],
): string {
  switch (child.status) {
    case "awaitingLaunchApproval":
      return "Waiting to launch";
    case "queued":
      return "Queued";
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

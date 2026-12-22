// The timeline's rows, built from the thread's items, turns and child tasks. Each row is one
// virtualized element. An agent turn condenses its work (tool calls, reasoning) into one run row
// above its reply; a sub-agent launch becomes the turn's agents record instead of a work-log line.
// How a turn ended comes from the engine's Turn, never from a timer.
import type { EntityOf } from "@mythra/client";
import { isNative, type Native } from "../agents/model.ts";
import { clock } from "../locale.ts";
import { joinVersions, versionsInTurn, visualRow } from "./versionRows.ts";

export type Item = EntityOf<"item">;
export type Turn = EntityOf<"turn">;
export type Child = EntityOf<"childTask">;
export type Launch = EntityOf<"threadLaunch">;
// Store types are Lenient: every discriminant also allows "unknown" (a newer engine's value).
export type ItemOf<T extends string> = Extract<Item, { type: T | "unknown" }>;
export type WorkItem = ItemOf<"tool"> | ItemOf<"reasoning">;

export type Row =
  | { kind: "user"; key: string; item: ItemOf<"user"> }
  | { kind: "run"; key: string; turn: Turn | undefined; work: readonly WorkItem[] }
  | { kind: "text"; key: string; item: ItemOf<"assistant"> }
  /** `versions`: all of them, oldest first, once there's more than one. `item` is the newest. */
  | {
      kind: "visual";
      key: string;
      item: ItemOf<"visual">;
      versions?: readonly ItemOf<"visual">[];
    }
  /** Where a visual was before a later turn updated it: a line that leads to it. */
  | { kind: "updated"; key: string; item: ItemOf<"visual">; latest: ItemOf<"visual"> }
  | { kind: "image"; key: string; item: ItemOf<"image"> }
  | { kind: "notice"; key: string; item: ItemOf<"notice"> }
  | { kind: "request"; key: string; item: ItemOf<"request"> }
  | { kind: "report"; key: string; item: ItemOf<"report"> }
  | { kind: "agents"; key: string; children: readonly Child[] }
  | { kind: "native"; key: string; item: Native }
  | { kind: "launched"; key: string; launches: readonly Launch[] }
  | { kind: "ended"; key: string; turn: Turn }
  | { kind: "unknown"; key: string; item: Item };

/** Turn statuses that end a turn with something to say about it. */
const ENDED: ReadonlySet<string> = new Set(["interrupted", "failed", "cancelled", "abandoned"]);
export const ACTIVE: ReadonlySet<string> = new Set(["starting", "running", "stopping"]);

/** An `unresolved` turn hasn't ended: its card asks what to do with it (held/HeldCard.tsx). */
export function endedWithNote(turn: Turn): boolean {
  return ENDED.has(turn.status);
}

const isWork = (i: Item): i is WorkItem =>
  (i.type === "tool" && !i.childTaskId && i.tool !== "subagent") || i.type === "reasoning";

export interface RowInput {
  items: readonly Item[];
  turns: ReadonlyMap<string, Turn>;
  children: readonly Child[];
  /** Top-level threads this thread's agent started (`mythra_thread_launch`). */
  launches?: readonly Launch[];
}

/** Rows in timeline order. */
export const buildRows = (input: RowInput): readonly Row[] => joinVersions(turnRows(input));

/**
 * The rows of whole turns, each knowing only its own turn: `joinVersions` finishes them. `previous`
 * lends unchanged rows their identity, so memoized rows skip.
 */
export function turnRows(input: RowInput, previous?: ReadonlyMap<string, Row>): Row[] {
  const { items, turns } = input;
  const work = new Map<string, WorkItem[]>();
  const lastIndex = new Map<string, number>();
  items.forEach((item, i) => {
    if (!item.turnId) return;
    lastIndex.set(item.turnId, i);
    if (!isWork(item)) return;
    const list = work.get(item.turnId);
    if (list) list.push(item);
    else work.set(item.turnId, [item]);
  });
  const childrenOf = new Map<string, Child[]>();
  for (const c of input.children) {
    const list = childrenOf.get(c.parentTurnId);
    if (list) list.push(c);
    else childrenOf.set(c.parentTurnId, [c]);
  }

  const launchesOf = new Map<string, Launch[]>();
  for (const l of input.launches ?? []) {
    const list = launchesOf.get(l.launcherTurnId);
    if (list) list.push(l);
    else launchesOf.set(l.launcherTurnId, [l]);
  }

  const versions = versionsInTurn(items);
  const rows: Row[] = [];
  const runShown = new Set<string>();
  const push = (row: Row) => rows.push(reuse(row, previous));

  items.forEach((item, i) => {
    const turnId = item.turnId;
    const turn = turnId ? turns.get(turnId) : undefined;
    // The run line goes above the turn's first reply, or right after its message while it works.
    if (turnId && item.type !== "user" && !runShown.has(turnId)) {
      runShown.add(turnId);
      const done = work.get(turnId);
      if (done?.length || (turn && ACTIVE.has(turn.status))) {
        push({ kind: "run", key: `run:${turnId}`, turn, work: done ?? [] });
      }
    }
    const row = item.type === "visual" ? visualRow(item, versions) : itemRow(item);
    if (row) push(row);
    if (turnId && lastIndex.get(turnId) === i) {
      if (item.type === "user" && turn && ACTIVE.has(turn.status) && !runShown.has(turnId)) {
        runShown.add(turnId);
        push({ kind: "run", key: `run:${turnId}`, turn, work: [] });
      }
      const kids = childrenOf.get(turnId);
      if (kids?.length) push({ kind: "agents", key: `agents:${turnId}`, children: kids });
      const launched = launchesOf.get(turnId);
      if (launched?.length)
        push({ kind: "launched", key: `launched:${turnId}`, launches: launched });
      if (turn && endedWithNote(turn)) push({ kind: "ended", key: `end:${turnId}`, turn });
    }
  });
  return rows;
}

function itemRow(item: Item): Row | null {
  switch (item.type) {
    case "user":
      return { kind: "user", key: item.id, item };
    case "assistant":
      return item.text || item.streaming ? { kind: "text", key: item.id, item } : null;
    case "image":
      return { kind: "image", key: item.id, item };
    case "notice":
      return { kind: "notice", key: item.id, item };
    case "request":
      return { kind: "request", key: item.id, item };
    case "report":
      return { kind: "report", key: item.id, item };
    case "tool":
      // One the provider ran itself, not through Mythra: it has no record of its own to be in.
      return isNative(item) ? { kind: "native", key: item.id, item } : null;
    case "reasoning":
      return null; // in the run row's work log
    default:
      return { kind: "unknown", key: item.id, item };
  }
}

/** The previous row object when nothing it shows changed (shallow, one level into arrays). */
export function reuse(row: Row, previous?: ReadonlyMap<string, Row>): Row {
  const old = previous?.get(row.key);
  if (!old || old.kind !== row.kind) return row;
  const a = row as Record<string, unknown>;
  const b = old as Record<string, unknown>;
  for (const k of Object.keys(a)) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return row;
    if (x.some((v, i) => v !== y[i])) return row;
  }
  return old;
}

/** "read 9 files, 2 edits, 2 commands": what a turn did, by kind, in a fixed order. */
export function workSummary(work: readonly WorkItem[]): string {
  const counts = new Map<string, number>();
  const add = (k: string, n = 1) => counts.set(k, (counts.get(k) ?? 0) + n);
  for (const w of work) {
    if (!("tool" in w)) continue;
    if (w.tool === "read") add("read", Math.max(1, w.paths?.length ?? 1));
    else add(w.tool);
  }
  const parts: string[] = [];
  const say = (k: string, one: string, many: string) => {
    const n = counts.get(k);
    if (n) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  const read = counts.get("read");
  if (read) parts.push(`read ${read} ${read === 1 ? "file" : "files"}`);
  say("edit", "edit", "edits");
  say("command", "command", "commands");
  say("search", "search", "searches");
  say("web", "web lookup", "web lookups");
  say("mcp", "tool call", "tool calls");
  say("mythra", "Mythra call", "Mythra calls");
  say("other", "other step", "other steps");
  say("unknown", "other step", "other steps");
  return parts.join(", ");
}

/** "2m 40s", "12s", "1h 04m". */
export function formatDuration(ms: number, coarse = false): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return coarse ? `${m}m` : `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** "10:47 AM", local time. */
export function clockTime(iso: string | undefined): string {
  return iso ? clock(new Date(iso)) : "";
}

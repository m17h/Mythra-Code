// One kind of Back (design round 3.2, ia.md §5; feedback rule 20). In a sub-agent, the Back pill,
// Esc and Alt+← all go to the agent's own thread, the one the pill names, wherever you opened the
// agent from. When that thread is the page you came from, Back pops history (so Alt+→ pushes the
// agent again); otherwise it replaces the agent's entry with its thread, so history stays clean and
// a later Alt+← goes where you were before. Outside a sub-agent, Alt+← just retraces history.
import type { RouterHistory } from "@tanstack/react-router";
import { glow } from "../ui/glow.ts";

const INDEX = "__TSR_index";

/** The pathnames this window has seen at each history index (TanStack keeps the index in state). */
class Trail {
  readonly #paths = new Map<number, string>();
  constructor(history: RouterHistory) {
    this.#note(history);
    history.subscribe(({ action }) => {
      const at = this.#note(history);
      // A push drops what was ahead of it.
      if (action.type === "PUSH")
        for (const i of this.#paths.keys()) if (i > at) this.#paths.delete(i);
    });
  }
  #note(history: RouterHistory): number {
    const at = indexOf(history);
    this.#paths.set(at, history.location.pathname);
    return at;
  }
  /** The pathname one step back, when this window saw it. */
  previous(history: RouterHistory): string | undefined {
    return this.#paths.get(indexOf(history) - 1);
  }
}

const indexOf = (h: RouterHistory) =>
  Number((h.location.state as unknown as Record<string, unknown>)[INDEX] ?? 0);

const trails = new WeakMap<RouterHistory, Trail>();

/** Starts watching a history (idempotent). Call it once the router exists. */
export function trailOf(history: RouterHistory): Trail {
  let t = trails.get(history);
  if (!t) {
    t = new Trail(history);
    trails.set(history, t);
  }
  return t;
}

/** `/projects/p/threads/t/agents/a` → `/projects/p/threads/t`; anything else → null. */
export function parentPathOf(pathname: string): string | null {
  const m = /^(\/projects\/[^/]+\/threads\/[^/]+)\/agents\/[^/]+\/?$/.exec(pathname);
  return m?.[1] ?? null;
}

/**
 * Back, as the pill, Esc and Alt+← all mean it: from a sub-agent to its thread (popping history
 * when the thread is where you came from), elsewhere one step back.
 */
export function goBack(history: RouterHistory): void {
  const parent = parentPathOf(history.location.pathname);
  if (!parent || trailOf(history).previous(history) === parent) history.back();
  else history.replace(parent);
}

/** Where the agent you're leaving was opened from, so Back returns focus there. */
export type From = "panel" | "record" | "work";
let openedFrom: { agentId: string; from: From } | null = null;

export function noteOpened(agentId: string, from: From) {
  openedFrom = { agentId, from };
}

/**
 * Back in the parent: focus returns to the control that opened the agent (its panel row while the
 * panel is open, its place among the agents at work, otherwise its row in the agents record), and
 * that row glows once (rule 8).
 */
export function cameBack(agentId: string): void {
  const from = openedFrom?.agentId === agentId ? openedFrom.from : "record";
  openedFrom = null;
  const panelRow = document.querySelector<HTMLElement>(
    `[data-agents-panel]:not([data-state="hidden"]) [data-agent-row="${CSS.escape(agentId)}"]`,
  );
  const recordRow =
    document.querySelector<HTMLElement>(`[data-arow="${CSS.escape(agentId)}"]`) ??
    document.querySelector<HTMLElement>(`[data-record-agents~="${CSS.escape(agentId)}"]`);
  const tile = document.querySelector<HTMLElement>(`[data-agent-tile="${CSS.escape(agentId)}"]`);
  const target =
    (from === "panel" && panelRow) || (from === "work" && tile) || recordRow || tile || panelRow;
  // The thread comes back where you left it: the row was on screen when you used it.
  target?.focus({ preventScroll: true });
  const row = from === "work" ? target : (recordRow ?? target);
  if (row) glow(row);
}

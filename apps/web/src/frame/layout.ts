/**
 * The frame's one rule (layout.md › Breakpoints): the conversation keeps `--conv-min` (520 px).
 * Computed from the live widths (the sidebar and the Agents panel are resizable), never from media
 * queries:
 *
 * 1. If sidebar + 520 + Agents (when docked) is wider than the window, the sidebar steps aside. Its
 *    toggle then brings it back as a peek over the content.
 * 2. If 520 + Agents is wider than the window (below ~800 px), the Agents panel lies over the
 *    conversation instead of pushing it.
 * 3. A layer (Settings, a project) has a section list beside its content, so while one is open the
 *    sidebar also steps aside for `--layer-min` (560 px).
 * 4. The drawer takes height, never width, so it has no say here.
 *
 * Whether the sidebar is docked is a choice made, and remembered, only where it has room. A peek is
 * for the moment: it never changes that choice, and it's over once there's room (`peekHolds`), so a
 * window made narrow again starts with the sidebar closed.
 */
export interface FrameInput {
  /** The window's inner width. */
  width: number;
  /** What the user asked for: the sidebar shown (Ctrl+B), the Agents panel shown (Ctrl+Shift+A). */
  sidebarOpen: boolean;
  agentsOpen: boolean;
  /** The sidebar was toggled while it had no room: it peeks over the content. */
  peek: boolean;
  sidebarW: number;
  agentsW: number;
  convMin: number;
  /** What an open layer needs; 0 with none open. */
  layerMin: number;
}

export interface FrameLayout {
  sidebar: "open" | "closed" | "peek";
  agents: "docked" | "over" | "hidden";
  /** The sidebar has room to dock next to a 520 px conversation, or the open layer. */
  sidebarFits: boolean;
  /** The sidebar would be open but has no room (its toggle peeks instead of closing). */
  steppedAside: boolean;
  /** The main area: toolbar, conversation, drawer, the docked panel. */
  mainW: number;
  /** The conversation's width (the main area minus a docked panel). */
  convW: number;
}

export function frameLayout(i: FrameInput): FrameLayout {
  const agents = !i.agentsOpen ? "hidden" : i.convMin + i.agentsW > i.width ? "over" : "docked";
  const docked = agents === "docked" ? i.agentsW : 0;
  const fits = i.sidebarW + Math.max(i.convMin + docked, i.layerMin) <= i.width;
  const steppedAside = i.sidebarOpen && !fits;
  const sidebar = i.sidebarOpen && fits ? "open" : i.peek && !fits ? "peek" : "closed";
  const mainW = i.width - (sidebar === "open" ? i.sidebarW : 0);
  return { sidebar, agents, sidebarFits: fits, steppedAside, mainW, convW: mainW - docked };
}

/** Whether a peek goes on: not once the sidebar has room, or it would be back in the next narrow window. */
export function peekHolds(layout: FrameLayout, peek: boolean): boolean {
  return peek && !layout.sidebarFits;
}

/** What Ctrl+B does now: open/close when there's room, peek/unpeek when there isn't. */
export function toggleSidebar(
  layout: FrameLayout,
  state: { sidebarOpen: boolean; peek: boolean },
): { sidebarOpen: boolean; peek: boolean } {
  if (layout.sidebar === "peek") return { ...state, peek: false };
  if (layout.sidebar === "open") return { sidebarOpen: false, peek: false };
  // Closed with no room to dock: show it as a peek over the content instead.
  if (!layout.sidebarFits) return { ...state, peek: true };
  return { sidebarOpen: true, peek: false };
}

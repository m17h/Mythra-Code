import { workspaceTabShortcut } from "./shortcuts";
import { STUDIO_TAB_IDS, type StudioDestination } from "./studioTabs";

/**
 * ⌥⌘1 … ⌥⌘6 open the six tools by name, in the Tools strip's order
 * (01 P18, 04 P15): Changes, Pull request, Git, Files, Terminal, Agents.
 * ⌥⌘7, ⌥⌘9 and ⌥⌘0 keep the destinations they had before (the Terminal's
 * tasks, and Agents' Context & cost and Skills & MCP sections) as unlisted
 * aliases, so nobody's muscle memory opens nothing. ⌥⌘8 (Agents before,
 * now ⌥⌘6) opens Checkpoints, which lost ⌥⌘3. None are shown in the sheet
 * or the palette.
 */
export type ToolShortcutTarget = StudioDestination;

export const TOOL_SHORTCUTS: readonly ToolShortcutTarget[] = [
  ...STUDIO_TAB_IDS,
  "actions", "checkpoints", "usage", "skills",
];

/** How many of TOOL_SHORTCUTS are advertised (the named six). */
export const LISTED_TOOL_SHORTCUTS = STUDIO_TAB_IDS.length;

/** Names for the shortcuts sheet, kept here so it doesn't load the Tools bundle. */
export const TOOL_SHORTCUT_NAMES: Record<ToolShortcutTarget, string> = {
  changes: "Changes", pulls: "Pull request", git: "Git", files: "Files", terminal: "Terminal", agents: "Agents",
  actions: "Tasks (in Terminal)", usage: "Context & cost (in Agents)", skills: "Skills & MCP (in Agents)",
  checkpoints: "Checkpoints (in Changes)", worktrees: "Worktree (in Git)",
};

/** The target for ⌥⌘<digit> (1-based, 10 = 0), or null. */
export function toolShortcutTarget(position: number): ToolShortcutTarget | null {
  return TOOL_SHORTCUTS[position - 1] ?? null;
}

/** The advertised chord for a destination ("⌥⌘3"), or "" when it has none. */
export function toolShortcutFor(target: ToolShortcutTarget, platform?: string): string {
  const index = TOOL_SHORTCUTS.indexOf(target);
  return index >= 0 && index < LISTED_TOOL_SHORTCUTS ? workspaceTabShortcut(index + 1, platform) : "";
}

import { workspaceTabShortcut } from "./shortcuts";
import type { StudioDestination } from "./studioTabs";

/**
 * ⌥⌘1 … ⌥⌘6 open the six tools by name (01 P18): Changes, Pull request, Git,
 * Files, Terminal, Agents. "pullRequest" is the pull-request view; the app
 * opens it through its Git route until the Tools panel has a tab of its own
 * for it. ⌥⌘7 … ⌥⌘0 keep the destinations they had before (Actions,
 * Sub-agents, Usage, Skills & MCP) as unlisted aliases, so nobody's muscle
 * memory opens nothing; they are not shown in the sheet or the palette.
 */
export type ToolShortcutTarget = StudioDestination | "pullRequest";

export const TOOL_SHORTCUTS: readonly ToolShortcutTarget[] = [
  "changes", "pullRequest", "git", "files", "terminal", "agents",
  "actions", "agents", "usage", "skills",
];

/** How many of TOOL_SHORTCUTS are advertised (the named six). */
export const LISTED_TOOL_SHORTCUTS = 6;

export const TOOL_SHORTCUT_NAMES: Record<ToolShortcutTarget, string> = {
  changes: "Changes", pullRequest: "Pull request", git: "Git", files: "Files", terminal: "Terminal", agents: "Agents",
  actions: "Actions", usage: "Usage", skills: "Skills & MCP", checkpoints: "Checkpoints", worktrees: "Worktree",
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

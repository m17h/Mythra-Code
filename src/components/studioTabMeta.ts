import { Boxes, FileDiff, FolderTree, Gauge, GitBranch, GitFork, History, Play, TerminalSquare, UsersRound } from "lucide-react";
import type { StudioDestination, StudioTab } from "../lib/studioTabs";

/**
 * One name and one icon per Tools tab: the rail label is also the panel
 * title, and the command palette's "Tools" results use the same entry, so a
 * tab looks the same wherever it is listed (Opus R6 D2). Kept out of
 * StudioDock so the palette doesn't load the lazily split dock bundle.
 */
export const STUDIO_TAB_META: Record<StudioTab, { label: string; icon: typeof FileDiff }> = {
  changes: { label: "Changes", icon: FileDiff },
  git: { label: "Git", icon: GitBranch },
  files: { label: "Files", icon: FolderTree },
  terminal: { label: "Terminal", icon: TerminalSquare },
  actions: { label: "Actions", icon: Play },
  // The persisted tab id stays "agents"; the name matches the composer's Sub-agents control.
  agents: { label: "Sub-agents", icon: UsersRound },
  usage: { label: "Usage", icon: Gauge },
  skills: { label: "Skills & MCP", icon: Boxes },
};

/**
 * Former tabs that are now sections of one. The palette and the shortcuts
 * sheet still list them by name, with the tab they open in.
 */
export const STUDIO_SECTION_META: Record<Exclude<StudioDestination, StudioTab>, { label: string; icon: typeof FileDiff; tab: StudioTab }> = {
  checkpoints: { label: "Checkpoints", icon: History, tab: "changes" },
  worktrees: { label: "Worktree", icon: GitFork, tab: "git" },
};

/** Name and icon for any destination: a tab's own, or a section's. */
export function studioDestinationMeta(id: StudioDestination): { label: string; icon: typeof FileDiff } {
  return id === "checkpoints" || id === "worktrees" ? STUDIO_SECTION_META[id] : STUDIO_TAB_META[id];
}

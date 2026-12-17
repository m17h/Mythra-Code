import { Blocks, Bot, FileDiff, FolderTree, Gauge, GitBranch, GitFork, GitPullRequest, History, ListChecks, SquareTerminal } from "lucide-react";
import type { StudioDestination, StudioTab } from "../lib/studioTabs";

/**
 * One name and one icon per tool: the tab strip, the command palette's
 * "Tools" results and the shortcuts sheet use the same entry, so a tool
 * looks the same wherever it is listed. Kept out of StudioDock so the
 * palette doesn't load the lazily split dock bundle.
 */
export const STUDIO_TAB_META: Record<StudioTab, { label: string; icon: typeof FileDiff }> = {
  changes: { label: "Changes", icon: FileDiff },
  pulls: { label: "Pull request", icon: GitPullRequest },
  git: { label: "Git", icon: GitBranch },
  files: { label: "Files", icon: FolderTree },
  terminal: { label: "Terminal", icon: SquareTerminal },
  agents: { label: "Agents", icon: Bot },
};

/**
 * Former tabs that are now sections of a tool. The palette and the
 * shortcuts sheet still list them by name, with the tool they open in.
 */
export const STUDIO_SECTION_META: Record<Exclude<StudioDestination, StudioTab>, { label: string; icon: typeof FileDiff; tab: StudioTab }> = {
  checkpoints: { label: "Checkpoints", icon: History, tab: "changes" },
  worktrees: { label: "Worktree", icon: GitFork, tab: "git" },
  actions: { label: "Tasks", icon: ListChecks, tab: "terminal" },
  usage: { label: "Context & cost", icon: Gauge, tab: "agents" },
  skills: { label: "Skills & MCP", icon: Blocks, tab: "agents" },
};

/** Name and icon for any destination: a tool's own, or a section's. */
export function studioDestinationMeta(id: StudioDestination): { label: string; icon: typeof FileDiff } {
  return id in STUDIO_SECTION_META ? STUDIO_SECTION_META[id as keyof typeof STUDIO_SECTION_META] : STUDIO_TAB_META[id as StudioTab];
}

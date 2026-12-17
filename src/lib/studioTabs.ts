/**
 * The Tools panel's six tools. Kept out of the dock component so the app
 * shell can persist and validate the selected tool without eagerly loading
 * the lazily split dock bundle.
 */
export type StudioTab =
  | "changes"
  | "pulls"
  | "git"
  | "files"
  | "terminal"
  | "agents";

/** The tab strip's three groups, in strip order. */
export type StudioTabGroup = "code" | "project" | "thread";

export const STUDIO_TAB_GROUPS: Array<{ id: StudioTabGroup; label: string; tabs: StudioTab[] }> = [
  { id: "code", label: "Code", tabs: ["changes", "pulls", "git"] },
  { id: "project", label: "Project", tabs: ["files", "terminal"] },
  { id: "thread", label: "Thread", tabs: ["agents"] },
];

/**
 * The tools in strip order. Named shortcuts (⌥⌘1 … ⌥⌘6 in the shell's
 * keyboard map) can index this list directly.
 */
export const STUDIO_TAB_IDS: StudioTab[] = STUDIO_TAB_GROUPS.flatMap((group) => group.tabs);

/**
 * Surfaces that live inside a tool. Checkpoints is a view of Changes, the
 * worktree a section of Git, tasks (run command, quick actions, workflows)
 * the Terminal's task bar, and sub-agents, context & cost and capabilities
 * the three sections of Agents. Each used to be a tab of its own.
 */
export type StudioSection = "checkpoints" | "worktree" | "tasks" | "subagents" | "context" | "capabilities";

/**
 * Anything the panel can be asked to open: a tool, or one of the former tab
 * ids that now name a section inside one. Deep links (palette, shortcuts,
 * pull request panel, older saved state) use these.
 */
export type StudioDestination = StudioTab | "checkpoints" | "worktrees" | "actions" | "usage" | "skills";

const SECTION_DESTINATIONS: Record<string, { tab: StudioTab; section: StudioSection }> = {
  checkpoints: { tab: "changes", section: "checkpoints" },
  worktrees: { tab: "git", section: "worktree" },
  actions: { tab: "terminal", section: "tasks" },
  usage: { tab: "agents", section: "context" },
  skills: { tab: "agents", section: "capabilities" },
};

/**
 * ⌥⌘1 … ⌥⌘0, in the order they have always had, so every number still
 * opens what it opened before: 3 and 4 land on Checkpoints and the worktree
 * inside Changes and Git, 7 on the Terminal's tasks, 8–0 on the sections of
 * Agents. Pull request is new and has no number here (see STUDIO_TAB_IDS).
 */
export const STUDIO_SHORTCUT_DESTINATIONS: StudioDestination[] = [
  "changes", "git", "checkpoints", "worktrees", "files", "terminal", "actions", "agents", "usage", "skills",
];

/**
 * Ids saved by earlier versions, and where each now lives. "review" became
 * Changes; "tools" and "actions" (workflows and quick actions) are the
 * Terminal's task bar; "context" was the old Files tab; "checkpoints" and
 * "worktrees" moved into Changes and Git; "usage" and "skills" are sections
 * of Agents.
 */
const LEGACY_STUDIO_TABS: Record<string, StudioTab> = {
  review: "changes",
  tools: "terminal",
  actions: "terminal",
  context: "files",
  checkpoints: "changes",
  worktrees: "git",
  usage: "agents",
  skills: "agents",
  agent: "agents",
  pullRequest: "pulls",
};

export function isStudioTab(value: unknown): value is StudioTab {
  return typeof value === "string" && (STUDIO_TAB_IDS as string[]).includes(value);
}

/** A current tool id for any saved or requested value, or null when unknown. */
export function migrateStudioTab(value: unknown): StudioTab | null {
  if (isStudioTab(value)) return value;
  return typeof value === "string" ? LEGACY_STUDIO_TABS[value] ?? null : null;
}

/**
 * The tool, and the section inside it, for any destination or saved id.
 * Null when the value names nothing the panel has.
 */
export function resolveStudioDestination(value: unknown): { tab: StudioTab; section?: StudioSection } | null {
  if (typeof value === "string" && SECTION_DESTINATIONS[value]) return SECTION_DESTINATIONS[value];
  const tab = migrateStudioTab(value);
  return tab ? { tab } : null;
}

/**
 * Which tool shows a Git route. Changes hosts the file list and the commit
 * box; Pull request hosts the pull request views; Git hosts the checkout
 * (branch, fetch, pull, push), history and worktree.
 */
export function studioTabForGitRoute(route: { view: string; focus?: string }): StudioTab {
  if (route.view === "pulls" || route.focus === "conversationPullRequest" || route.focus === "pullRequestSearch") return "pulls";
  return route.view === "changes" && (!route.focus || route.focus === "commit") ? "changes" : "git";
}

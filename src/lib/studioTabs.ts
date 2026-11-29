/**
 * The Tools dock's surfaces. Kept out of the dock component so the app
 * shell can persist and validate the selected tab without eagerly loading the
 * lazily split dock bundle.
 */
export type StudioTab =
  | "changes"
  | "git"
  | "files"
  | "terminal"
  | "actions"
  | "agents"
  | "usage"
  | "skills";

/** The rail's three groups, in rail order. */
export type StudioTabGroup = "changes" | "project" | "run";

export const STUDIO_TAB_GROUPS: Array<{ id: StudioTabGroup; label: string; tabs: StudioTab[] }> = [
  { id: "changes", label: "Changes", tabs: ["changes", "git"] },
  { id: "project", label: "Project", tabs: ["files", "terminal", "actions"] },
  { id: "run", label: "Run", tabs: ["agents", "usage", "skills"] },
];

export const STUDIO_TAB_IDS: StudioTab[] = STUDIO_TAB_GROUPS.flatMap((group) => group.tabs);

/**
 * Surfaces that live inside a tab. Checkpoints is a view of Changes (beside
 * Files and Diff) and the worktree is a section of Git; both used to be tabs
 * of their own.
 */
export type StudioSection = "checkpoints" | "worktree";

/**
 * Anything the dock can be asked to open: a tab, or one of the former tab ids
 * that now name a section inside one. Deep links (palette, shortcuts, pull
 * request panel, older saved state) use these.
 */
export type StudioDestination = StudioTab | "checkpoints" | "worktrees";

const SECTION_DESTINATIONS: Record<string, { tab: StudioTab; section: StudioSection }> = {
  checkpoints: { tab: "changes", section: "checkpoints" },
  worktrees: { tab: "git", section: "worktree" },
};

/**
 * ⌥⌘1 … ⌥⌘0, in the order they have always had. 3 and 4 still open
 * Checkpoints and the worktree, now inside Changes and Git, so no other
 * tab's number moved when those two stopped being tabs.
 */
export const STUDIO_SHORTCUT_DESTINATIONS: StudioDestination[] = [
  "changes", "git", "checkpoints", "worktrees", "files", "terminal", "actions", "agents", "usage", "skills",
];

/**
 * Ids saved by earlier versions, and where each now lives. "review" became
 * the Changes tab; "tools" split into Actions (workflows and quick actions)
 * and Skills & MCP, and lands on Actions; "context" was the old Files tab;
 * "checkpoints" and "worktrees" moved into Changes and Git.
 */
const LEGACY_STUDIO_TABS: Record<string, StudioTab> = {
  review: "changes",
  tools: "actions",
  context: "files",
  checkpoints: "changes",
  worktrees: "git",
};

export function isStudioTab(value: unknown): value is StudioTab {
  return typeof value === "string" && (STUDIO_TAB_IDS as string[]).includes(value);
}

/** A current tab id for any saved or requested value, or null when unknown. */
export function migrateStudioTab(value: unknown): StudioTab | null {
  if (isStudioTab(value)) return value;
  return typeof value === "string" ? LEGACY_STUDIO_TABS[value] ?? null : null;
}

/**
 * The tab, and the section inside it, for any destination or saved id.
 * Null when the value names nothing the dock has.
 */
export function resolveStudioDestination(value: unknown): { tab: StudioTab; section?: StudioSection } | null {
  if (typeof value === "string" && SECTION_DESTINATIONS[value]) return SECTION_DESTINATIONS[value];
  const tab = migrateStudioTab(value);
  return tab ? { tab } : null;
}

/**
 * Which dock tab shows a Git route. Changes hosts the file list and the
 * commit box; Git hosts the checkout (branch, fetch, pull, push), pull
 * requests and history.
 */
export function studioTabForGitRoute(route: { view: string; focus?: string }): StudioTab {
  return route.view === "changes" && (!route.focus || route.focus === "commit") ? "changes" : "git";
}

import { create } from "zustand";
import { loadStored, storeValue } from "../../lib/storage";

/**
 * What the sidebar tree remembers about its groups (01 P5).
 *
 * - `expanded`: per group, persisted in `kiwi.sidebarExpanded`. A group with
 *   no saved choice is collapsed. Opening a thread or switching to another
 *   workspace expands its group (`reveal`); nothing else ever expands or
 *   collapses a group on its own, so a collapsed group (the open thread's
 *   included) stays collapsed across reloads.
 * - `showAll`: groups paged past their first rows ("Show N more"). Session only.
 * - `archived`: groups whose archived threads are listed ("Show archived
 *   threads" in the project menu). Session only.
 * - `unpinnedHidden`: this computer's sidebar lists only pinned projects
 *   (plus the open one). View only; persisted in `kiwi.sidebarHideUnpinned`.
 *
 * Keys are opaque strings chosen by the caller: `local:<normalized path>` for
 * this computer, `<device>:<workspace id>` for a remote one.
 */
interface SidebarTreeState {
  expanded: Readonly<Record<string, boolean>>;
  showAll: Readonly<Record<string, boolean>>;
  archived: Readonly<Record<string, boolean>>;
  unpinnedHidden: boolean;
  /** Bumped by `reveal`, so the tree can scroll the revealed group into view. */
  revealed: { key: string; nonce: number } | null;
}

const STORAGE_KEY = "kiwi.sidebarExpanded";
const HIDE_UNPINNED_KEY = "kiwi.sidebarHideUnpinned";
const MAX_REMEMBERED = 200;

let remembered = false;

function loadExpanded(): Record<string, boolean> {
  const stored = loadStored<unknown>(STORAGE_KEY, null);
  remembered = stored !== null;
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const result: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (typeof value === "boolean") result[key] = value;
  }
  return result;
}

let hydrated = false;
export const useSidebarTree = create<SidebarTreeState>(() => ({ expanded: {}, showAll: {}, archived: {}, unpinnedHidden: false, revealed: null }));

/** Storage is hydrated after module load; read it the first time a tree renders. */
export function hydrateSidebarTree(): void {
  if (hydrated) return;
  hydrated = true;
  useSidebarTree.setState({
    expanded: { ...loadExpanded(), ...useSidebarTree.getState().expanded },
    unpinnedHidden: loadStored<unknown>(HIDE_UNPINNED_KEY, false) === true,
  });
}

/** Hide (or show again) the projects that aren't pinned. Never changes a project. */
export function setUnpinnedProjectsHidden(hidden: boolean): void {
  if (useSidebarTree.getState().unpinnedHidden === hidden) return;
  useSidebarTree.setState({ unpinnedHidden: hidden });
  storeValue(HIDE_UNPINNED_KEY, hidden);
}

/**
 * Whether the tree had saved choices when it was hydrated. Without any (first
 * run), the startup workspace's group opens; with them, it keeps its choice.
 */
export function sidebarTreeRemembered(): boolean {
  return remembered;
}

function persist(expanded: Record<string, boolean>): void {
  const entries = Object.entries(expanded);
  // Collapsed is the default, so only expanded groups need remembering; old
  // keys of removed projects are trimmed once the list grows long.
  const kept = Object.fromEntries(entries.filter(([, open]) => open).slice(-MAX_REMEMBERED));
  storeValue(STORAGE_KEY, kept);
}

export function setGroupExpanded(key: string, open: boolean): void {
  const current = useSidebarTree.getState().expanded;
  if (Boolean(current[key]) === open) return;
  const next = { ...current, [key]: open };
  if (!open) delete next[key];
  useSidebarTree.setState({ expanded: next });
  persist(next);
}

export function toggleGroupExpanded(key: string): void {
  setGroupExpanded(key, !useSidebarTree.getState().expanded[key]);
}

/** Expands a group and asks the tree to bring it into view (thread opened, header crumb clicked). */
export function revealGroup(key: string, scroll = true): void {
  setGroupExpanded(key, true);
  if (scroll) useSidebarTree.setState((state) => ({ revealed: { key, nonce: (state.revealed?.nonce ?? 0) + 1 } }));
}

export function setGroupShowAll(key: string, all: boolean): void {
  useSidebarTree.setState((state) => ({ showAll: { ...state.showAll, [key]: all } }));
}

export function setGroupArchivedShown(key: string, shown: boolean): void {
  useSidebarTree.setState((state) => ({ archived: { ...state.archived, [key]: shown } }));
  if (shown) setGroupExpanded(key, true);
}

export const localGroupKey = (normalizedPath: string) => `local:${normalizedPath}`;
export const remoteGroupKey = (device: string, workspaceId: string) => `${device}:${workspaceId}`;

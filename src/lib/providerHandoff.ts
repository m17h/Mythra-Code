import type { Provider, ThreadHandoff } from "../types";
import { isWorkspaceDraftKey } from "./newThreadDraftKeys";
import { normalizedProjectPath } from "./paths";
import type { ThreadWorktreeRecord } from "./worktrees";

const PROVIDERS = new Set<Provider>(["openai", "openai_custom", "openrouter", "lmstudio", "claude", "cursor"]);

export function sanitizePendingHandoff(value: unknown): ThreadHandoff | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.sourceThreadId !== "string" || !record.sourceThreadId.trim()) return null;
  if (typeof record.sourceTitle !== "string" || !record.sourceTitle.trim()) return null;
  if (typeof record.sourceProvider !== "string" || !PROVIDERS.has(record.sourceProvider as Provider)) return null;
  if (typeof record.sourceModel !== "string") return null;
  if (typeof record.workspacePath !== "string" || !record.workspacePath.trim()) return null;
  if (typeof record.targetProvider !== "string" || !PROVIDERS.has(record.targetProvider as Provider)) return null;
  const tree = record.worktree as ThreadHandoff["worktree"];
  if (tree !== undefined && (!tree || tree.threadId !== record.sourceThreadId || ![tree.path, tree.branch, tree.baseCommit]
    .every((value) => typeof value === "string" && value.length))) return null;
  const images = Array.isArray(record.images) ? record.images.filter((entry) => entry?.kind === "image"
    && typeof entry.path === "string" && typeof entry.name === "string").slice(0, 8) : [];
  return {
    ...(record.permission === "ask" || record.permission === "read-only" || record.permission === "full"
      ? { permission: record.permission } : {}),
    ...(tree ? { worktree: tree } : {}),
    ...(images.length ? { images } : {}),
    sourceThreadId: record.sourceThreadId,
    sourceTitle: record.sourceTitle,
    sourceProvider: record.sourceProvider as Provider,
    sourceModel: record.sourceModel,
    workspacePath: record.workspacePath,
    targetProvider: record.targetProvider as Provider,
    createdAt: typeof record.createdAt === "number" && Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
  };
}

export function handoffSource(tree: ThreadWorktreeRecord): NonNullable<ThreadHandoff["worktree"]> {
  const { threadId, path, branch, baseCommit } = tree;
  return { threadId, path, branch, baseCommit };
}

/** Migrate the original single handoff to the same draft identity as its text. */
export function handoffsByDraft(value: unknown, keys: Record<string, string>): Record<string, ThreadHandoff> {
  const legacy = sanitizePendingHandoff(value);
  if (legacy) return { [keys[normalizedProjectPath(legacy.workspacePath)] || `new:${legacy.workspacePath}`]: legacy };
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, raw]) => {
    const handoff = sanitizePendingHandoff(raw);
    return handoff && isWorkspaceDraftKey(key, handoff.workspacePath) ? [[key, handoff] as const] : [];
  }));
}

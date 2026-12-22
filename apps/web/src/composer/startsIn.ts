import type { EntityOf } from "@mythra/client";

/**
 * Where a project's new thread works: its own worktree, or the project folder without Git or while the
 * repository has no commit to make a worktree from. The engine says which (`Project.hasCommit`).
 */
export function startsIn(
  project: Pick<EntityOf<"project">, "kind" | "hasCommit">,
): "newWorktree" | "projectFolder" {
  return project.kind === "git" && project.hasCommit !== false ? "newWorktree" : "projectFolder";
}

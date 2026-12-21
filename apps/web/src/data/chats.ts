// Chats (decisions/0010): threads in the engine's own chats project, which the engine marks with
// `Project.builtin`. The UI reads that mark; it never guesses a chat from a name, a path or a
// checkout. Lists of the user's projects leave the chats project out and show its threads as Chats.
import type { EntityOf } from "@mythra/client";
import { useProjects } from "./hooks.ts";

type Project = EntityOf<"project">;

/** Why a chat has no Run, terminal, checks or worktree: shown where those would be. */
export const NO_PROJECT_TOOLS =
  "Chats have no project, so Run, the terminal, checks and worktrees aren't here. Add a project to use them.";

/** The same, short, beside a new chat's composer. */
export const CHAT_NOTE = "Run, checks and worktrees need a project";

/** Why the palette's Run, terminal and drawer actions are off in a chat (one line in its footer). */
export const CHAT_NO_RUN = "Chats have no Run or terminal";

export function isChats(p: Pick<Project, "builtin"> | null | undefined): boolean {
  return p?.builtin === "chats";
}

/** The user's own projects, oldest first: live, and not one the engine keeps for itself. */
export function userProjects(projects: ReadonlyMap<string, Project>): Project[] {
  return [...projects.values()]
    .filter((p) => p.state !== "removed" && p.builtin === undefined)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** The chats project, once the engine has made it (with the first chat). */
export function chatsProject(projects: ReadonlyMap<string, Project>): Project | undefined {
  return [...projects.values()].find((p) => isChats(p));
}

/** The thread on screen is a chat: its project is the chats project, as the engine says. */
export function useIsChat(projectId: string | undefined): boolean {
  const { projects } = useProjects();
  return projectId !== undefined && isChats(projects.get(projectId as never));
}

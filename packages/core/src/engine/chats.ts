// Chats (decisions/0010, PLAN M3.27): threads with no project of the user's. The engine keeps one
// project of its own per host that holds every chat (`Project.builtin`), never trusted and never
// edited, and gives each chat a private folder under the chats root. That root sits beside the
// user-only data folder, never inside it (CODEX-056). A chat's checkout is `conversationOnly`: no
// lease, snapshots, Receipts or worktrees, and the project tools below are refused.
import { mkdir, rmdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HostId, Project, ThreadId } from "@mythra/protocol";
import type { Store } from "../store/store.ts";
import { invalidState } from "./errors.ts";
import type { EnginePorts } from "./ports.ts";
import { loadProject, parseDoc } from "./rows.ts";
import { putAggregate, type Tx } from "./tx.ts";

/** What chats need from the engine core; not the core itself, so the runner can use this too. */
export interface ChatsHost {
  store: Store;
  hostId: HostId;
  chatsRoot: string;
  ports: Pick<EnginePorts, "ids">;
}

export function isChats(p: Pick<Project, "builtin"> | null | undefined): boolean {
  return p?.builtin === "chats";
}

/** What a chat answers when asked for a project tool. */
export const NO_PROJECT_TOOLS =
  "A chat has no project, so Run, checks, the terminal, worktrees and Land aren't available. Add a project to use them.";

/**
 * Commands about a project's own folder, settings or tools: refused for the chats project and its
 * threads. Everything else a thread does (send, steer, stop, answer, sub-agents, visuals, rename,
 * archive, hand off in the same folder) works in a chat as anywhere.
 */
export const PROJECT_TOOLS: ReadonlySet<string> = new Set([
  "thread.create",
  "project.update",
  "project.trust",
  "project.remove",
  "project.restore",
  "project.relink",
  "runConfig.set",
  "runConfig.find",
  "runSession.start",
  "checks.save",
  "checks.run",
  "terminal.open",
  "host.openTerminal",
  "instructions.write",
  "instructions.link",
  "projectConfig.update",
  "projectConfig.setPersonal",
  "checkout.remove",
  "attempt.keep",
  "attempt.tryAnother",
  "land.start",
  "land.refresh",
]);

/** The project a command is about, from the first of its ids that names one. */
async function projectOf(store: Store, args: Record<string, unknown>): Promise<Project | null> {
  if (typeof args.projectId === "string") return loadProject(store, args.projectId);
  const thread = args.threadId ?? args.sourceThreadId;
  if (typeof thread === "string") {
    return parseDoc<Project>(
      await store.get(
        "SELECT doc FROM projects WHERE id = (SELECT project_id FROM threads WHERE id = ?)",
        [thread],
      ),
    );
  }
  if (typeof args.checkoutId === "string") {
    return parseDoc<Project>(
      await store.get(
        "SELECT doc FROM projects WHERE id = (SELECT project_id FROM checkouts WHERE id = ?)",
        [args.checkoutId],
      ),
    );
  }
  return null;
}

/** Refuses a project tool aimed at the chats project or one of its threads, before it runs. */
export async function refuseProjectTools(store: Store, method: string, args: unknown) {
  if (!PROJECT_TOOLS.has(method) || !args || typeof args !== "object") return;
  if (isChats(await projectOf(store, args as Record<string, unknown>))) {
    const message =
      method === "thread.create" ? "Start a chat with New chat; it gets its own folder." : null;
    throw invalidState("chat", message ?? NO_PROJECT_TOOLS);
  }
}

/** `path` is the chats root or inside it (Windows compares without case): never a user project. */
export function insideChats(core: Pick<ChatsHost, "chatsRoot">, path: string): boolean {
  const r = relative(resolve(core.chatsRoot), resolve(path));
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

/** The chats project, made in `tx` the first time; its path follows the chats root. Lane only. */
export async function chatsProject(core: ChatsHost, tx: Tx, at: string): Promise<Project> {
  const root = resolve(core.chatsRoot);
  const found = parseDoc<Project>(
    await core.store.get("SELECT doc FROM projects WHERE host_id = ? AND builtin = 'chats'", [
      core.hostId,
    ]),
  );
  if (found && found.path === root) return found;
  if (found) return putAggregate(tx, "project", { ...found, path: root }, found.rev);
  const p: Project = {
    id: core.ports.ids.next("ProjectId"),
    rev: 0,
    name: "Chats",
    path: root,
    hostId: core.hostId,
    kind: "folder",
    state: "ready",
    trusted: false,
    worktreeSetupCommand: null,
    createdAt: at,
    builtin: "chats",
  };
  return putAggregate(tx, "project", p, null);
}

/** A chat's private folder, named after its thread like a worktree (`slugFor`). */
export function chatFolderPath(core: Pick<ChatsHost, "chatsRoot">, threadId: ThreadId): string {
  return join(resolve(core.chatsRoot), threadId.slice(threadId.indexOf("_") + 1).toLowerCase());
}

/** A new chat's private folder, made now. */
export async function makeChatFolder(core: ChatsHost, threadId: ThreadId): Promise<string> {
  const folder = chatFolderPath(core, threadId);
  await mkdir(folder, { recursive: true });
  return folder;
}

/** Removes a chat folder that a refused or repeated command left unused; only while it's empty. */
export async function dropChatFolder(folder: string): Promise<void> {
  await rmdir(folder).catch(() => {});
}

/** A chat's folder is made again, empty, if someone deleted it since. */
export async function ensureChatFolder(project: Project, folder: string): Promise<void> {
  if (isChats(project)) await mkdir(folder, { recursive: true });
}

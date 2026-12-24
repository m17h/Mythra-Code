// Where a launched thread works (followups.md §2.1, decisions/0022): the launcher's project, in a
// worktree of its own or sharing the launcher's checkout, or a chat, in a private folder of its own.
import type { Checkout, Project, Thread, ThreadId } from "@mythra/protocol";
import type { ThreadLaunchArgs } from "@mythra/protocol/mcp";
import { ToolError } from "../delegation/context.ts";
import { chatsProject, isChats, makeChatFolder } from "../engine/chats.ts";
import type { EngineCore } from "../engine/core.ts";
import { hasCommit, NO_COMMIT } from "../engine/first-commits.ts";
import { leaseView } from "../engine/leases.ts";
import { pendingWorktree } from "../engine/new-thread.ts";
import { loadCheckout } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import { FREE_LEASE } from "../lifecycle/lease.ts";

export interface Place {
  isolation: "worktree" | "shared" | "folder";
  /** The launcher's checkout: shared, or what a worktree starts from. */
  from: Checkout | null;
  notes: string[];
}

/** Checks what was asked for; nothing is made yet. */
export async function placeFor(
  core: EngineCore,
  launcher: Thread,
  project: Project,
  args: ThreadLaunchArgs,
): Promise<Place> {
  const chat = isChats(project);
  if (chat && args.where === "project") {
    throw new ToolError(
      "refused",
      "This is a chat: it has no project to start threads in.",
      "Leave `where` out to start another chat.",
    );
  }
  if (chat || args.where === "chat") {
    if (args.isolation) {
      throw new ToolError(
        "isolation_unavailable",
        "A chat always works in a private folder of its own.",
        "Leave `isolation` out.",
      );
    }
    return { isolation: "folder", from: null, notes: [] };
  }
  const from = launcher.checkoutId ? await loadCheckout(core.store, launcher.checkoutId) : null;
  const notes: string[] = [];
  let isolation = args.isolation ?? (project.kind === "git" ? "worktree" : "shared");
  if (isolation === "worktree" && project.kind !== "git") {
    throw new ToolError("isolation_unavailable", "This project isn't a Git repository.");
  }
  if (isolation === "worktree") {
    // quirk: GIT-019
    const has = await hasCommit(core.ports.git, from?.path || project.path);
    if (has === false && args.isolation === "worktree") {
      throw new ToolError(
        "isolation_unavailable",
        NO_COMMIT,
        'Use isolation:"shared", or make a first commit and launch again.',
      );
    }
    if (has === false) {
      isolation = "shared";
      notes.push(NO_COMMIT);
    }
  }
  if (isolation === "shared") {
    if (!from) {
      throw new ToolError("isolation_unavailable", "This thread has no checkout to share.");
    }
    notes.push("It shares this thread's checkout, so it may wait for your turn to end to start.");
  }
  return { isolation, from, notes };
}

/** The project and checkout the thread is written with. A chat's folder is on disk already after this. */
export async function makePlace(
  core: EngineCore,
  tx: Tx,
  o: { place: Place; project: Project; threadId: ThreadId; at: string },
): Promise<{ project: Project; checkout: Checkout; isNew: boolean }> {
  const { place, project, at } = o;
  if (place.isolation === "shared" && place.from) {
    return { project, checkout: place.from, isNew: false };
  }
  if (place.isolation !== "folder") {
    return { project, checkout: pendingWorktree(core, project.id, at), isNew: true };
  }
  const chats = await chatsProject(core, tx, at);
  const path = await makeChatFolder(core, o.threadId);
  const checkout: Checkout = {
    id: core.ports.ids.next("CheckoutId"),
    rev: 0,
    projectId: chats.id,
    kind: "conversationOnly",
    path,
    identity: await core.ports.git.realPath(path),
    lease: leaseView(FREE_LEASE),
    setup: "none",
    createdAt: at,
  };
  return { project: chats, checkout, isNew: true };
}

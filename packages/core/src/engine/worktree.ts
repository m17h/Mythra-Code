// Managed worktrees for threads. The checkout row is committed first, unresolved (setup pending,
// identity `pending:<id>`); Git creates the worktree after that commit, and a step resolves the
// checkout. Until then the thread's turn waits (T3), and recovery re-runs a pending setup.
import type { CheckoutId, Task, Thread, ThreadId } from "@mythra/protocol";
import type { ThreadActor } from "./actor.ts";
import type { EngineCore } from "./core.ts";
import { loadSettings, loadTask } from "./rows.ts";
import { snapshot, turnEvent } from "./turns.ts";

/** Branch slugs are lower-case; a thread id's body is a ULID. */
export function slugFor(threadId: string): string {
  return threadId.slice(threadId.indexOf("_") + 1).toLowerCase();
}

/**
 * A commit-ish; `snapshotOf`, a folder whose current snapshot the worktree starts from; or a pinned
 * snapshot's `head` and `tree` (a hand-off), restored exactly.
 */
export type WorktreeBase = string | { snapshotOf: string } | { head: string; tree: string };

export async function setupWorktree(
  core: EngineCore,
  threadId: ThreadId,
  checkoutId: CheckoutId,
  base: WorktreeBase,
): Promise<void> {
  const actor = core.actor(threadId);
  try {
    const project = await core.store.get<{ path: string }>(
      "SELECT path FROM projects WHERE id = (SELECT project_id FROM checkouts WHERE id = ?)",
      [checkoutId],
    );
    if (!project) return;
    const { settings } = await loadSettings(core.store, core.worktreeRoot);
    const { git } = core.ports;
    const where = { repo: project.path, root: settings.worktrees.root, slug: slugFor(threadId) };
    const wt =
      typeof base === "string"
        ? await git.createWorktree({ ...where, base })
        : "tree" in base
          ? git.restoreWorktree
            ? await git.restoreWorktree({ ...where, head: base.head, tree: base.tree })
            : await Promise.reject(
                new Error("this engine can't restore a snapshot into a worktree"),
              )
          : git.forkWorktree
            ? await git.forkWorktree({ ...where, from: base.snapshotOf })
            : await Promise.reject(new Error("this engine can't fork a worktree from a snapshot"));
    const identity = await git.realPath(wt.path);
    await actor.step(async (s) => {
      const c = s.view.checkout;
      if (!c || c.id !== checkoutId || c.setup !== "pending") return;
      s.setCheckout({
        ...c,
        path: wt.path,
        identity,
        branch: wt.branch,
        baseCommit: wt.baseCommit,
        setup: "done",
      });
      s.view.thread = { ...s.thread, binding: { ...s.thread.binding, checkoutIdentity: identity } };
      await pinBase(s, actor, core);
      s.tx.afterCommit(() => actor.kick());
    });
  } catch (err) {
    core.log(`worktree for ${threadId} failed`, err);
    await failSetup(actor, checkoutId, err).catch((e) => core.log("worktree failure step", e));
  }
}

/**
 * What a pending worktree starts from when recovery sets it up again: a hand-off's pinned snapshot,
 * else HEAD.
 */
export async function pendingBase(core: EngineCore, thread: Thread): Promise<WorktreeBase> {
  const l = thread.lineage;
  if (l.kind !== "handoff" || !l.snapshotId) return "HEAD";
  const snap = await core.store.get<{ head: string; tree: string }>(
    "SELECT head, tree FROM snapshots WHERE id = ?",
    [l.snapshotId],
  );
  return snap ? { head: snap.head, tree: snap.tree } : "HEAD";
}

/** The task's base snapshot, which cumulative diffs start from. */
async function pinBase(
  s: Parameters<Parameters<ThreadActor["step"]>[0]>[0],
  actor: ThreadActor,
  core: EngineCore,
): Promise<void> {
  const task = await loadTask(core.store, s.thread.taskId);
  if (!task || task.baseSnapshotId) return;
  const id = await snapshot(s, actor, "base");
  if (!id) return;
  s.track("task", task);
  s.put("task", { ...task, baseSnapshotId: id } satisfies Task);
}

async function failSetup(actor: ThreadActor, checkoutId: CheckoutId, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  await actor.step(async (s) => {
    const c = s.view.checkout;
    if (!c || c.id !== checkoutId || c.setup !== "pending") return;
    s.setCheckout({ ...c, setup: "failed" });
    s.addItem({
      type: "notice",
      turnId: s.view.activeTurn?.id ?? null,
      notice: "info",
      text: `Mythra couldn't create the worktree: ${message}`,
    });
    const t = s.view.activeTurn;
    if (t?.status === "queued") await turnEvent(s, actor, t, { type: "stop", by: "user" });
  });
}

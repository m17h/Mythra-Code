// Managed worktrees for threads. The checkout row is committed first, unresolved (setup pending,
// identity `pending:<id>`); Git creates the worktree after that commit. When the project has a
// setup command ("Before each worktree") and is trusted, it runs next, through mythra-spawn, with
// its output in the timeline (setup `running`, still unresolved). Then a step resolves the
// checkout and pins the task's base. Until then the thread's turn waits (T3). A failed setup stops
// that first turn before anything is sent; recovery re-runs a pending creation and fails a setup
// the engine died in. A hand-off's worktree restores the source's pinned snapshot exactly, and a
// sibling attempt's the task's original base.
import type { CheckoutId, Item, Project, Task, Thread, ThreadId } from "@mythra/protocol";
import type { ThreadActor } from "./actor.ts";
import type { EngineCore } from "./core.ts";
import type { WorktreeSetupResult } from "./ports.ts";
import { loadSettings, loadTask, parseDoc } from "./rows.ts";
import { snapshot, turnEvent } from "./turns.ts";
import type { ThreadStep } from "./view.ts";

/** Branch slugs are lower-case; a thread id's body is a ULID. */
export function slugFor(threadId: string): string {
  return threadId.slice(threadId.indexOf("_") + 1).toLowerCase();
}

/**
 * A commit-ish; `snapshotOf`, a folder whose current snapshot the worktree starts from; or a pinned
 * snapshot's `head` and `tree` (a hand-off, a sibling attempt), restored exactly.
 */
export type WorktreeBase = string | { snapshotOf: string } | { head: string; tree: string };

interface Made {
  path: string;
  branch: string;
  baseCommit: string;
}

type Outcome = { ok: true } | { ok: false; reason: string };

export async function setupWorktree(
  core: EngineCore,
  threadId: ThreadId,
  checkoutId: CheckoutId,
  base: WorktreeBase | null,
): Promise<void> {
  const actor = core.actor(threadId);
  try {
    const project = parseDoc<Project>(
      await core.store.get(
        "SELECT doc FROM projects WHERE id = (SELECT project_id FROM checkouts WHERE id = ?)",
        [checkoutId],
      ),
    );
    if (!project) return;
    if (!base) throw new Error("the files it starts from aren't kept any more");
    const { settings } = await loadSettings(core.store, core.worktreeRoots);
    const { git } = core.ports;
    const where = { repo: project.path, root: settings.worktrees.root, slug: slugFor(threadId) };
    const made =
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
    const wt: Made = { path: made.path, branch: made.branch, baseCommit: made.baseCommit };
    const command = project.worktreeSetupCommand?.trim() || null;
    const start = core.ports.features.host.startWorktreeSetup;
    let outcome: Outcome = { ok: true };
    let skipped: string | null = null;
    if (command && !project.trusted) {
      skipped = "The project isn't trusted, so its worktree setup command didn't run.";
    } else if (command && start) {
      const placed = await actor.step((s) => {
        const c = s.view.checkout;
        if (!c || c.id !== checkoutId || c.setup !== "pending") return false;
        s.setCheckout({ ...c, ...wt, setup: "running" });
        return true;
      });
      if (!placed.value) return;
      outcome = await runSetup(core, actor, { threadId, checkoutId, cwd: wt.path, command });
    }
    await resolve(core, actor, checkoutId, wt, outcome, skipped);
  } catch (err) {
    core.log(`worktree for ${threadId} failed`, err);
    const message = err instanceof Error ? err.message : String(err);
    await actor
      .step((s) => fail(s, actor, checkoutId, `Mythra couldn't create the worktree: ${message}`))
      .catch((e) => core.log("worktree failure step", e));
  }
}

/** Runs the setup command with a timeline item for it; never throws. */
async function runSetup(
  core: EngineCore,
  actor: ThreadActor,
  req: { threadId: ThreadId; checkoutId: CheckoutId; cwd: string; command: string },
): Promise<Outcome> {
  let result: WorktreeSetupResult;
  let item: Item | null = null;
  try {
    const itemId = core.ports.ids.next("ItemId");
    const started = await core.ports.features.host.startWorktreeSetup?.({ ...req, itemId });
    if (!started) return { ok: true };
    const tool = {
      type: "tool" as const,
      turnId: null,
      tool: "command" as const,
      status: "running" as const,
      title: "Worktree setup",
      command: { cmd: req.command, cwd: req.cwd },
      outputId: started.outputId,
    };
    item = (await actor.step((s) => s.addItem(tool, itemId))).value;
    result = await started.done;
  } catch (err) {
    result = { status: "errored", durationMs: 0, message: String(err) };
  }
  const done = item;
  if (done?.type === "tool") {
    await actor
      .step((s) =>
        s.updateItem({
          ...done,
          status: result.status === "ok" ? "done" : "failed",
          command: {
            cmd: req.command,
            cwd: req.cwd,
            ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
          },
        }),
      )
      .catch((err) => core.log("setup item step", err));
  }
  if (result.status === "ok") return { ok: true };
  const why =
    result.status === "timedOut"
      ? "timed out"
      : result.status === "errored"
        ? `couldn't start (${result.message ?? "unknown error"})`
        : `exited with code ${result.exitCode ?? "?"}`;
  return { ok: false, reason: `The worktree's setup command ${why}.` };
}

/** The checkout is ready (or failed): its identity resolves, the task's base is pinned. */
async function resolve(
  core: EngineCore,
  actor: ThreadActor,
  checkoutId: CheckoutId,
  wt: Made,
  outcome: Outcome,
  skipped: string | null,
): Promise<void> {
  const identity = await core.ports.git.realPath(wt.path);
  await actor.step(async (s) => {
    const c = s.view.checkout;
    if (!c || c.id !== checkoutId || (c.setup !== "pending" && c.setup !== "running")) return;
    s.setCheckout({ ...c, ...wt, identity, setup: outcome.ok ? "done" : "failed" });
    s.view.thread = { ...s.thread, binding: { ...s.thread.binding, checkoutIdentity: identity } };
    await pinBase(s, actor, core);
    if (skipped) s.addItem({ type: "notice", turnId: null, notice: "info", text: skipped });
    if (!outcome.ok) {
      await stopFirstTurn(
        s,
        actor,
        `${outcome.reason} The message wasn't sent; send it again to go on anyway.`,
      );
    }
    s.tx.afterCommit(() => actor.kick());
  });
}

/** Recovery: the engine stopped while the setup command ran (its job ended with the engine). */
export async function setupInterrupted(
  core: EngineCore,
  threadId: ThreadId,
  checkoutId: CheckoutId,
): Promise<void> {
  const actor = core.actor(threadId);
  const c = (await actor.step((s) => s.view.checkout)).value;
  if (!c || c.id !== checkoutId || c.setup !== "running" || !c.path || !c.branch) return;
  const wt = { path: c.path, branch: c.branch, baseCommit: c.baseCommit ?? "" };
  const reason = "The engine stopped while the worktree's setup command ran.";
  await resolve(core, actor, checkoutId, wt, { ok: false, reason }, null);
}

/**
 * What a pending worktree starts from when recovery sets it up again: a hand-off's pinned snapshot,
 * a sibling attempt's original base (never the branch's tip, which may have moved on), else HEAD.
 * Null when that snapshot is gone: the setup then fails rather than start from other files.
 */
export async function pendingBase(
  core: Pick<EngineCore, "store">,
  thread: Pick<Thread, "lineage" | "taskId">,
): Promise<WorktreeBase | null> {
  const l = thread.lineage;
  const id =
    l.kind === "handoff"
      ? l.snapshotId
      : l.kind === "sibling"
        ? (await loadTask(core.store, thread.taskId))?.baseSnapshotId
        : null;
  if (!id) return "HEAD";
  const snap = await core.store.get<{ head: string; tree: string }>(
    "SELECT head, tree FROM snapshots WHERE id = ?",
    [id],
  );
  return snap ? { head: snap.head, tree: snap.tree } : null;
}

/** The task's base snapshot, which cumulative diffs start from. */
async function pinBase(s: ThreadStep, actor: ThreadActor, core: EngineCore): Promise<void> {
  const task = await loadTask(core.store, s.thread.taskId);
  if (!task || task.baseSnapshotId) return;
  const id = await snapshot(s, actor, "base");
  if (!id) return;
  s.track("task", task);
  s.put("task", { ...task, baseSnapshotId: id } satisfies Task);
}

async function fail(s: ThreadStep, actor: ThreadActor, checkoutId: CheckoutId, text: string) {
  const c = s.view.checkout;
  if (!c || c.id !== checkoutId || (c.setup !== "pending" && c.setup !== "running")) return;
  s.setCheckout({ ...c, setup: "failed" });
  await stopFirstTurn(s, actor, text);
}

/** A notice, and the queued first turn ends before anything was sent (T4). */
async function stopFirstTurn(s: ThreadStep, actor: ThreadActor, text: string): Promise<void> {
  s.addItem({ type: "notice", turnId: s.view.activeTurn?.id ?? null, notice: "info", text });
  const t = s.view.activeTurn;
  if (t?.status === "queued") await turnEvent(s, actor, t, { type: "stop", by: "user" });
}

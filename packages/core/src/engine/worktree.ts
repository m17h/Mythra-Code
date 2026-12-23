// Managed worktrees for threads. The checkout row is committed first, unresolved (setup pending,
// identity `pending:<id>`); Git creates the worktree after that commit. When the project has a
// setup command ("Before each worktree") and is trusted, it runs next, through mythra-spawn, with
// its output in the timeline (setup `running`, still unresolved). Then a step resolves the
// checkout and pins the task's base. Until then the thread's turn waits (T3). A failed setup stops
// that first turn before anything is sent; recovery makes a pending worktree again, from the start,
// and fails a setup the engine died in. A hand-off's worktree restores the source's pinned snapshot
// exactly, and a sibling attempt's the task's original base.
import type { CheckoutId, Item, Project, Task, Thread, ThreadId } from "@mythra/protocol";
import type { ThreadActor } from "./actor.ts";
import type { EngineCore } from "./core.ts";
import type { GitPort, WorktreeSetupResult } from "./ports.ts";
import { loadSettings, loadTask, parseDoc } from "./rows.ts";
import { startPoint } from "./start-point.ts";
import { baseSnapshot } from "./turn-snapshots.ts";
import { turnEvent } from "./turns.ts";
import type { ThreadStep } from "./view.ts";

/** Branch slugs are lower-case; a thread id's body is a ULID. */
function slugFor(threadId: string): string {
  return threadId.slice(threadId.indexOf("_") + 1).toLowerCase();
}

/**
 * A commit-ish; `branch`, a local branch's newest commit, here or on its remote; `snapshotOf`, a folder whose current snapshot the worktree starts from; or a pinned
 * snapshot's `head` and `tree` (a hand-off, a sibling attempt), restored exactly.
 */
export type WorktreeBase =
  string | { branch: string } | { snapshotOf: string } | { head: string; tree: string };

interface Made {
  path: string;
  branch: string;
  baseCommit: string;
}

type Outcome = { ok: true } | { ok: false; reason: string };

/** `again`: recovery makes it from the start, and what the cut-short try left goes first. */
export async function setupWorktree(
  core: EngineCore,
  threadId: ThreadId,
  checkoutId: CheckoutId,
  base: WorktreeBase | null,
  again?: { note: string | null },
): Promise<void> {
  const actor = core.actor(threadId);
  let where: { repo: string; root: string; slug: string } | null = null;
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
    where = { repo: project.path, root: settings.worktrees.root, slug: slugFor(threadId) };
    if (again) await git.clearCutWorktree(where);
    const start =
      typeof base === "string"
        ? { commit: base, note: null }
        : "branch" in base
          ? await startPoint(git, project.path, base.branch)
          : null;
    const made = start
      ? await git.createWorktree({ ...where, base: start.commit })
      : await restored(git, where, base as { snapshotOf: string } | { head: string; tree: string });
    const wt: Made = { path: made.path, branch: made.branch, baseCommit: made.baseCommit };
    const command = project.worktreeSetupCommand?.trim() || null;
    const canSetUp = core.ports.features.host.startWorktreeSetup !== undefined;
    let outcome: Outcome = { ok: true };
    const notes = [again?.note, start?.note].filter((n) => typeof n === "string");
    if (command && !project.trusted) {
      notes.push("The project isn't trusted, so its worktree setup command didn't run.");
    } else if (command && canSetUp) {
      const placed = await actor.step((s) => {
        const c = s.view.checkout;
        if (!c || c.id !== checkoutId || c.setup !== "pending") return false;
        s.setCheckout({ ...c, ...wt, setup: "running" });
        return true;
      });
      if (!placed.value) return;
      outcome = await runSetup(core, actor, { threadId, checkoutId, cwd: wt.path, command });
    }
    await resolve(core, actor, checkoutId, wt, outcome, notes);
  } catch (err) {
    core.log(`worktree for ${threadId} failed`, err);
    const message = err instanceof Error ? err.message : String(err);
    const text = `Mythra couldn't create the worktree: ${message}`;
    const failed = await actor
      .step((s) => fail(s, actor, checkoutId, text))
      .catch((e) => core.log("worktree failure step", e));
    // Its row names no folder, so nothing would list or remove what the try left on disk.
    if (failed?.value === "" && where) {
      await core.ports.git
        .clearCutWorktree(where)
        .catch((e) => core.log(`clearing what's left of ${threadId}'s worktree failed`, e));
    }
  }
}

/** A worktree with exactly the files of a snapshot. */
async function restored(
  git: GitPort,
  where: { repo: string; root: string; slug: string },
  base: { snapshotOf: string } | { head: string; tree: string },
): Promise<Made> {
  if ("tree" in base) {
    if (!git.restoreWorktree) {
      throw new Error("this engine can't restore a snapshot into a worktree");
    }
    return git.restoreWorktree({ ...where, head: base.head, tree: base.tree });
  }
  if (!git.forkWorktree) throw new Error("this engine can't fork a worktree from a snapshot");
  return git.forkWorktree({ ...where, from: base.snapshotOf });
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
  notes: readonly string[],
): Promise<void> {
  const identity = await core.ports.git.realPath(wt.path);
  await actor.step(async (s) => {
    const c = s.view.checkout;
    if (!c || c.id !== checkoutId || (c.setup !== "pending" && c.setup !== "running")) return;
    s.setCheckout({ ...c, ...wt, identity, setup: outcome.ok ? "done" : "failed" });
    s.view.thread = { ...s.thread, binding: { ...s.thread.binding, checkoutIdentity: identity } };
    await pinBase(s, actor, core);
    for (const text of notes) s.addItem({ type: "notice", turnId: null, notice: "info", text });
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
  await resolve(core, actor, checkoutId, wt, { ok: false, reason }, []);
}

/**
 * What a pending worktree starts from when recovery makes it again, as when it was asked for: a
 * hand-off's pinned snapshot; a sibling attempt's original base (never the branch's tip, which may
 * have moved on); the folder of the thread that started a sub-agent or launched a thread; else the task's branch, or HEAD.
 * Null when that snapshot is gone: the setup then fails rather than start from other files. A launch
 * doesn't record which of its launcher's files were meant, so `note` says which it got.
 */
export async function pendingBase(
  core: { store: EngineCore["store"]; ports: Pick<EngineCore["ports"], "git"> },
  thread: Pick<Thread, "id" | "lineage" | "taskId">,
): Promise<{ base: WorktreeBase | null; note: string | null }> {
  const l = thread.lineage;
  const pinned =
    l.kind === "handoff"
      ? l.snapshotId
      : l.kind === "sibling"
        ? (await loadTask(core.store, thread.taskId))?.baseSnapshotId
        : null;
  if (pinned) {
    const snap = await core.store.get<{ head: string; tree: string }>(
      "SELECT head, tree FROM snapshots WHERE id = ?",
      [pinned],
    );
    return { base: snap ? { head: snap.head, tree: snap.tree } : null, note: null };
  }
  const from = await core.store.get<{ path: string; base: string; launched: number }>(
    `SELECT json_extract(c.doc, '$.path') AS path, x.base, x.launched
       FROM (SELECT parent_thread_id AS starter, coalesce(base_kind, 'snapshot') AS base,
                    0 AS launched, created_at
               FROM delegated_tasks WHERE child_thread_id = ?
             UNION ALL
             SELECT launcher_thread_id, 'snapshot', 1, created_at
               FROM thread_launches WHERE thread_id = ?) x
       JOIN threads t ON t.id = x.starter
       JOIN checkouts c ON c.id = t.checkout_id
      ORDER BY x.created_at LIMIT 1`,
    [thread.id, thread.id],
  );
  if (!from?.path) {
    const branch = (await loadTask(core.store, thread.taskId))?.baseBranch;
    return { base: branch ? { branch } : "HEAD", note: null };
  }
  if (from.base === "head") {
    return { base: (await core.ports.git.commitInfo(from.path, "HEAD")).id, note: null };
  }
  const note = from.launched
    ? "The engine stopped while this worktree was being made, so it was made again, with the launching thread's files as they were then."
    : null;
  return { base: { snapshotOf: from.path }, note };
}

/** The task's base snapshot, which cumulative diffs start from. */
async function pinBase(s: ThreadStep, actor: ThreadActor, core: EngineCore): Promise<void> {
  const task = await loadTask(core.store, s.thread.taskId);
  if (!task || task.baseSnapshotId) return;
  const id = await baseSnapshot(s, actor);
  if (!id) return;
  s.track("task", task);
  s.put("task", { ...task, baseSnapshotId: id } satisfies Task);
}

/** Settles a setup that failed. The worktree's folder as recorded, or null when it was settled before. */
async function fail(
  s: ThreadStep,
  actor: ThreadActor,
  checkoutId: CheckoutId,
  text: string,
): Promise<string | null> {
  const c = s.view.checkout;
  if (!c || c.id !== checkoutId || (c.setup !== "pending" && c.setup !== "running")) return null;
  s.setCheckout({ ...c, setup: "failed" });
  await stopFirstTurn(s, actor, text);
  return c.path;
}

/** A notice, and the queued first turn ends before anything was sent (T4). */
async function stopFirstTurn(s: ThreadStep, actor: ThreadActor, text: string): Promise<void> {
  s.addItem({ type: "notice", turnId: s.view.activeTurn?.id ?? null, notice: "info", text });
  const t = s.view.activeTurn;
  if (t?.status === "queued") await turnEvent(s, actor, t, { type: "stop", by: "user" });
}

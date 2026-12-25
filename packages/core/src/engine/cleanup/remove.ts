// `cleanup.remove` (protocol.md §5.3b): takes the selected threads, then the selected projects, out
// of Mythra and reports every one that stays, with why. Nothing is stopped: a thread with work going
// on stays. The folders that go are a thread's managed worktree (through Git, which removes only one
// Mythra made) and a chat's own folder, when no other thread uses them; the user's folders never.
// Each thread commits on its own; the receipt commits last with the projects, so a resend after it
// gets the same answer, and one after a crash runs again: what's removed by then counts as removed.
import { existsSync } from "node:fs";
import { isGitError } from "@mythra/git";
import type {
  Checkout,
  CleanupBlocked,
  CleanupResult,
  CleanupTarget,
  ErrorCode,
} from "@mythra/protocol";
import { isChats } from "../chats.ts";
import type { EngineCore } from "../core.ts";
import { EngineError, invalidState, toEngineError } from "../errors.ts";
import { acquireGitOp, fromGitError, releaseGitOp } from "../git-ops.ts";
import { type Handled, type HandlerCtx, onGlobal } from "../handlers/context.ts";
import { queueCommand } from "../queue.ts";
import { loadCheckout, loadProject } from "../rows.ts";
import { turnEvent } from "../turns.ts";
import { putAggregate, type Tx } from "../tx.ts";
import { deleteChatFolder } from "./folders.ts";
import {
  blockedReason,
  type Folder,
  loadRoot,
  lossOf,
  planThread,
  type ThreadPlan,
} from "./plan.ts";

type ThreadTarget = Extract<CleanupTarget, { type: "thread" }>;
type ProjectTarget = Extract<CleanupTarget, { type: "project" }>;

const BLOCKED: Record<CleanupBlocked, [ErrorCode, string]> = {
  waiting: ["THREAD_BUSY", "It's waiting on you. Answer or stop it, then remove it."],
  running: ["THREAD_BUSY", "It's still working. Stop it, then remove it."],
  checks: ["THREAD_BUSY", "Checks are running in it. Cancel them, then remove it."],
  run: ["THREAD_BUSY", "A Run session or terminal is open in it. Stop it, then remove it."],
  setup: ["THREAD_BUSY", "Its worktree is still being set up."],
  quarantined: ["CHECKOUT_QUARANTINED", "An agent from before a restart may still write here."],
  busy: ["LEASE_BUSY", "Another Git operation is using its worktree."],
};

const stays = (code: ErrorCode, reason: string) => new EngineError(code, reason);

class Tally {
  readonly result: CleanupResult = {
    removed: { projects: 0, threads: 0 },
    notRemoved: [],
    keptBranches: [],
    freedBytes: 0,
  };

  stays(t: CleanupTarget, err: unknown): void {
    const e = toEngineError(err);
    // Ours and the engine's refusals say what happened; anything else gets a plain lead-in.
    const reason = err instanceof EngineError ? e.message : `Something went wrong: ${e.message}`;
    this.result.notRemoved.push({ type: t.type, id: t.id, code: e.code, reason });
  }
}

/** Every user of a folder that goes is in the plan, so no turn can take its lease meanwhile. */
async function takeLeases(core: EngineCore, plan: ThreadPlan, opId: string): Promise<Folder[]> {
  const held: Folder[] = [];
  try {
    for (const f of plan.folders) {
      await core
        .actor(f.owner)
        .step((s) => acquireGitOp(s, core.store, f.checkout, "remove", opId));
      held.push(f);
    }
  } catch (err) {
    await freeLeases(core, held, new Set(), opId);
    const code = toEngineError(err).code;
    if (code === "LEASE_BUSY" || code === "CHECKOUT_QUARANTINED") {
      throw stays(...BLOCKED[code === "LEASE_BUSY" ? "busy" : "quarantined"]);
    }
    throw err;
  }
  return held;
}

/** Frees the Git-op leases; a folder that's gone gets its checkout marked removed. */
async function freeLeases(
  core: EngineCore,
  held: readonly Folder[],
  gone: ReadonlySet<Folder>,
  opId: string,
) {
  const wake = (identity: string) => core.wakeLeaseWaiters(identity);
  for (const f of held) {
    await core.actor(f.owner).step(async (s) => {
      await releaseGitOp(s, core.store, f.checkout, opId, wake);
      if (!gone.has(f)) return;
      const inView = s.view.checkout?.id === f.checkout.id;
      const now = inView ? s.view.checkout : await loadCheckout(core.store, f.checkout.id);
      if (!now || now.removedAt) return;
      const next: Checkout = { ...now, removedAt: s.at };
      if (inView) s.setCheckout(next);
      else s.put("checkout", next);
    });
  }
}

/** Deletes a folder that goes; Git refuses a worktree Mythra didn't make, or one with changes. */
async function deleteFolder(
  core: EngineCore,
  f: Folder,
  repo: string,
  discard: boolean,
  tally: Tally,
) {
  if (f.kind === "chat") {
    await deleteChatFolder(f.checkout.path).catch((err: unknown) => {
      throw stays("INTERNAL", `Couldn't delete its folder: ${String(err)}`);
    });
    return;
  }
  try {
    const r = await core.ports.git.removeWorktree({
      repo,
      path: f.checkout.path,
      discardUncommitted: discard,
    });
    tally.result.freedBytes += r.freedBytes;
    if (r.branch.name && !r.branch.deleted) tally.result.keptBranches.push(r.branch.name);
  } catch (err) {
    if (isGitError(err, "not-found")) return; // gone already: removed by hand, or a resend
    const e = fromGitError(err);
    throw e.code === "INVALID_STATE" && isGitError(err, "dirty")
      ? stays("INVALID_STATE", "It has changes that weren't kept.")
      : stays(e.code, `Couldn't delete its worktree: ${e.message}`);
  }
}

/** Deepest first, the root last: archived and marked removed; a queued turn is cancelled (T4). */
async function markRemoved(core: EngineCore, plan: ThreadPlan): Promise<void> {
  for (const t of plan.threads) {
    const actor = core.actor(t.id);
    await actor.step(async (s) => {
      if (s.thread.removedAt) return;
      const turn = s.view.activeTurn;
      if (turn && turn.status !== "queued") {
        throw stays(
          "THREAD_BUSY",
          t.id === plan.root.id
            ? "It started working again."
            : "One of its sub-agents started working again.",
        );
      }
      s.view.thread = { ...s.thread, state: "archived", removedAt: s.at };
      if (turn) await turnEvent(s, actor, turn, { type: "threadArchived" }, { strict: true });
      for (const q of [...s.view.queue]) {
        if (q.state === "pending" || q.state === "held") {
          queueCommand(s, actor, q.id, q.rev, { type: "remove" });
        }
      }
    });
  }
}

async function removeThread(core: EngineCore, opId: string, t: ThreadTarget, tally: Tally) {
  const root = await loadRoot(core, t.id);
  if (!root) {
    throw stays("NOT_FOUND", "Mythra doesn't know this thread. A sub-agent goes with its thread.");
  }
  if (root.removedAt) return; // removed already: a resend after a crash
  if (root.rev !== t.rev) {
    throw stays("REVISION_CONFLICT", "It changed since you looked. Look again, then remove it.");
  }
  const plan = await planThread(core, root);
  const blocked = await blockedReason(core, plan);
  if (blocked) throw stays(...BLOCKED[blocked]);
  const loses = t.discard ? null : await lossOf(core, plan);
  if (loses) {
    throw stays(
      "INVALID_STATE",
      loses.kind === "files"
        ? "Its folder has files nobody kept."
        : "It has changes that weren't kept.",
    );
  }
  const project = await loadProject(core.store, root.projectId);
  // A project folder that's gone (moved or deleted by hand) leaves its worktrees where they are.
  const repo = project && existsSync(project.path) ? project.path : null;
  const folders = plan.folders.filter((f) => f.kind === "chat" || repo !== null);
  const held = await takeLeases(core, { ...plan, folders }, opId);
  const gone = new Set<Folder>();
  try {
    // No turn runs in them (checked above), but an idle provider process may sit in a folder.
    // quirk: PLATFORM-028
    await Promise.all(plan.threads.map((x) => core.actor(x.id).runner.closeIdle()));
    for (const f of folders) {
      await deleteFolder(core, f, repo ?? "", t.discard === true, tally);
      gone.add(f);
    }
    await markRemoved(core, plan);
  } finally {
    await freeLeases(core, held, gone, opId);
  }
}

async function removeProject(core: EngineCore, tx: Tx, t: ProjectTarget): Promise<void> {
  const p = await loadProject(core.store, t.id);
  if (!p) throw stays("NOT_FOUND", "Mythra doesn't know this project.");
  if (p.state === "removed") return;
  if (isChats(p)) throw invalidState("chats", "Chats stay. Select the chats in it instead.");
  if (p.rev !== t.rev) {
    throw stays("REVISION_CONFLICT", "It changed since you looked. Look again, then remove it.");
  }
  const left = await core.store.get<{ n: number }>(
    `SELECT count(*) AS n FROM threads WHERE project_id = ? AND parent_thread_id IS NULL
       AND json_extract(doc, '$.removedAt') IS NULL`,
    [p.id],
  );
  const n = left?.n ?? 0;
  if (n > 0)
    throw invalidState("threads", n === 1 ? "A thread in it stays." : `${n} threads in it stay.`);
  putAggregate(tx, "project", { ...p, state: "removed" }, p.rev);
}

export async function cleanupRemove(
  ctx: HandlerCtx,
  a: { targets: CleanupTarget[] },
): Promise<Handled> {
  const { core } = ctx;
  const tally = new Tally();
  const seen = new Set<string>();
  const targets = a.targets.filter((t) => !seen.has(t.id) && seen.add(t.id));
  for (const t of targets) {
    if (t.type !== "thread") continue;
    try {
      await removeThread(core, ctx.cmd.id, t, tally);
      tally.result.removed.threads += 1;
    } catch (err) {
      tally.stays(t, err);
    }
  }
  return onGlobal(ctx, async (tx) => {
    for (const t of targets) {
      if (t.type !== "project") continue;
      try {
        await removeProject(core, tx, t);
        tally.result.removed.projects += 1;
      } catch (err) {
        tally.stays(t, err);
      }
    }
    tx.result = tally.result;
  });
}

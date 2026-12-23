// Thread commands: create (shared project folder, existing checkout or managed worktree), update,
// archive, release a hold, and drafts.
import type {
  BindingInput,
  Checkout,
  CheckoutId,
  Draft,
  Project,
  Task,
  TaskPlanItem,
  Thread,
  ThreadId,
  ThreadTitleSource,
  TurnInput,
} from "@mythra/protocol";
import { FREE_LEASE } from "../../lifecycle/lease.ts";
import {
  ATTACHMENT_OWNER,
  holdAttachments,
  requireImages,
  verifyAttachments,
  verifyInput,
} from "../../visuals/attachments.ts";
import { mergeBindingInput, rebind, refuseAccountMove, resolveBinding } from "../binding.ts";
import type { EngineCore } from "../core.ts";
import { checkRev, invalidState, notFound } from "../errors.ts";
import { hasCommit, NO_COMMIT } from "../first-commits.ts";
import { leaseView } from "../leases.ts";
import { dispatchQueue, enqueueInStep, reachedBudget } from "../queue.ts";
import { loadCheckout, loadDraft, loadProject, parseDoc } from "../rows.ts";
import { createTurnInStep } from "../turn-create.ts";
import { turnEvent } from "../turns.ts";
import { putAggregate, putDraft, type Tx } from "../tx.ts";
import { ThreadStep } from "../view.ts";
import { setupWorktree } from "../worktree.ts";
import { type HandlerCtx, type HandlerTable, onGlobal, onThread } from "./context.ts";

type CheckoutChoice =
  | { kind: "newWorktree"; baseRef?: string }
  | { kind: "projectFolder" }
  | { kind: "existing"; checkoutId: CheckoutId };

interface CreateArgs {
  projectId: string;
  binding: BindingInput;
  checkout: CheckoutChoice;
  title?: string;
  message?: TurnInput;
}

/** The checkout a new thread works in; a worktree is only its row here (`setupWorktree` makes it). */
export async function pickCheckout(
  ctx: HandlerCtx,
  project: Project,
  choice: CheckoutChoice,
  at: string,
): Promise<{ checkout: Checkout; isNew: boolean }> {
  const { store, ports } = ctx.core;
  const fresh = (c: Omit<Checkout, "id" | "rev" | "projectId" | "lease" | "createdAt">) => ({
    checkout: {
      id: ports.ids.next("CheckoutId"),
      rev: 0,
      projectId: project.id,
      lease: leaseView(FREE_LEASE),
      createdAt: at,
      ...c,
    },
    isNew: true,
  });
  if (choice.kind === "existing") {
    const c = await loadCheckout(store, choice.checkoutId);
    if (!c || c.projectId !== project.id) throw notFound("checkout", choice.checkoutId);
    if (c.removedAt) throw invalidState("checkoutRemoved", "that worktree was removed");
    return { checkout: c, isNew: false };
  }
  if (choice.kind === "projectFolder") {
    const c = parseDoc<Checkout>(
      await store.get("SELECT doc FROM checkouts WHERE project_id = ? AND kind = 'projectFolder'", [
        project.id,
      ]),
    );
    if (c) return { checkout: c, isNew: false };
    const identity = await ports.git.realPath(project.path);
    return fresh({ kind: "projectFolder", path: project.path, identity, setup: "none" });
  }
  if (project.kind !== "git") throw invalidState(project.kind, "worktrees need a Git project");
  const made = fresh({ kind: "worktree", path: "", identity: "", setup: "pending" });
  made.checkout.identity = `pending:${made.checkout.id}`;
  return made;
}

const IN_THE_FOLDER =
  "Working in the project folder: this repository has no commits yet, so there's nothing to make a separate copy from.";

// quirk: GIT-019
/**
 * Where a new thread can work now. A worktree starts from a commit, so in a repository without one
 * the thread gets the project folder, and `note` says so; a base named there has to exist, or it's
 * refused. A repository that can't be read is left for `setupWorktree` to report. `has`: whether there's
 * a commit, when it was read.
 */
async function placeThread(
  core: EngineCore,
  projectId: string,
  choice: CheckoutChoice,
): Promise<{ choice: CheckoutChoice; note?: string; has?: boolean | undefined }> {
  const { git } = core.ports;
  if (choice.kind === "existing") return { choice };
  const project = await loadProject(core.store, projectId);
  if (project?.kind !== "git") return { choice };
  const has = await hasCommit(git, project.path);
  if (choice.kind !== "newWorktree" || has !== false) return { choice, has };
  if (choice.baseRef === undefined) {
    return { choice: { kind: "projectFolder" }, note: IN_THE_FOLDER, has };
  }
  await git.commitInfo(project.path, choice.baseRef).catch(() => {
    throw invalidState("unborn", NO_COMMIT);
  });
  return { choice, has };
}

/** The first line of a message, as a thread's first title; null when it has none. */
export function firstMessageTitle(text: string | undefined): string | null {
  const first = text?.split(/\r?\n/)[0]?.trim();
  return first ? first.slice(0, 80) : null;
}

function titleOf(a: { title?: string; message?: TurnInput }): {
  title: string;
  titleSource: ThreadTitleSource;
} {
  if (a.title !== undefined) return { title: a.title, titleSource: "user" };
  const first = firstMessageTitle(a.message?.text);
  return first
    ? { title: first, titleSource: "firstMessage" }
    : { title: "New task", titleSource: "placeholder" };
}

/** A root thread to write: its project and checkout, and what `thread.create` was given. */
export interface RootThread {
  project: Project;
  checkout: Checkout;
  /** The checkout is new in this transaction. */
  isNew: boolean;
  binding: BindingInput;
  title?: string;
  /** Already verified (`verifyInput`). */
  message?: TurnInput;
  /** Chosen before the lane (a chat's folder is named after it); a new id when absent. */
  threadId?: ThreadId;
  /** The plan item it does (`plan.dispatch`). */
  planItem?: TaskPlanItem;
  /** Something to say once in the new thread, after its first message. */
  note?: string;
}

/**
 * Writes a root thread in `tx`: its task, its checkout when new, and its first turn, or a held
 * queue entry when a paid first message is over a reached budget (Q1b).
 */
export function writeRootThread(core: EngineCore, tx: Tx, at: string, r: RootThread) {
  const { project, checkout } = r;
  const ids = core.ports.ids;
  const binding = resolveBinding(core.ports.providers, r.binding, checkout);
  requireImages(core.ports, binding.provider, r.message);
  const threadId = r.threadId ?? ids.next("ThreadId");
  const taskId = ids.next("TaskId");
  const itemId = ids.next("ItemId");
  const { title, titleSource } = titleOf(r);
  const task: Task = {
    id: taskId,
    rev: 0,
    projectId: project.id,
    title,
    state: "open",
    baseSnapshotId: null,
    request: { itemId, text: r.message?.text ?? "" },
    ...(r.planItem ? { planItem: r.planItem } : {}),
    createdAt: at,
  };
  const thread: Thread = {
    id: threadId,
    rev: 0,
    projectId: project.id,
    taskId,
    label: "A",
    title,
    titleSource,
    binding,
    checkoutId: checkout.id,
    lineage: { kind: "root" },
    state: "open",
    review: "unreviewed",
    activity: "idle",
    hold: null,
    activeTurnId: null,
    latestReceiptId: null,
    createdAt: at,
    updatedAt: at,
  };
  const view = {
    thread,
    project,
    checkout,
    activeTurn: null,
    requests: [],
    queue: [],
    latestTurn: null,
  };
  const env = { hostId: core.hostId, next: ids.next.bind(ids) };
  const s = new ThreadStep({ view, maxItemSeq: 0, maxTurnSeq: 0 }, env, at, true);
  if (r.isNew) s.create("checkout", checkout);
  s.create("task", task);
  const actor = core.actor(threadId);
  const reached = r.message ? reachedBudget(core.ports, binding, threadId) : null;
  if (r.message && reached !== null) enqueueInStep(s, r.message, binding, reached);
  const turn =
    r.message && reached === null
      ? createTurnInStep(s, actor, { input: r.message, origin: "user", binding, itemId })
      : null;
  if (r.note) s.addItem({ type: "notice", turnId: null, notice: "info", text: r.note });
  const built = s.finish();
  tx.write(...built.writes);
  for (const [i, c] of built.changes.entries()) tx.change(c, built.routes[i] ?? []);
  Object.assign(tx.revs, built.revs);
  for (const h of built.hooks) tx.afterCommit(h);
  return { taskId, threadId, turnId: turn?.id ?? null };
}

async function createThread(ctx: HandlerCtx, args: CreateArgs) {
  const message = await verifyInput(ctx.core.ports.blobs, args.message);
  const { choice, note, has } = await placeThread(ctx.core, args.projectId, args.checkout);
  return onGlobal(ctx, async (tx, at) => {
    const { core } = ctx;
    let project = await loadProject(core.store, args.projectId);
    if (!project) throw notFound("project", args.projectId);
    if (project.state !== "ready") throw invalidState(project.state, "the project isn't ready");
    if (has !== undefined && has !== project.hasCommit) {
      project = putAggregate(tx, "project", { ...project, hasCommit: has }, project.rev);
    }
    const { checkout, isNew } = await pickCheckout(ctx, project, choice, at);
    const made = writeRootThread(core, tx, at, {
      project,
      checkout,
      isNew,
      binding: args.binding,
      ...(args.title === undefined ? {} : { title: args.title }),
      ...(message ? { message } : {}),
      ...(note ? { note } : {}),
    });
    if (choice.kind === "newWorktree") {
      const base = choice.baseRef ?? "HEAD";
      tx.afterCommit(() => setupWorktree(core, made.threadId, checkout.id, base));
    }
    tx.result = made;
  });
}

export const threadHandlers: HandlerTable = {
  "thread.create": createThread,

  "thread.update": (
    ctx,
    a: { threadId: string; title?: string; binding?: Partial<BindingInput> },
  ) =>
    onThread(ctx, a.threadId, (s) => {
      checkRev(s.thread.rev, ctx.expectRev);
      // A user rename is never overwritten by a generated title (M3.22).
      let thread: Thread =
        a.title === undefined ? s.thread : { ...s.thread, title: a.title, titleSource: "user" };
      if (a.binding) {
        const { providers } = ctx.core.ports;
        const input = mergeBindingInput(providers, thread, a.binding);
        // Another account for a conversation goes through `thread.continueOnAccount`, which
        // carries the conversation; here only a thread with nothing to carry changes account.
        refuseAccountMove(s.thread, input);
        thread = rebind(thread, resolveBinding(providers, input, s.view.checkout));
      }
      s.view.thread = thread;
    }),

  "thread.archive": (ctx, a: { threadId: string; archived: boolean }) =>
    onThread(ctx, a.threadId, async (s, actor) => {
      checkRev(s.thread.rev, ctx.expectRev);
      const t = s.view.activeTurn;
      if (a.archived) {
        if (t && t.status !== "queued") throw invalidState(t.status, "stop the running turn first");
        // Archived first, so ending the queued turn (T4) doesn't hand over to the queue.
        s.view.thread = { ...s.thread, state: "archived" };
        if (t) await turnEvent(s, actor, t, { type: "threadArchived" }, { strict: true });
        // Nothing more is sent from here: its provider process needn't stay.
        s.tx.afterCommit(() => actor.runner.closeIdle());
        return;
      }
      if (s.thread.state !== "archived") {
        throw invalidState(s.thread.state, "the thread isn't archived");
      }
      s.view.thread = { ...s.thread, state: "open" };
      dispatchQueue(s, actor);
    }),

  "thread.releaseHold": (ctx, a: { threadId: string }) =>
    onThread(ctx, a.threadId, (s, actor) => {
      checkRev(s.thread.rev, ctx.expectRev);
      const hold = s.thread.hold;
      if (!hold) throw invalidState("none", "the thread has no hold");
      if (hold.reason === "deliveryUnknown") {
        throw invalidState(hold.reason, "resolve the unresolved turn instead (turn.resolve)");
      }
      if (hold.reason === "checkoutQuarantined") {
        throw invalidState(hold.reason, "resolve the checkout's quarantine first");
      }
      s.view.thread = { ...s.thread, hold: null };
      if (s.view.activeTurn?.status === "queued") s.tx.afterCommit(() => actor.kick());
      else dispatchQueue(s, actor);
    }),

  /** The draft holds its images (`blob_refs`), so they survive blob GC and a reload. */
  "draft.set": async (
    ctx,
    a: { threadId: string } & Pick<Draft, "text" | "attachments" | "feedback">,
  ) => {
    const attachments = await verifyAttachments(ctx.core.ports.blobs, a.attachments);
    return onThread(ctx, a.threadId, async (s) => {
      const prev = await loadDraft(ctx.core.store, a.threadId);
      const draft: Draft = {
        threadId: s.thread.id,
        draftRev: (prev?.draftRev ?? 0) + 1,
        text: a.text,
        attachments,
        ...(a.feedback?.length ? { feedback: a.feedback } : {}),
        updatedAt: s.at,
        updatedBy: ctx.cmd.principal.id,
      };
      putDraft(s.tx, draft);
      const owner = { type: ATTACHMENT_OWNER.draft, id: s.thread.id };
      holdAttachments(s.tx, owner, attachments, s.at, { replace: true });
      s.tx.result = { draftRev: draft.draftRev };
    });
  },
};

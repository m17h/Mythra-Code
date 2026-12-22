// attempt.tryAnother (protocol.md §6, product.md §2.11): a sibling attempt at the same task, by any
// provider and model. One step on the source thread's actor writes the new thread (lineage
// `sibling`, the next free letter) with the task's original first message, attachments and skills
// included. After the commit its own worktree is restored to the task's original base exactly: the
// tree the first attempt started from, never the branch's tip or the source's files.
//
// The base is a pinned snapshot, so the source's checkout isn't read and no lease is taken on it: a
// sibling can start while the source still runs. It never sees the source's conversation. Criteria
// belong to the task, not to a thread, so every sibling is held to the same ones with nothing copied.
import type { BindingInput, Task, Thread, ThreadId, TurnInput } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, invalidState, notFound } from "../engine/errors.ts";
import { type HandlerCtx, type HandlerTable, onThread } from "../engine/handlers/context.ts";
import { loadTask, parseDocs } from "../engine/rows.ts";
import { mergeTx } from "../engine/tx.ts";
import type { ThreadStep } from "../engine/view.ts";
import { setupWorktree } from "../engine/worktree.ts";
import { verifyInput } from "../visuals/attachments.ts";
import { buildAttempt, firstStart } from "./new-attempt.ts";

interface TryArgs {
  sourceThreadId: ThreadId;
  binding: BindingInput;
}

export const siblingHandlers: HandlerTable = {
  "attempt.tryAnother": (ctx, a: TryArgs) =>
    onThread(ctx, a.sourceThreadId, (s) => tryAnother(ctx, s, a)),
};

async function tryAnother(ctx: HandlerCtx, s: ThreadStep, a: TryArgs): Promise<void> {
  const { core } = ctx;
  const { project, activeTurn } = s.view;
  const source = s.thread;
  if (source.lineage.kind === "child") {
    throw invalidState("child", "A sub-agent's work is part of the thread that started it.");
  }
  if (project.kind !== "git") {
    throw new EngineError("NOT_GIT", "Another attempt works in its own worktree, which needs Git.");
  }
  if (project.state !== "ready") throw invalidState(project.state, "The project isn't ready.");
  const task = await loadTask(core.store, source.taskId);
  if (!task) throw notFound("task", source.taskId);
  checkRev(task.rev, ctx.expectRev);
  const attempts = parseDocs<Thread>(
    await core.store.all("SELECT doc FROM threads WHERE task_id = ? ORDER BY created_at, id", [
      task.id,
    ]),
  );
  const first = attempts.find((t) => t.lineage.kind === "root") ?? source;
  const base = await originalBase(core, task, first);
  const input = await originalRequest(core, first);
  const label = nextLetter(attempts.map((t) => t.label));
  const commit = base.head.slice(0, 7);

  const made = buildAttempt(core, {
    source: s.view,
    label,
    binding: a.binding,
    checkout: "newWorktree",
    lineage: { kind: "sibling", of: source.id },
    notice: {
      type: "notice",
      turnId: null,
      notice: "info",
      text: `Another approach to attempt ${first.label}'s request, from the same starting point (${commit}). This agent can't see the other attempts.`,
      refs: [{ type: "thread", id: source.id }],
    },
    input,
    origin: "user",
    at: s.at,
  });
  const t = made.thread;
  const agent = core.ports.providers.info(t.binding.provider)?.displayName ?? t.binding.provider;
  s.addItem({
    type: "notice",
    turnId: activeTurn?.id ?? null,
    notice: "info",
    text: `Attempt ${label} started on ${agent} · ${t.binding.model}, with the same request and starting point (${commit}).`,
    refs: [{ type: "thread", id: t.id }],
  });
  // Always written, so its revision settles which of two clicks made the attempt (the other is
  // refused), and a task given up on is open again once something works on it.
  s.track("task", task);
  s.put("task", {
    ...task,
    baseSnapshotId: base.id,
    state: task.state === "abandoned" ? "open" : task.state,
  });
  mergeTx(s.tx, made.step.finish());
  const checkoutId = made.checkout?.id;
  if (checkoutId) {
    const from = { head: base.head, tree: base.tree };
    s.tx.afterCommit(() => setupWorktree(core, t.id, checkoutId, from));
  }
  s.tx.result = { threadId: t.id, turnId: made.turn?.id ?? null };
}

/** The snapshot the task's first attempt started from: every attempt starts there and is diffed to it. */
async function originalBase(core: EngineCore, task: Task, first: Thread) {
  if (await startedWithoutCommit(core, first.id)) {
    throw invalidState(
      "unborn",
      "This task started before its repository had a commit, so there's no starting point another attempt could go back to.",
    );
  }
  const id = task.baseSnapshotId ?? (await firstStart(core.store, first.id));
  if (!id) {
    throw invalidState("noBase", `Attempt ${first.label} hasn't started yet, so there's no base.`);
  }
  const snap = await core.store.get<{ head: string; tree: string }>(
    "SELECT head, tree FROM snapshots WHERE id = ?",
    [id],
  );
  if (!snap) {
    throw invalidState("baseGone", "The files this task started from aren't kept any more.");
  }
  return { id, head: snap.head, tree: snap.tree };
}

// quirk: GIT-019
/**
 * Whether an attempt's first run started in a repository without commits: nothing was pinned then, and
 * a later run's snapshot already holds what the attempt changed. (A worktree has its base pinned.)
 */
async function startedWithoutCommit(core: EngineCore, threadId: ThreadId): Promise<boolean> {
  const row = await core.store.get<{ pinned: number }>(
    `SELECT json_extract(t.doc, '$.startSnapshotId') IS NOT NULL AS pinned FROM turns t
       JOIN threads x ON x.id = t.thread_id
       JOIN checkouts c ON c.id = x.checkout_id AND c.kind = 'projectFolder'
       WHERE t.thread_id = ? AND t.started_at IS NOT NULL ORDER BY t.seq LIMIT 1`,
    [threadId],
  );
  return row?.pinned === 0;
}

/** The task's first message as it was sent (or is still queued), with its images and skills. */
async function originalRequest(core: EngineCore, first: Thread): Promise<TurnInput> {
  const row = await core.store.get<{ input: string }>(
    `SELECT json_extract(doc, '$.input') AS input FROM turns WHERE thread_id = ?
       ORDER BY seq LIMIT 1`,
    [first.id],
  );
  if (!row) throw invalidState("noRequest", "This task has no message to try again yet.");
  return verifyInput(core.ports.blobs, JSON.parse(row.input) as TurnInput);
}

/** The next letter no attempt has: A, B, … Z, AA. A hand-off's `A2` belongs to its letter. */
export function nextLetter(labels: readonly string[]): string {
  const used = new Set(labels.map((l) => l.replace(/\d+$/, "")));
  for (let n = 0; ; n++) {
    const letter = letterAt(n);
    if (!used.has(letter)) return letter;
  }
}

function letterAt(n: number): string {
  const last = String.fromCharCode(65 + (n % 26));
  return n < 26 ? last : letterAt(Math.floor(n / 26) - 1) + last;
}

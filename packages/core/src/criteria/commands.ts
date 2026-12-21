// The done-criteria commands (protocol.md §5.4, lifecycle.md §9.4 V1-V3 and V5-V7). They run on the
// global lane, where the engine's own verdicts are written too, so neither can pass the other. A
// command that names a tree reads the files before it enters the lane.
import {
  type CheckId,
  type Criterion,
  type CriterionEvaluation,
  type CriterionId,
  type CriterionKind,
  type EvaluationId,
  type ItemId,
  type Task,
  type TaskId,
  type Thread,
  type ThreadId,
  verdictOf,
} from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { checkRev, EngineError, fromRejection, notFound } from "../engine/errors.ts";
import { type HandlerCtx, type HandlerTable, onGlobal } from "../engine/handlers/context.ts";
import { loadCriterion, loadTask, loadThread } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import { type LiveFiles, UNKNOWN_FILES } from "../evidence/live-trees.ts";
import { freshVerdict, knownFilesOf, readFiles, VERDICTS } from "../evidence/read.ts";
import {
  type CriterionEvent,
  type CriterionState,
  reduceCriterion,
} from "../lifecycle/criterion.ts";
import { type Asker, linkCheck, loadCheck, pinCriterion, tidy } from "./pin.ts";
import { addVerdict, markRevoked, putCriterion } from "./records.ts";

interface PinArgs {
  taskId: TaskId;
  kind: CriterionKind;
  text: string;
  sourceItemId?: ItemId;
  checkId?: CheckId;
}
interface EditArgs {
  criterionId: CriterionId;
  text: string;
  checkId?: CheckId | null;
}
interface JudgeArgs {
  criterionId: CriterionId;
  threadId: ThreadId;
  tree: string;
}

export const criteriaHandlers: HandlerTable = {
  "criteria.pin": async (ctx, a: PinArgs) => {
    const by = user(ctx);
    return onGlobal(ctx, async (tx, at) => {
      const task = await loadTask(ctx.core.store, a.taskId);
      if (!task) throw notFound("task", a.taskId);
      checkRev(task.rev, ctx.expectRev);
      const { taskId: _, ...pin } = a;
      tx.result = { criterionId: (await pinCriterion(ctx.core, tx, { ...pin, task }, by, at)).id };
    });
  },

  "criteria.edit": async (ctx, a: EditArgs) => {
    const by = user(ctx);
    return onGlobal(ctx, async (tx, at) => {
      const { c, task } = await load(ctx, a.criterionId);
      const text = tidy(c.kind, a.text);
      const checkId = c.removed
        ? null
        : await checkAfterEdit(ctx.core, tx, { c, task, a, text }, by, at);
      const next = await apply(ctx.core, tx, c, { type: "edit", text, checkId }, at);
      tx.result = { version: next.version };
    });
  },

  "criteria.remove": async (ctx, a: { criterionId: CriterionId }) => {
    user(ctx);
    return onGlobal(ctx, async (tx, at) => {
      const { c } = await load(ctx, a.criterionId);
      await apply(ctx.core, tx, c, { type: "remove" }, at);
    });
  },

  "criteria.signOff": async (ctx, a: JudgeArgs & { note?: string }) => {
    const note = a.note?.trim();
    return judge(ctx, a, "signOff", (by) => ({
      kind: "signOff",
      by,
      ...(note ? { note } : {}),
    }));
  },

  "criteria.override": async (ctx, a: JudgeArgs & { reason: string }) => {
    const reason = a.reason.trim();
    if (!reason) throw new EngineError("INVALID_PARAMS", "an override needs a reason");
    return judge(ctx, a, "override", (by) => ({ kind: "override", by, reason }));
  },

  "criteria.revoke": async (ctx, a: { evaluationId: EvaluationId }) => {
    user(ctx);
    return onGlobal(ctx, async (tx, at) => {
      const { store } = ctx.core;
      const row = await store.get(`${VERDICTS} WHERE e.id = ?`, [a.evaluationId]);
      if (!row) throw notFound("verdict", a.evaluationId);
      const e = JSON.parse(String(row.doc)) as CriterionEvaluation;
      const { c } = await load(ctx, e.criterionId);
      step(c, { type: "revoke", status: e.status, revoked: e.revokedAt !== undefined });
      const files = (await knownFilesOf(ctx.core, [e.threadId])).get(e.threadId);
      markRevoked(tx, c.taskId, freshVerdict(row, e, files ?? UNKNOWN_FILES), at);
    });
  },
};

/** I-K6: what done means, and whether it is, is the user's word; an agent's is only its report. */
function user(ctx: HandlerCtx): Asker {
  const p = ctx.cmd.principal;
  if (p.kind === "agent") {
    throw new EngineError("FORBIDDEN", "only the user pins, changes or judges a done criterion");
  }
  return { id: p.id, mayRun: p.scopes.includes("host") };
}

async function load(ctx: HandlerCtx, id: CriterionId): Promise<{ c: Criterion; task: Task }> {
  const c = await loadCriterion(ctx.core.store, id);
  const task = c && (await loadTask(ctx.core.store, c.taskId));
  if (!c || !task) throw notFound("criterion", id);
  checkRev(c.rev, ctx.expectRev);
  return { c, task };
}

function step(c: Criterion, e: CriterionEvent) {
  const { kind, text, version, removed } = c;
  const state: CriterionState = { kind, text, version, removed, checkId: c.checkId ?? null };
  const r = reduceCriterion(state, e);
  if (!r.ok) throw fromRejection(r.rejection, c);
  return r;
}

/** V2 and V3: the criterion as the event leaves it, and a check nothing needs any more let go. */
async function apply(
  core: EngineCore,
  tx: Tx,
  c: Criterion,
  e: CriterionEvent,
  at: string,
): Promise<Criterion> {
  const { state, effects } = step(c, e);
  if (state.version === c.version && state.removed === c.removed) return c;
  const { checkId: _, ...rest } = c;
  const { text, version, removed } = state;
  const next: Criterion = {
    ...rest,
    text,
    version,
    removed,
    ...(state.checkId ? { checkId: state.checkId as CheckId } : {}),
  };
  for (const x of effects) {
    if (x.type !== "releaseCheck") continue;
    const other = await core.store.get(
      "SELECT 1 FROM criteria WHERE removed = 0 AND id != ? AND json_extract(doc, '$.checkId') = ?",
      [c.id, x.checkId],
    );
    if (!other) await core.ports.features.checks.releaseCheck?.(x.checkId as CheckId, tx);
  }
  return putCriterion(tx, next, c, at);
}

/** The check an edited command is proven by. */
async function checkAfterEdit(
  core: EngineCore,
  tx: Tx,
  { c, task, a, text }: { c: Criterion; task: Task; a: EditArgs; text: string },
  by: Asker,
  at: string,
): Promise<CheckId | null> {
  if (c.kind !== "command") {
    if (a.checkId) throw new EngineError("INVALID_PARAMS", "only a command is proven by a check");
    return null;
  }
  // Left out: the check stays, unless the text was its command and says another one now.
  if (a.checkId === undefined && c.checkId) {
    const linked = text === c.text ? null : await loadCheck(core.store, c.checkId);
    if (linked?.command !== c.text) return c.checkId;
  }
  const p = { task, text, checkId: a.checkId ?? undefined, sourceItemId: c.sourceItemId };
  return linkCheck(core, tx, p, by, at);
}

/** V5 and V6: the user's own word, for the files they looked at (`tree`) and only while they last. */
async function judge(
  ctx: HandlerCtx,
  a: JudgeArgs,
  type: "signOff" | "override",
  evidence: (by: string) => CriterionEvaluation["evidence"],
) {
  const { core } = ctx;
  const by = user(ctx);
  const files = await readFiles(core, a.threadId);
  return onGlobal(ctx, async (tx, at) => {
    const { c } = await load(ctx, a.criterionId);
    const thread = await loadThread(core.store, a.threadId);
    if (thread?.taskId !== c.taskId) throw notFound("attempt", a.threadId);
    const sameTree = files.tree === a.tree;
    const now = { attempt: thread.state, sameTree } as const;
    const event: CriterionEvent =
      type === "signOff"
        ? { type, ...now }
        : { type, ...now, failing: await failing(core, c, thread, files) };
    for (const x of step(c, event).effects) {
      if (x.type !== "addVerdict") continue;
      const v: CriterionEvaluation = {
        id: core.ports.ids.next("EvaluationId"),
        criterionId: c.id,
        criterionVersion: c.version,
        threadId: thread.id,
        tree: a.tree,
        status: x.status,
        evidence: evidence(by.id),
        freshness: { state: "current" },
        at,
      };
      addVerdict(tx, c.taskId, v);
      tx.result = { evaluationId: v.id };
    }
  });
}

/** Whether the verdict that counts is a failure for these very files. */
async function failing(core: EngineCore, c: Criterion, t: Thread, f: LiveFiles): Promise<boolean> {
  const rows = await core.store.all(`${VERDICTS} WHERE e.criterion_id = ? AND e.thread_id = ?`, [
    c.id,
    t.id,
  ]);
  const verdicts = rows.map((r) => freshVerdict(r, JSON.parse(String(r.doc)), f));
  const counts = verdictOf(c, verdicts, t.id);
  return counts?.status === "failed" && counts.freshness.state === "current";
}

// Request changes (product.md §2.6, protocol.md §5.4a): the message an attempt's open findings and
// failing done criteria make, and the one follow-up the user confirmed. The engine sends that text as
// it came and never makes one up: what was shown is what goes.
import type { CheckRun, ReviewRef, Thread, ThreadId } from "@mythra/protocol";
import { standingOf } from "../criteria/read.ts";
import { bindingInput, resolveBinding } from "../engine/binding.ts";
import { checkRev, EngineError, invalidState, notFound } from "../engine/errors.ts";
import { type HandlerCtx, onThread } from "../engine/handlers/context.ts";
import { sendInStep } from "../engine/queue.ts";
import { parseDocs } from "../engine/rows.ts";
import type { FilesHost } from "../evidence/read.ts";
import type { Store } from "../store/store.ts";
import { changesMessage, type FailingCriterion } from "./message.ts";
import { placeOnNewest } from "./place.ts";
import { OPEN_FINDINGS, toOpen } from "./records.ts";

/** `attempt.changesPreview`: from the findings where their lines are now, and the files now. */
export async function previewChanges(core: FilesHost, { threadId }: { threadId: ThreadId }) {
  const failing = await failingCriteria(core, threadId);
  const rows = await core.store.all(`${OPEN_FINDINGS} AND f.thread_id = ?`, [threadId]);
  const findings = await placeOnNewest(core, rows.map(toOpen));
  return { threadId, ...changesMessage(findings, failing) };
}

/** Failing for these very files; a failure the user accepted, or one that may be over, isn't. */
async function failingCriteria(core: FilesHost, threadId: string): Promise<FailingCriterion[]> {
  const failed = (await standingOf(core, threadId)).flatMap(({ criterion, verdict: v }) =>
    v?.status === "failed" && v.freshness.state === "current" ? [{ criterion, v }] : [],
  );
  const ids = failed.flatMap(({ v }) =>
    v.evidence.kind === "checkRun" ? [v.evidence.checkRunId] : [],
  );
  const runs = parseDocs<CheckRun>(
    await core.store.all(
      "SELECT doc FROM check_runs WHERE id IN (SELECT value FROM json_each(?))",
      [JSON.stringify(ids)],
    ),
  );
  return failed.map(({ criterion, v }) => {
    const { evidence: e } = v;
    const run = e.kind === "checkRun" ? runs.find((r) => r.id === e.checkRunId) : undefined;
    return { criterion, exitCode: run?.exitCode };
  });
}

/** `attempt.requestChanges`: one message to the attempt's agent, by `turn.send`'s own rules. */
export function requestChanges(
  ctx: HandlerCtx,
  a: { threadId: ThreadId; text: string; refs: ReviewRef[] },
) {
  if (!a.text.trim()) throw new EngineError("INVALID_PARAMS", "there's nothing to send");
  const { core } = ctx;
  return onThread(ctx, a.threadId, async (s, actor) => {
    checkRev(s.thread.rev, ctx.expectRev);
    if (s.thread.state !== "open") throw invalidState(s.thread.state, "the thread isn't open");
    if (s.view.checkout?.removedAt) {
      throw invalidState("checkoutRemoved", "this attempt's worktree was removed");
    }
    await requireOwn(core.store, s.thread, a.refs);
    const binding = resolveBinding(
      core.ports.providers,
      bindingInput(s.thread.binding),
      s.view.checkout,
    );
    s.tx.result = sendInStep(s, actor, {
      input: { text: a.text },
      origin: "requestChanges",
      binding,
    });
  });
}

/** Every ref is about this attempt, or its task for a criterion. */
async function requireOwn(store: Store, t: Thread, refs: readonly ReviewRef[]): Promise<void> {
  const own = async (sql: string, id: string, owner: string) => {
    if (!(await store.get(sql, [id, owner]))) throw notFound("ref", id);
  };
  for (const r of refs) {
    if (r.kind === "finding") {
      await own("SELECT 1 FROM findings WHERE id = ? AND thread_id = ?", r.findingId, t.id);
    } else if (r.kind === "criterion") {
      await own("SELECT 1 FROM criteria WHERE id = ? AND task_id = ?", r.criterionId, t.taskId);
    } else if (r.kind === "checkRun") {
      await own("SELECT 1 FROM check_runs WHERE id = ? AND thread_id = ?", r.checkRunId, t.id);
    }
  }
}

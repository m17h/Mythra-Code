// The paid-launch approval (subagents.md §5.4, lifecycle.md C2): a `childLaunch` request on the
// parent's run. Only Morgan answers it (scope `answer`); the engine applies the answer itself.
import type { Request, RequestId, Task } from "@mythra/protocol";
import { requestEvent } from "../engine/requests.ts";
import { loadRequest } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";
import type { DelegationCtx } from "./context.ts";
import { loadTask, type TaskRecord, updateTask } from "./tasks.ts";

/** The brief, kept on the child's own task until its launch is approved (§5.4). */
export async function briefOf(
  store: Store,
  childThreadId: string,
): Promise<Task["request"] | null> {
  const r = await store.get<{ doc: string }>(
    "SELECT doc FROM tasks WHERE id = (SELECT task_id FROM threads WHERE id = ?)",
    [childThreadId],
  );
  return r ? (JSON.parse(r.doc) as Task).request : null;
}

export async function openLaunchRequest(
  ctx: DelegationCtx,
  task: TaskRecord,
  brief: string,
): Promise<TaskRecord> {
  const { core } = ctx;
  const r = await core.actor(task.parentThreadId).step(async (s) => {
    const cur = await loadTask(core.store, task.id);
    if (cur?.status !== "awaitingLaunchApproval") return cur;
    const turnGen = await core.store.get<{ g: number }>(
      "SELECT runtime_generation AS g FROM turns WHERE id = ?",
      [task.parentTurnId],
    );
    const id = s.env.next("RequestId");
    const request: Request = {
      id,
      rev: 0,
      threadId: task.parentThreadId,
      turnId: task.parentTurnId,
      runtimeGeneration: Number(turnGen?.g ?? 0),
      kind: "childLaunch",
      blocking: false,
      state: "open",
      prompt: {
        kind: "childLaunch",
        childTaskId: task.id,
        provider: task.provider,
        model: task.model,
        ...(task.effort ? { effort: task.effort } : {}),
        billing: task.billing.source,
        billingLabel: task.billing.label,
        isolation: task.isolation,
        checkoutPath: task.checkoutPath,
        access: task.access,
        depth: task.depth,
        taskPreview: brief.slice(0, 300),
      },
      options: [],
      createdAt: s.at,
    };
    s.create("request", request);
    s.setRequest(request);
    s.addItem({ type: "request", turnId: task.parentTurnId, requestId: id });
    const thread = s.thread;
    s.tx.afterCommit(() =>
      core.ports.notify.notify({
        kind: "request",
        threadId: thread.id,
        title: thread.title,
        body: `Approve a paid sub-agent launch: ${task.provider} · ${task.model}`,
      }),
    );
    return updateTask(s.tx, cur, { ...cur, launchRequestId: id });
  });
  if (r.value) ctx.changed([task.id]);
  return r.value ?? task;
}

/** A launch that ended before Morgan answered: its request goes away from the Desk. */
export async function expireLaunchRequest(ctx: DelegationCtx, requestId: RequestId): Promise<void> {
  const req = await loadRequest(ctx.core.store, requestId);
  if (req?.state !== "open") return;
  await ctx.core.actor(req.threadId).step((s) => {
    const cur = s.view.requests.find((x) => x.id === requestId);
    if (cur) requestEvent(s, cur, { type: "turnEnded" });
  });
}

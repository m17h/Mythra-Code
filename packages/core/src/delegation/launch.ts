// mythra_delegate (subagents.md §2.3, lifecycle.md C1): checks, then one transaction that writes
// the child's task, thread, checkout and first turn plus the delegated_tasks row. A paid launch
// under `confirm` writes everything but the turn and opens a `childLaunch` request on the parent.
import {
  type Binding,
  type Checkout,
  type ChildTaskId,
  MAIN_ACCOUNT,
  type Project,
  type Task,
  type Thread,
  type ThreadId,
  type Turn,
} from "@mythra/protocol";
import { accessFromMcp, type DelegateArgs } from "@mythra/protocol/mcp";
import { resolveBinding } from "../engine/binding.ts";
import { isChats } from "../engine/chats.ts";
import { hasCommit, NO_COMMIT } from "../engine/first-commits.ts";
import { leaseView } from "../engine/leases.ts";
import { loadCheckout, loadProject, loadThread } from "../engine/rows.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { Tx } from "../engine/tx.ts";
import { ThreadStep } from "../engine/view.ts";
import { setupWorktree } from "../engine/worktree.ts";
import { launchChildTask } from "../lifecycle/child-task.ts";
import { FREE_LEASE } from "../lifecycle/lease.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import { updateRows } from "../store/sql.ts";
import { resolveChildAccess } from "./access.ts";
import { type AgentCaller, commit, type DelegationCtx, requireRun, ToolError } from "./context.ts";
import { limitsFor } from "./profile.ts";
import { briefOf, openLaunchRequest } from "./requests.ts";
import { refuseOverBudget, refuseOverDiskBudget, resolveTarget } from "./targets.ts";
import { activeChildCount, insertTask, loadTasks, type TaskRecord } from "./tasks.ts";

export function taskIdFor(commandId: string): ChildTaskId {
  return `dlg_${commandId.slice(0, 26)}` as ChildTaskId;
}

function digestOf(args: DelegateArgs): string {
  const { clientRequestId: _c, ...rest } = args;
  return sha256Hex(canonicalJson(rest));
}

/** C1. Returns the new task, or the stored one for a retried `clientRequestId` (F7). */
export async function delegate(
  ctx: DelegationCtx,
  c: AgentCaller,
  args: DelegateArgs,
  callId: string,
): Promise<TaskRecord> {
  const { core } = ctx;
  const turn = await requireRun(ctx, c);
  const commandId = sha256Hex(`delegate\0${c.threadId}\0${args.clientRequestId ?? callId}`);
  const digest = digestOf(args);
  const [prior] = await loadTasks(core.store, "command_id = ?", [commandId]);
  if (prior) {
    if (prior.digest !== digest) {
      throw new ToolError(
        "idempotency_conflict",
        `clientRequestId ${args.clientRequestId} was used for a different delegation`,
      );
    }
    return prior;
  }
  const parent = await loadThread(core.store, c.threadId);
  const project = parent && (await loadProject(core.store, parent.projectId));
  if (!parent || !project) throw new ToolError("not_found", "The calling thread is gone.");
  const limits = await limitsFor(core.ports.agentConfig, project.path);
  const target = await resolveTarget(core, parent, args.target ?? {}, limits);
  refuseOverBudget(
    core,
    { billing: target.info.auth.billing, provider: target.provider },
    c.threadId,
  );
  const requested = args.access === "inherit" ? "inherit" : accessFromMcp(args.access);
  const levels = target.info.capabilities.permissionModes.map((m) => m.level);
  const access = resolveChildAccess(turn.binding.accessLevel, requested, levels);
  if (!access.ok) {
    throw new ToolError(access.code, `Access ${args.access} isn't possible here.`, undefined, {
      supported: access.supported,
      yourCeiling: turn.binding.accessLevel,
    });
  }
  if (args.isolation === "worktree" && project.kind !== "git") {
    const where = isChats(project) ? "This is a chat, with no" : "This project isn't a";
    throw new ToolError(
      "isolation_unavailable",
      `${where} Git repository.`,
      'Use isolation:"shared": the child works in the same folder.',
    );
  }
  if (args.isolation === "worktree") await refuseOverDiskBudget(core, project.id);
  const parentCheckout = parent.checkoutId
    ? await loadCheckout(core.store, parent.checkoutId)
    : null;
  if (args.isolation === "worktree") {
    // quirk: GIT-019
    if ((await hasCommit(core.ports.git, parentCheckout?.path || project.path)) === false) {
      throw new ToolError(
        "isolation_unavailable",
        NO_COMMIT,
        'Use isolation:"shared", or make a first commit and delegate again.',
      );
    }
  }
  const launches = await loadTasks(core.store, "parent_run_id = ?", [turn.id]);
  const decision = launchChildTask({
    parentTurnStatus: turn.status,
    depthOk: c.depth + 1 <= Math.min(c.maxDepth, limits.maxDepth),
    fanoutOk: (await activeChildCount(core.store, c.threadId)) < limits.maxActiveChildren,
    runLaunchesOk: launches.length < limits.maxLaunchesPerRun,
    billing: target.info.auth.billing,
    billingAmbiguous: false, // refused by resolveTarget (F2)
    budgetReached: false, // refused above by refuseOverBudget, naming the budget (M3.15)
    paidLaunchPolicy: limits.paidLaunch,
  });
  if (!decision.ok) {
    throw new ToolError(
      decision.rejection.code as ToolError["code"],
      limitMessage(decision.rejection.code),
      undefined,
      {
        depth: c.depth,
        maxDepth: limits.maxDepth,
        maxActiveChildren: limits.maxActiveChildren,
        launchesThisRun: launches.length,
        maxLaunchesPerRun: limits.maxLaunchesPerRun,
      },
    );
  }
  const awaiting = decision.state.status === "awaitingLaunchApproval";
  const root = await core.store.get<{ root_thread_id: string }>(
    "SELECT root_thread_id FROM threads WHERE id = ?",
    [c.threadId],
  );
  const mode = target.info.capabilities.permissionModes.find((m) => m.level === access.access);
  const child = await createChild(ctx, {
    project,
    parent,
    parentCheckout,
    rootThreadId: (root?.root_thread_id ?? c.threadId) as ThreadId,
    depth: c.depth + 1,
    taskId: taskIdFor(commandId),
    title: args.title?.trim() || firstLine(args.task),
    brief: args.task,
    binding: {
      provider: target.provider,
      model: target.model,
      effort: target.effort,
      permissionMode: mode?.id ?? "",
      // A sub-agent runs on its parent turn's sign-in; on another provider, that one's default.
      ...(target.provider === turn.binding.provider
        ? { account: turn.binding.account ?? MAIN_ACCOUNT }
        : {}),
    },
    isolation: args.isolation,
    base: args.base,
    startNow: !awaiting,
  });
  const record: TaskRecord = {
    id: taskIdFor(commandId),
    rev: 0,
    parentThreadId: c.threadId,
    parentTurnId: turn.id,
    rootThreadId: child.rootThreadId,
    depth: c.depth + 1,
    childThreadId: child.thread.id,
    title: child.thread.title,
    role: args.role ?? "general",
    provider: target.provider,
    model: target.model,
    ...(target.effort ? { effort: target.effort } : {}),
    isolation: args.isolation,
    ...(args.isolation === "worktree" ? { base: { kind: args.base, ref: "" } } : {}),
    checkoutPath: child.checkoutPath,
    access: access.access,
    ceilingAtLaunch: turn.binding.accessLevel,
    billing: { source: target.info.auth.billing, label: target.info.auth.label },
    launchApproval: decision.state.launchApproval,
    status: awaiting ? "awaitingLaunchApproval" : "queued",
    delivery: "none",
    createdAt: child.at,
    commandId,
    digest,
    wakePolicy: "always",
    wakeId: null,
  };
  const tx = new Tx();
  for (const w of child.tx.writes) tx.write(w);
  for (const [i, ch] of child.tx.changes.entries()) tx.change(ch, child.tx.routes[i] ?? []);
  Object.assign(tx.revs, child.tx.revs);
  for (const h of child.tx.hooks) tx.afterCommit(h);
  tx.write(
    updateRows(
      "threads",
      {
        parent_thread_id: c.threadId,
        root_thread_id: record.rootThreadId,
        relationship: "delegated",
        depth: record.depth,
        origin_task_id: record.id,
      },
      { id: child.thread.id },
      1,
    ),
  );
  let task = insertTask(tx, record);
  await commit(ctx, tx);
  if (awaiting) task = await openLaunchRequest(ctx, task, args.task);
  else startCheckout(ctx, task, child.checkout, parentCheckout);
  return task;
}

function limitMessage(code: string): string {
  switch (code) {
    case "depth_limit":
      return "This thread is at the maximum sub-agent depth.";
    case "fanout_limit":
      return "This thread already has the most active children the project allows.";
    case "run_launch_limit":
      return "This run already launched the most children the project allows.";
    case "spending_limit":
      return "New paid turns are paused by a spending limit.";
    default:
      return `The launch was refused (${code}).`;
  }
}

function firstLine(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .find((l) => l.trim() !== "")
      ?.trim() ?? "Sub-agent task";
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}

interface ChildSpec {
  project: Project;
  parent: Thread;
  parentCheckout: Checkout | null;
  rootThreadId: ThreadId;
  depth: number;
  taskId: ChildTaskId;
  title: string;
  brief: string;
  binding: Pick<Binding, "provider" | "model" | "effort" | "permissionMode" | "account">;
  isolation: "shared" | "worktree";
  base: "snapshot" | "head";
  startNow: boolean;
}

interface BuiltChild {
  tx: Tx;
  thread: Thread;
  checkout: Checkout | null;
  checkoutPath: string;
  rootThreadId: ThreadId;
  at: string;
}

/** Builds the child's task, thread, checkout and (when launching now) first turn, uncommitted. */
async function createChild(ctx: DelegationCtx, o: ChildSpec): Promise<BuiltChild> {
  const { core } = ctx;
  const ids = core.ports.ids;
  const at = new Date(core.ports.clock.now()).toISOString();
  let checkout: Checkout | null = o.parentCheckout;
  let isNew = false;
  if (o.isolation === "worktree") {
    const id = ids.next("CheckoutId");
    checkout = {
      id,
      rev: 0,
      projectId: o.project.id,
      kind: "worktree",
      path: "",
      identity: `pending:${id}`,
      setup: "pending",
      lease: leaseView(FREE_LEASE),
      createdAt: at,
    };
    isNew = true;
  }
  const binding: Binding = resolveBinding(core.ports.providers, o.binding, checkout);
  const threadId = ids.next("ThreadId");
  const taskId = ids.next("TaskId");
  const itemId = ids.next("ItemId");
  const task: Task = {
    id: taskId,
    rev: 0,
    projectId: o.project.id,
    title: o.title,
    state: "open",
    baseSnapshotId: null,
    request: { itemId, text: o.brief },
    parentChildTaskId: o.taskId,
    createdAt: at,
  };
  const thread: Thread = {
    id: threadId,
    rev: 0,
    projectId: o.project.id,
    taskId,
    label: "A",
    title: o.title,
    binding,
    checkoutId: checkout?.id ?? null,
    lineage: { kind: "child", parentThreadId: o.parent.id, childTaskId: o.taskId },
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
    project: o.project,
    checkout,
    activeTurn: null,
    requests: [],
    queue: [],
    latestTurn: null,
  };
  const env = { hostId: core.hostId, next: ids.next.bind(ids) };
  const s = new ThreadStep({ view, maxItemSeq: 0, maxTurnSeq: 0 }, env, at, true);
  if (isNew && checkout) s.create("checkout", checkout);
  s.create("task", task);
  if (o.startNow) {
    createTurnInStep(s, core.actor(threadId), {
      input: { text: o.brief },
      origin: "delegated",
      binding,
      itemId,
    });
  }
  const tx = s.finish();
  const checkoutPath = checkout?.path || (o.isolation === "shared" ? o.project.path : "");
  return { tx, thread: s.thread, checkout, checkoutPath, rootThreadId: o.rootThreadId, at };
}

/** A worktree child's checkout is created after the commit; its first turn waits for it (T3). */
export function startCheckout(
  ctx: DelegationCtx,
  task: TaskRecord,
  checkout: Checkout | null,
  parentCheckout: Checkout | null,
): void {
  if (task.isolation !== "worktree" || !checkout || checkout.setup !== "pending") return;
  const from = parentCheckout?.path ?? "";
  const base =
    task.base?.kind === "head" || !from
      ? from
        ? headOf(ctx, from)
        : Promise.resolve("HEAD")
      : null;
  void (async () => {
    const b = base ? await base : { snapshotOf: from };
    await setupWorktree(ctx.core, task.childThreadId, checkout.id, b);
  })().catch((err) => ctx.core.log(`worktree for ${task.id} failed`, err));
}

async function headOf(ctx: DelegationCtx, path: string): Promise<string> {
  const snap = await ctx.core.ports.git.snapshot(path, "delegation").catch(() => null);
  return snap?.head ?? "HEAD";
}

/** C2 approved: the child's first turn, from its brief, and then its checkout. */
export async function startApprovedChild(
  ctx: DelegationCtx,
  task: TaskRecord,
): Promise<Turn | null> {
  const { core } = ctx;
  const actor = core.actor(task.childThreadId);
  const r = await actor.step(async (s) => {
    if (s.view.activeTurn || s.view.latestTurn) return null;
    const brief = await briefOf(core.store, s.thread.id);
    if (!brief) return null;
    return createTurnInStep(s, actor, {
      input: { text: brief.text },
      origin: "delegated",
      binding: s.thread.binding,
      itemId: brief.itemId,
    });
  });
  const parentCheckout = await core.store.get<{ doc: string }>(
    "SELECT doc FROM checkouts WHERE id = (SELECT checkout_id FROM threads WHERE id = ?)",
    [task.parentThreadId],
  );
  const own = await core.store.get<{ doc: string }>(
    "SELECT doc FROM checkouts WHERE id = (SELECT checkout_id FROM threads WHERE id = ?)",
    [task.childThreadId],
  );
  startCheckout(
    ctx,
    task,
    own ? (JSON.parse(own.doc) as Checkout) : null,
    parentCheckout ? (JSON.parse(parentCheckout.doc) as Checkout) : null,
  );
  return r.value;
}

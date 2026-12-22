// The engine side of `mythra_thread_launch` and `mythra_followup_*` (followups.md §2). The /mcp
// endpoint resolves the bearer token to an AgentCaller and calls these. Writes run on the global
// lane; a retried `clientRequestId` returns the stored launch or follow-up instead of acting again.
import type { Thread, ThreadId, TurnId } from "@mythra/protocol";
import {
  accessToMcp,
  billingToMcp,
  type FollowUpCancelArgs,
  type FollowUpCancelOutcome,
  type FollowUpCreateArgs,
  type FollowUpListArgs,
  type FollowUpListOutcome,
  type FollowUpView,
  type LaunchView,
  type ThreadLaunchArgs,
  type ThreadSendArgs,
  type ThreadSendOutcome,
} from "@mythra/protocol/mcp";
import {
  type AgentCaller,
  activeTurn,
  commit,
  requireRun,
  ToolError,
} from "../delegation/context.ts";
import { refuseOverBudget } from "../delegation/targets.ts";
import { freshBinding } from "../engine/binding.ts";
import { enqueueInStep } from "../engine/queue.ts";
import {
  LIVE_TURN_STATUSES,
  loadCheckout,
  loadProject,
  loadThread,
  parseDocs,
} from "../engine/rows.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { Tx } from "../engine/tx.ts";
import { finishedAfterSeq } from "../lifecycle/follow-up.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import { type FollowUpHost, followUpPolicyFor } from "./host.ts";
import { checkCeiling, type Launched, launchThread } from "./launch.ts";
import { followUpView } from "./outcome.ts";
import { buildFollowUp, followUpIdFor, planFollowUp, projectRunsChecks } from "./plan.ts";
import {
  type FollowUpRecord,
  insertFollowUp,
  type LaunchRecord,
  launchedBy,
  launchOf,
  loadFollowUp,
  loadFollowUps,
  openCount,
} from "./records.ts";
import type { FollowUpService } from "./service.ts";

export interface FollowUpApi {
  threadLaunch(c: AgentCaller, a: ThreadLaunchArgs, o: { callId: string }): Promise<LaunchView>;
  followUpCreate(
    c: AgentCaller,
    a: FollowUpCreateArgs,
    o: { callId: string },
  ): Promise<FollowUpView>;
  followUpList(c: AgentCaller, a: FollowUpListArgs): Promise<FollowUpListOutcome>;
  followUpCancel(c: AgentCaller, a: FollowUpCancelArgs): Promise<FollowUpCancelOutcome>;
}

export type FollowUpApiHost = FollowUpHost & { readonly followUps: FollowUpService };

async function titles(h: FollowUpHost, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = parseDocs<Thread>(
    await h.core.store.all(
      `SELECT doc FROM threads WHERE id IN (${unique.map(() => "?").join(", ")})`,
      unique,
    ),
  );
  return new Map(rows.map((t) => [t.id, t.title]));
}

async function views(h: FollowUpHost, fus: readonly FollowUpRecord[]): Promise<FollowUpView[]> {
  const t = await titles(
    h,
    fus.map((f) => f.threadId),
  );
  return fus.map((f) => followUpView(f, t.get(f.threadId) ?? "(thread gone)"));
}

async function launchView(
  h: FollowUpHost,
  launch: LaunchRecord,
  notes: string[],
): Promise<LaunchView> {
  const { store } = h.core;
  const [thread, launcher] = await Promise.all([
    loadThread(store, launch.threadId),
    loadThread(store, launch.launcherThreadId),
  ]);
  if (!thread) throw new ToolError("not_found", `Launched thread ${launch.threadId} is gone.`);
  const checkout = thread.checkoutId ? await loadCheckout(store, thread.checkoutId) : null;
  const shared = !!launcher?.checkoutId && launcher.checkoutId === thread.checkoutId;
  const project = await loadProject(store, thread.projectId);
  const fu = launch.followUpId ? await loadFollowUp(store, launch.followUpId) : null;
  const auth = h.core.ports.providers.info(thread.binding.provider)?.auth;
  const watch = fu
    ? "Mythra wakes this thread with its result when the follow-up fires."
    : "No follow-up was set; check on it with mythra_thread_read, or set one with mythra_followup_create.";
  return {
    launchId: launch.id,
    threadId: thread.id,
    link: `mythra://thread/${thread.id}`,
    title: thread.title,
    target: { providerId: thread.binding.provider, model: thread.binding.model },
    isolation: shared || checkout?.kind !== "worktree" ? "shared" : "worktree",
    checkoutPath: checkout?.path || (shared ? (project?.path ?? "") : ""),
    access: accessToMcp(thread.binding.accessLevel),
    billing: { source: billingToMcp(auth?.billing ?? "unknown"), label: auth?.label ?? "unknown" },
    followUp: fu ? followUpView(fu, thread.title) : null,
    notes,
    next: `It's a normal thread in the user's sidebar and is starting on your brief. ${watch} Don't poll; end your turn when you're done.`,
  };
}

/** mythra_followup_create (lane): a follow-up on a thread this one launched. */
async function createFollowUp(
  h: FollowUpApiHost,
  c: AgentCaller,
  a: FollowUpCreateArgs,
  callId: string,
): Promise<{ f: FollowUpRecord; notes: string[] }> {
  const { store } = h.core;
  const turn = await requireRun(h, c);
  const commandId = sha256Hex(`followup\0${c.threadId}\0${a.clientRequestId ?? callId}`);
  const { clientRequestId: _c, ...rest } = a;
  const digest = sha256Hex(canonicalJson(rest));
  const [prior] = await loadFollowUps(store, "command_id = ?", [commandId]);
  if (prior) {
    if (prior.digest !== digest) {
      throw new ToolError(
        "idempotency_conflict",
        "clientRequestId was used for another follow-up.",
      );
    }
    return { f: prior, notes: [] };
  }
  if (!(await launchedBy(store, c.threadId, a.threadId))) {
    throw new ToolError(
      "outside_subtree",
      "You can follow up only on threads you launched (and their sub-agents).",
      "Launch one with mythra_thread_launch; for your own children, their results wake you already.",
    );
  }
  const target = await loadThread(store, a.threadId);
  const project = target && (await loadProject(store, target.projectId));
  if (!target || !project) throw new ToolError("not_found", `No thread ${a.threadId}.`);
  const policy = await followUpPolicyFor(h.core.ports.agentConfig, project.path);
  if ((await openCount(store, c.threadId)) >= policy.maxPending) {
    throw new ToolError(
      "followup_limit",
      "This thread already has the most open follow-ups the project allows.",
      "Cancel one with mythra_followup_cancel, or wait for one to fire.",
      { maxPending: policy.maxPending },
    );
  }
  const checks = await projectRunsChecks(store, project, target.taskId);
  const { plan, notes } = planFollowUp(a, policy, checks);
  if (!plan) throw new ToolError("invalid_state", "A follow-up needs a condition.");
  const seq = await store.get<{ live: number | null; max: number }>(
    `SELECT (SELECT seq FROM turns WHERE thread_id = ? AND status IN ${LIVE_TURN_STATUSES}) AS live,
            (SELECT coalesce(max(seq), 0) FROM turns WHERE thread_id = ?) AS max`,
    [a.threadId, a.threadId],
  );
  const launch = await launchOf(store, a.threadId);
  const f = buildFollowUp({
    id: followUpIdFor(commandId),
    commandId,
    digest,
    project,
    caller: c,
    ownerTurnId: turn.id,
    threadId: target.id,
    ...(launch && launch.launcherThreadId === c.threadId ? { launchId: launch.id } : {}),
    plan,
    afterTurnSeq: finishedAfterSeq(
      seq?.live == null ? null : Number(seq.live),
      Number(seq?.max ?? 0),
    ),
    nowMs: h.core.ports.clock.now(),
  });
  const tx = new Tx();
  const stored = insertFollowUp(tx, f);
  await commit(h, tx);
  // An archived thread won't run again: that counts as finished right away.
  if (stored.when !== "afterDelay") await h.followUps.evaluate(stored.threadId, false);
  return { f: stored, notes };
}

export function createFollowUpApi(h: FollowUpApiHost): FollowUpApi {
  const reload = async (f: FollowUpRecord) => (await loadFollowUp(h.core.store, f.id)) ?? f;
  return {
    async threadLaunch(c, a, o) {
      const r: Launched | LaunchRecord = await h.lane(() => launchThread(h, c, a, o.callId));
      if ("launch" in r) {
        if (r.followUp) h.followUps.arm(r.followUp);
        return launchView(h, r.launch, r.notes);
      }
      return launchView(h, r, []);
    },

    async followUpCreate(c, a, o) {
      const { f, notes } = await h.lane(() => createFollowUp(h, c, a, o.callId));
      h.followUps.arm(f);
      const [v] = await views(h, [await reload(f)]);
      if (!v) throw new ToolError("not_found", `Follow-up ${f.id} is gone.`);
      return notes.length ? { ...v, next: `${notes.join(" ")} ${v.next}` } : v;
    },

    async followUpList(c, a) {
      const thread = await loadThread(h.core.store, c.threadId);
      const project = thread && (await loadProject(h.core.store, thread.projectId));
      const policy = await followUpPolicyFor(h.core.ports.agentConfig, project?.path ?? "");
      const rows = await h.followUps.list({
        ownerThreadId: c.threadId,
        ...(a.status === "open" ? { statuses: ["waiting", "fired"] as const } : {}),
        limit: 50,
      });
      return {
        followUps: await views(h, rows),
        limits: {
          open: await openCount(h.core.store, c.threadId),
          maxOpen: policy.maxPending,
          agentsMayLaunch: policy.agentsMayLaunch,
        },
      };
    },

    async followUpCancel(c, a) {
      await requireRun(h, c);
      const f = await h.lane(() =>
        h.followUps.cancel(a.followUpId, "agent", { ownerThreadId: c.threadId }),
      );
      return { followUpId: f.id, status: f.status };
    },
  };
}

type SendStep = ThreadSendOutcome | { steer: { threadId: ThreadId; turnId: TurnId } };

/**
 * mythra_thread_send to a thread the caller launched (lane): steer or queue while it runs, or start
 * a plain run when it's idle. It isn't a child, so no task is made and its limits don't apply.
 */
export async function sendToLaunched(
  h: FollowUpHost,
  c: AgentCaller,
  target: Thread,
  a: ThreadSendArgs,
): Promise<SendStep> {
  checkCeiling(target, c);
  const actor = h.core.actor(target.id);
  const input = { text: a.message };
  const live = await activeTurn(h, target.id);
  if (live) {
    const steer = (a.mode === "steer" || a.mode === "auto") && live.status === "running";
    if (steer && h.core.ports.providers.info(target.binding.provider)?.capabilities.steer) {
      await actor.step((s) => {
        s.addItem({
          type: "user",
          turnId: live.id,
          text: a.message,
          attachments: [],
          origin: "user",
        });
      });
      return { steer: { threadId: target.id, turnId: live.id } };
    }
    if (a.mode === "steer") {
      throw new ToolError("invalid_state", "That thread can't be steered right now.");
    }
    const q = await actor.step((s) =>
      enqueueInStep(s, input, freshBinding(h.core.ports.providers, s.thread, s.view.checkout)),
    );
    return { threadId: target.id, runId: q.value.id, delivery: "queued" };
  }
  if (a.mode === "steer") throw new ToolError("invalid_state", "That thread isn't running.");
  if (target.state !== "open")
    throw new ToolError("invalid_state", `That thread is ${target.state}.`);
  refuseOverBudget(h.core, freshBinding(h.core.ports.providers, target, null), target.id);
  const started = await actor.step((s) => {
    if (s.view.activeTurn || s.thread.hold || s.view.queue.length > 0) return null;
    return createTurnInStep(s, actor, {
      input,
      origin: "delegated",
      binding: freshBinding(h.core.ports.providers, s.thread, s.view.checkout),
    });
  });
  if (started.value) {
    return { threadId: target.id, runId: started.value.id, delivery: "started" };
  }
  const q = await actor.step((s) =>
    enqueueInStep(s, input, freshBinding(h.core.ports.providers, s.thread, s.view.checkout)),
  );
  return { threadId: target.id, runId: q.value.id, delivery: "queued" };
}

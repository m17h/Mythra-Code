// mythra_thread_launch (followups.md §2.1): checks, then one transaction that writes the new
// top-level thread, in this project or as a chat (place.ts): its task, checkout, first turn carrying the brief, its `thread_launches` link and
// the launching thread's follow-up. A worktree is created after the commit; the first turn waits
// for it. A retried `clientRequestId` returns the stored launch instead of launching again.
import {
  type Checkout,
  DEFAULT_EFFORT,
  type Project,
  type ProviderId,
  startingEffort,
  type Task,
  type Thread,
} from "@mythra/protocol";
import { accessFromMcp, type ThreadLaunchArgs } from "@mythra/protocol/mcp";
import { resolveChildAccess } from "../delegation/access.ts";
import { type AgentCaller, commit, requireRun, ToolError } from "../delegation/context.ts";
import { limitsFor } from "../delegation/profile.ts";
import { refuseOverBudget, resolveTarget } from "../delegation/targets.ts";
import { resolveBinding } from "../engine/binding.ts";
import { dropChatFolder } from "../engine/chats.ts";
import { briefTitle, newThreadStep } from "../engine/new-thread.ts";
import { loadProject, loadSettings, loadTask, loadThread } from "../engine/rows.ts";
import { currentBranch } from "../engine/start-point.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { mergeTx, Tx } from "../engine/tx.ts";
import { setupWorktree } from "../engine/worktree.ts";
import { launchRefusal } from "../lifecycle/follow-up.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import {
  type FollowUpHost,
  followUpPolicyFor,
  MAX_LAUNCH_CHAIN,
  MAX_LAUNCHES_PER_RUN,
} from "./host.ts";
import { makePlace, placeFor } from "./place.ts";
import {
  buildFollowUp,
  followUpIdFor,
  launchIdFor,
  planFollowUp,
  projectRunsChecks,
} from "./plan.ts";
import {
  type FollowUpRecord,
  insertFollowUp,
  insertLaunch,
  type LaunchRecord,
  launchByCommand,
  launchOf,
  openCount,
} from "./records.ts";

export interface Launched {
  launch: LaunchRecord;
  thread: Thread;
  followUp: FollowUpRecord | null;
  notes: string[];
}

const MESSAGES: Record<string, string> = {
  launch_disabled: "This project's settings don't let agents launch threads.",
  followup_limit: "This thread already has the most open follow-ups the project allows.",
  depth_limit: "This thread is at the end of a launch chain; it can't launch more threads.",
  run_launch_limit: "This run already launched the most threads the project allows.",
};

function digestOf(args: ThreadLaunchArgs): string {
  const { clientRequestId: _c, ...rest } = args;
  return sha256Hex(canonicalJson(rest));
}

/** Lane only. Returns the launch, or the stored one for a retried `clientRequestId`. */
export async function launchThread(
  h: FollowUpHost,
  c: AgentCaller,
  args: ThreadLaunchArgs,
  callId: string,
): Promise<Launched | LaunchRecord> {
  const { core } = h;
  const turn = await requireRun(h, c);
  const commandId = sha256Hex(`launch\0${c.threadId}\0${args.clientRequestId ?? callId}`);
  const digest = digestOf(args);
  const prior = await launchByCommand(core.store, commandId);
  if (prior) {
    if (prior.digest !== digest) {
      throw new ToolError("idempotency_conflict", "clientRequestId was used for another launch.");
    }
    return prior;
  }
  if (c.depth > 0) {
    throw new ToolError(
      "depth_limit",
      "Sub-agents can't launch threads.",
      "Report back to your parent with mythra_report; it can launch one.",
    );
  }
  const launcher = await loadThread(core.store, c.threadId);
  const project = launcher && (await loadProject(core.store, launcher.projectId));
  if (!launcher || !project) throw new ToolError("not_found", "The calling thread is gone.");
  const place = await placeFor(core, launcher, project, args);
  const policy = await followUpPolicyFor(core.ports.agentConfig, project.id);
  const limits = await limitsFor(core.ports.agentConfig, project.id);
  const inChat = place.isolation === "folder";
  const planned = planFollowUp(
    args.followUp,
    policy,
    !inChat && (await projectRunsChecks(core.store, project, null)),
  );
  const { plan } = planned;
  const notes = [...planned.notes, ...place.notes];
  const chain = (await launchOf(core.store, c.threadId))?.chain ?? 0;
  const launchesThisRun = await core.store.get<{ n: number }>(
    "SELECT count(*) AS n FROM thread_launches WHERE launcher_turn_id = ?",
    [turn.id],
  );
  const refusal = launchRefusal({
    agentsMayLaunch: policy.agentsMayLaunch,
    openFollowUps: await openCount(core.store, c.threadId),
    maxPending: policy.maxPending,
    withFollowUp: plan !== null,
    launcherChain: chain,
    maxChain: MAX_LAUNCH_CHAIN,
    launchesThisRun: Number(launchesThisRun?.n ?? 0),
    maxLaunchesPerRun: Math.min(limits.maxLaunchesPerRun, MAX_LAUNCHES_PER_RUN),
  });
  if (refusal) {
    throw new ToolError(refusal, MESSAGES[refusal] ?? refusal, undefined, {
      maxPending: policy.maxPending,
      chain,
      maxChain: MAX_LAUNCH_CHAIN,
    });
  }
  const target = await resolveTarget(core, launcher, args.target ?? {}, limits);
  refuseOverBudget(
    core,
    { billing: target.info.auth.billing, provider: target.provider },
    c.threadId,
  );
  const paid = target.info.auth.billing === "apiKey" || target.info.auth.billing === "unknown";
  if (paid && limits.paidLaunch === "confirm") {
    // Launch approval exists for children only (subagents.md §5.4); a launch never skips it.
    throw new ToolError(
      "refused",
      `${target.provider} bills ${target.info.auth.label}; launching a thread on it needs the user's approval, which Mythra can't ask for launched threads yet.`,
      "Use a subscription target, or delegate with mythra_delegate (it asks the user first).",
    );
  }
  const requested = args.access === "inherit" ? "inherit" : accessFromMcp(args.access);
  const levels = target.info.capabilities.permissionModes.map((m) => m.level);
  const access = resolveChildAccess(turn.binding.accessLevel, requested, levels);
  if (!access.ok) {
    throw new ToolError(access.code, `Access ${args.access} isn't possible here.`);
  }
  const mode = target.info.capabilities.permissionModes.find((m) => m.level === access.access);
  // A new thread like any other: with no effort asked for, it starts on the user's default.
  const { settings } = await loadSettings(core.store, core.worktreeRoots);
  const effort =
    target.effort ?? startingEffort(settings.defaultEffort ?? DEFAULT_EFFORT, target.efforts);
  const nowMs = core.ports.clock.now();
  const at = new Date(nowMs).toISOString();
  // Its work lands where the launching thread's does; a chat's lands nowhere.
  const baseBranch = inChat
    ? null
    : ((await loadTask(core.store, launcher.taskId))?.baseBranch ??
      (project.kind === "git" ? await currentBranch(core.ports.git, project.path) : null));
  const tx = new Tx();
  const threadId = core.ports.ids.next("ThreadId");
  const made = await makePlace(core, tx, { place, project, threadId, at });
  const built = buildThread(h, {
    ...made,
    threadId,
    baseBranch,
    title: args.title?.trim() || briefTitle(args.brief, "Launched thread"),
    brief: args.brief,
    binding: {
      provider: target.provider,
      model: target.model,
      effort,
      permissionMode: mode?.id ?? "",
    },
    at,
  });
  const launchId = launchIdFor(commandId);
  const followUp = plan
    ? buildFollowUp({
        id: followUpIdFor(commandId),
        commandId,
        digest,
        project: made.project,
        caller: c,
        ownerTurnId: turn.id,
        threadId: built.thread.id,
        launchId,
        plan,
        afterTurnSeq: built.firstTurnSeq,
        nowMs,
      })
    : null;
  const launch: LaunchRecord = {
    id: launchId,
    projectId: made.project.id,
    launcherThreadId: c.threadId,
    launcherTurnId: turn.id,
    threadId: built.thread.id,
    chain: chain + 1,
    ...(followUp ? { followUpId: followUp.id } : {}),
    createdAt: at,
    commandId,
    digest,
  };
  mergeTx(tx, built.tx);
  insertLaunch(tx, launch);
  const fu = followUp ? insertFollowUp(tx, followUp) : null;
  try {
    await commit(h, tx);
  } catch (err) {
    if (inChat) await dropChatFolder(made.checkout.path);
    throw err;
  }
  if (made.checkout.setup === "pending") {
    startWorktree(h, built.thread.id, made.checkout, place.from, args.base);
  }
  return {
    launch,
    thread: built.thread,
    followUp: fu,
    notes,
  };
}

interface ThreadSpec {
  threadId: Thread["id"];
  project: Project;
  baseBranch: string | null;
  checkout: Checkout;
  /** The checkout is written with it (a worktree or a chat's folder), not shared. */
  isNew: boolean;
  title: string;
  brief: string;
  binding: { provider: ProviderId; model: string; effort: string | null; permissionMode: string };
  at: string;
}

/** The new top-level thread, its task, checkout and first turn (origin `delegated`), uncommitted. */
function buildThread(h: FollowUpHost, o: ThreadSpec) {
  const { core } = h;
  const ids = core.ports.ids;
  const { threadId, checkout } = o;
  const binding = resolveBinding(core.ports.providers, o.binding, checkout);
  const itemId = ids.next("ItemId");
  const task: Task = {
    id: ids.next("TaskId"),
    rev: 0,
    projectId: o.project.id,
    title: o.title,
    state: "open",
    baseSnapshotId: null,
    ...(o.baseBranch ? { baseBranch: o.baseBranch } : {}),
    request: { itemId, text: o.brief },
    createdAt: o.at,
  };
  const s = newThreadStep(core, {
    id: threadId,
    project: o.project,
    task,
    title: o.title,
    binding,
    checkout,
    newCheckout: o.isNew,
    lineage: { kind: "root" },
    at: o.at,
  });
  const turn = createTurnInStep(s, core.actor(threadId), {
    input: { text: o.brief },
    origin: "delegated",
    binding,
    itemId,
  });
  return { tx: s.finish(), thread: s.thread, firstTurnSeq: turn.seq };
}

/** The worktree is made after the commit (as for children); the first turn waits for it. */
function startWorktree(
  h: FollowUpHost,
  threadId: Thread["id"],
  checkout: Checkout,
  launcherCheckout: Checkout | null,
  base: "snapshot" | "head",
): void {
  const from = launcherCheckout?.path ?? "";
  void (async () => {
    const b =
      base === "snapshot" && from
        ? { snapshotOf: from }
        : from
          ? ((await h.core.ports.git.snapshot(from, "launch").catch(() => null))?.head ?? "HEAD")
          : "HEAD";
    await setupWorktree(h.core, threadId, checkout.id, b);
  })().catch((err) => h.core.log(`worktree for launched thread ${threadId} failed`, err));
}

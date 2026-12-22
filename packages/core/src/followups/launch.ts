// mythra_thread_launch (followups.md §2.1): checks, then one transaction that writes the new
// top-level thread (task, checkout, first turn carrying the brief), its `thread_launches` link and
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
import { accessRank, resolveChildAccess } from "../delegation/access.ts";
import { type AgentCaller, commit, requireRun, ToolError } from "../delegation/context.ts";
import { limitsFor } from "../delegation/profile.ts";
import { refuseOverBudget, resolveTarget } from "../delegation/targets.ts";
import { resolveBinding } from "../engine/binding.ts";
import { isChats } from "../engine/chats.ts";
import { hasCommit, NO_COMMIT } from "../engine/first-commits.ts";
import { leaseView } from "../engine/leases.ts";
import { loadCheckout, loadProject, loadSettings, loadThread } from "../engine/rows.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { ThreadStep } from "../engine/view.ts";
import { setupWorktree } from "../engine/worktree.ts";
import { launchRefusal } from "../lifecycle/follow-up.ts";
import { FREE_LEASE } from "../lifecycle/lease.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import { type FollowUpHost, followUpPolicyFor, MAX_LAUNCH_CHAIN } from "./host.ts";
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
  checkoutPath: string;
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
  if (isChats(project)) {
    throw new ToolError(
      "refused",
      "This is a chat: it has no project to start threads in.",
      "Delegate with mythra_delegate instead; the child works in this chat's folder.",
    );
  }
  const policy = await followUpPolicyFor(core.ports.agentConfig, project.path);
  const limits = await limitsFor(core.ports.agentConfig, project.path);
  const { plan, notes } = planFollowUp(
    args.followUp,
    policy,
    await projectRunsChecks(core.store, project, null),
  );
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
    maxLaunchesPerRun: limits.maxLaunchesPerRun,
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
  let isolation = args.isolation ?? (project.kind === "git" ? "worktree" : "shared");
  if (isolation === "worktree" && project.kind !== "git") {
    throw new ToolError("isolation_unavailable", "This project isn't a Git repository.");
  }
  const launcherCheckout = launcher.checkoutId
    ? await loadCheckout(core.store, launcher.checkoutId)
    : null;
  if (isolation === "worktree") {
    // quirk: GIT-019
    const has = await hasCommit(core.ports.git, launcherCheckout?.path || project.path);
    if (has === false && args.isolation === "worktree") {
      throw new ToolError(
        "isolation_unavailable",
        NO_COMMIT,
        'Use isolation:"shared", or make a first commit and launch again.',
      );
    }
    if (has === false) {
      isolation = "shared";
      notes.push(NO_COMMIT);
    }
  }
  if (isolation === "shared" && !launcherCheckout) {
    throw new ToolError("isolation_unavailable", "This thread has no checkout to share.");
  }
  if (isolation === "shared") {
    notes.push("It shares this thread's checkout, so it may wait for your turn to end to start.");
  }
  const mode = target.info.capabilities.permissionModes.find((m) => m.level === access.access);
  // A new thread like any other: with no effort asked for, it starts on the user's default.
  const { settings } = await loadSettings(core.store, core.worktreeRoots);
  const effort =
    target.effort ?? startingEffort(settings.defaultEffort ?? DEFAULT_EFFORT, target.efforts);
  const nowMs = core.ports.clock.now();
  const at = new Date(nowMs).toISOString();
  const built = buildThread(h, {
    project,
    checkout: isolation === "worktree" ? null : launcherCheckout,
    title: args.title?.trim() || firstLine(args.brief),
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
        project,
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
    projectId: project.id,
    launcherThreadId: c.threadId,
    launcherTurnId: turn.id,
    threadId: built.thread.id,
    chain: chain + 1,
    ...(followUp ? { followUpId: followUp.id } : {}),
    createdAt: at,
    commandId,
    digest,
  };
  const tx = built.tx;
  insertLaunch(tx, launch);
  const fu = followUp ? insertFollowUp(tx, followUp) : null;
  await commit(h, tx);
  if (built.checkout?.setup === "pending") {
    startWorktree(h, built.thread.id, built.checkout, launcherCheckout, args.base);
  }
  return {
    launch,
    thread: built.thread,
    followUp: fu,
    checkoutPath: built.checkout?.path || (isolation === "shared" ? project.path : ""),
    notes,
  };
}

function firstLine(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .find((l) => l.trim() !== "")
      ?.trim() ?? "Launched thread";
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}

interface ThreadSpec {
  project: Project;
  /** The launcher's checkout to share, or null for a new worktree. */
  checkout: Checkout | null;
  title: string;
  brief: string;
  binding: { provider: ProviderId; model: string; effort: string | null; permissionMode: string };
  at: string;
}

/** The new top-level thread, its task, checkout and first turn (origin `delegated`), uncommitted. */
function buildThread(h: FollowUpHost, o: ThreadSpec) {
  const { core } = h;
  const ids = core.ports.ids;
  let checkout = o.checkout;
  let isNew = false;
  if (!checkout) {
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
      createdAt: o.at,
    };
    isNew = true;
  }
  const binding = resolveBinding(core.ports.providers, o.binding, checkout);
  const threadId = ids.next("ThreadId");
  const itemId = ids.next("ItemId");
  const task: Task = {
    id: ids.next("TaskId"),
    rev: 0,
    projectId: o.project.id,
    title: o.title,
    state: "open",
    baseSnapshotId: null,
    request: { itemId, text: o.brief },
    createdAt: o.at,
  };
  const thread: Thread = {
    id: threadId,
    rev: 0,
    projectId: o.project.id,
    taskId: task.id,
    label: "A",
    title: o.title,
    binding,
    checkoutId: checkout.id,
    lineage: { kind: "root" },
    state: "open",
    review: "unreviewed",
    activity: "idle",
    hold: null,
    activeTurnId: null,
    latestReceiptId: null,
    createdAt: o.at,
    updatedAt: o.at,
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
  const s = new ThreadStep({ view, maxItemSeq: 0, maxTurnSeq: 0 }, env, o.at, true);
  if (isNew) s.create("checkout", checkout);
  s.create("task", task);
  const turn = createTurnInStep(s, core.actor(threadId), {
    input: { text: o.brief },
    origin: "delegated",
    binding,
    itemId,
  });
  return { tx: s.finish(), thread: s.thread, checkout, firstTurnSeq: turn.seq };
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

/** `mythra_thread_send` to a launched thread: refused when Morgan raised it above the caller. */
export function checkCeiling(target: Thread, c: AgentCaller): void {
  if (accessRank(target.binding.accessLevel) > accessRank(c.ceiling)) {
    throw new ToolError("outside_ceiling", "The user gave this thread more access than you have.");
  }
}

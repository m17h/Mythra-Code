// What a new set of check runs needs (lifecycle.md §9.1 K1): the guards, then the runs to queue in
// the thread's checkout. Kept apart from `checks.ts`, which runs them.
import path from "node:path";
import { engine } from "@mythra/core";
import type { CheckDefinition, CheckId, CheckRun, ThreadId, TurnId } from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  invalidState,
  loadThread,
  notFound,
  parseAll,
} from "./base.ts";
import type { CheckDefinitions } from "./check-defs.ts";

export const LIVE_CHECK = "('queued', 'preparing', 'running', 'verifying')";
const LIVE_TURN = "('queued', 'starting', 'running', 'stopping', 'unresolved')";

/** The runs queued together for one thread. */
export interface PlannedRuns {
  threadId: ThreadId;
  runs: CheckRun[];
  /** Results this tree already has. Their checks don't run again, and the Receipt lists them too. */
  standing: CheckRun[];
}

export interface PlanOptions {
  checkIds?: CheckId[] | undefined;
  tree: string | null;
  turnId?: TurnId;
  /** A user's `checks.run`: refuse with the reason instead of quietly queuing nothing. */
  strict: boolean;
  /** This engine is already running checks on the thread. */
  running: boolean;
  /** Land holds the checkout's Git-op lease for these runs, so its being held isn't a refusal. */
  held?: boolean;
}

/** The thread checkout's live tree, or null when there's no Git checkout to read. */
export async function liveTreeFor(a: Attached, threadId: ThreadId): Promise<string | null> {
  try {
    const ctx = await loadThread(a.store, threadId);
    const c = ctx.checkout;
    if (!c || c.kind === "conversationOnly" || c.path === "") return null;
    return await a.host.ports.git.liveTree(c.path);
  } catch {
    return null;
  }
}

/**
 * K1's guards and the runs to queue. `strict` refuses with the reason; otherwise (post-run checks)
 * nothing is queued when a guard fails, and a check whose latest result is for this exact tree and
 * version is skipped.
 */
export async function planRuns(
  a: Attached,
  defsStore: CheckDefinitions,
  threadId: ThreadId,
  o: PlanOptions,
): Promise<PlannedRuns | null> {
  const store = a.store;
  const ctx = await loadThread(store, threadId);
  const refuse = (e: engine.EngineError) => {
    if (o.strict) throw e;
    return null;
  };
  if (!ctx.project.trusted) {
    return refuse(new EngineError("PROJECT_UNTRUSTED", "checks run only in trusted projects"));
  }
  const c = ctx.checkout;
  if (ctx.project.kind !== "git" || !c || c.kind === "conversationOnly" || c.path === "") {
    return refuse(invalidState("noCheckout", "checks need a Git checkout"));
  }
  const turn = await store.get(
    `SELECT id FROM turns WHERE thread_id = ? AND status IN ${LIVE_TURN} LIMIT 1`,
    [threadId],
  );
  // I-K3: never while an agent can write the checkout, the thread's own sub-agents included: its
  // turn group holds the lease until the last of them ends (lifecycle.md §6).
  if (turn) return refuse(invalidState("turnActive", "a turn is running in this checkout"));
  if (engine.heldByOwnGroup(c.lease, threadId)) {
    return refuse(new EngineError("THREAD_BUSY", "a sub-agent is still working in this checkout"));
  }
  // Land runs its checks under its own Git-op lease (`held`).
  if (!o.held && c.lease.state !== "free") {
    return refuse(
      new EngineError("LEASE_BUSY", "the checkout is in use", {
        details: { holder: c.lease.writer ?? c.lease.state },
      }),
    );
  }
  // Queued rows count too: a batch committed a moment ago may not have started yet. Reproduction
  // checks don't: they run on copies.
  const queued = await store.get(
    `SELECT id FROM check_runs WHERE thread_id = ? AND status IN ${LIVE_CHECK}
       AND json_extract(doc, '$.kind') IS NOT 'reproduction' LIMIT 1`,
    [threadId],
  );
  if (o.running || queued) {
    return refuse(invalidState("checking", "checks are already running on this thread"));
  }
  if (o.tree === null) return refuse(invalidState("noTree", "couldn't read the checkout's tree"));
  let defs = await defsStore.forTask(ctx.project.id, ctx.thread.taskId);
  if (o.checkIds) {
    const want = new Set<string>(o.checkIds);
    for (const id of want) {
      const d = defs.find((x) => x.id === id);
      if (!d) throw notFound("check", id);
      if (d.state !== "approved") throw invalidState(d.state, `check ${d.name} isn't approved`);
    }
    defs = defs.filter((d) => want.has(d.id));
  }
  defs = defs.filter((d) => d.state === "approved" && d.kind === "candidate");
  const standing = o.strict ? [] : await standingResults(a, threadId, defs, o.tree);
  defs = defs.filter((d) => !standing.some((r) => r.checkId === d.id));
  const ids = a.host.ports.ids;
  const tree = o.tree;
  const runs = defs.map(
    (d): CheckRun => ({
      id: ids.next("CheckRunId"),
      checkId: d.id,
      checkVersion: d.version,
      threadId,
      ...(o.turnId ? { turnId: o.turnId } : {}),
      target: "attempt",
      tree,
      status: "queued",
      command: d.command,
      cwd: path.resolve(c.path, d.cwd ?? "."),
      toolchain: {},
      outputId: ids.next("OutputId"),
      outputTruncated: false,
    }),
  );
  return { threadId, runs, standing };
}

/** The checks' latest results, where they're for this tree and the check's version now. */
async function standingResults(
  a: Attached,
  threadId: ThreadId,
  defs: CheckDefinition[],
  tree: string,
): Promise<CheckRun[]> {
  const latest = parseAll<CheckRun>(
    await a.store.all(
      `SELECT doc FROM check_runs WHERE thread_id = ? AND status IN ('passed', 'failed')
         ORDER BY coalesce(ended_at, '') DESC`,
      [threadId],
    ),
  );
  return defs.flatMap((d) => {
    const last = latest.find((r) => r.checkId === d.id);
    return last?.tree === tree && last.checkVersion === d.version ? [last] : [];
  });
}

/**
 * Whether the thread's checks all passed for `tree` (followups.md §4.3): every approved candidate
 * check's latest result on the thread is `passed`, for this tree and its current version. A
 * cancelled run isn't a result. Null when the project has no such check.
 */
export async function checkSetPassed(
  a: Attached,
  defsStore: CheckDefinitions,
  threadId: ThreadId,
  tree: string,
): Promise<boolean | null> {
  const ctx = await loadThread(a.store, threadId);
  const defs = (await defsStore.forTask(ctx.project.id, ctx.thread.taskId)).filter(
    (d) => d.state === "approved" && d.kind === "candidate",
  );
  if (defs.length === 0) return null;
  const results = parseAll<CheckRun>(
    await a.store.all(
      `SELECT doc FROM check_runs WHERE thread_id = ?
         AND status IN ('passed', 'failed', 'errored', 'timedOut')
         ORDER BY coalesce(ended_at, '') DESC, id DESC`,
      [threadId],
    ),
  );
  return defs.every((d) => {
    const last = results.find((r) => r.checkId === d.id);
    return last?.status === "passed" && last.tree === tree && last.checkVersion === d.version;
  });
}

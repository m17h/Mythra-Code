// Engine startup recovery (lifecycle.md §10.4), before the dispatch gate opens:
// 1. Leases: a held lease whose recorded provider process is verified alive is quarantined (L7);
//    otherwise it's freed, and shared holds are cleared. Never by name or a bare pid (I-E6).
// 2. Threads: running turns end `interrupted` (engineLost); a send in flight becomes `unresolved`
//    (delivery unknown, never resent); open requests expire, claimed ones become undelivered, and
//    a paid launch goes on waiting for its approval; queue entries are held after an unclean stop
//    (Q11); pending worktrees are made again.
// 3. Undo: a notice still `running` was cut short; Redo can put its files back (undo/redo.ts).
// 4. Land: one still running was cut short; Git says whether it had landed (land/recover.ts). So was a
//    plan item's tick that had moved the plan's folder and not its branch (plans/tick.ts).
import type { Checkout, ThreadId } from "@mythra/protocol";
import { recoverLands } from "../land/recover.ts";
import { reduceQueueEntry } from "../lifecycle/queue.ts";
import { recoverTicks } from "../plans/tick.ts";
import { upsertRow } from "../store/sql.ts";
import { recoverUndos } from "../undo/redo.ts";
import type { EngineCore } from "./core.ts";
import { applyLease, type LeaseRow } from "./leases.ts";
import { mergeQueue, queueState } from "./queue.ts";
import { requestEvent } from "./requests.ts";
import { LIVE_TURN_STATUSES, parseDoc } from "./rows.ts";
import { turnEvent } from "./turns.ts";
import { Tx } from "./tx.ts";
import { pendingBase, setupInterrupted, setupWorktree } from "./worktree.ts";

const CLEAN_KEY = "cleanShutdown";

export async function markRunning(core: EngineCore, running: boolean): Promise<void> {
  const tx = new Tx();
  tx.write(upsertRow("meta", { key: CLEAN_KEY, value: running ? "0" : "1" }, ["key"]));
  await core.commit(tx);
}

export async function recover(core: EngineCore): Promise<void> {
  const { store } = core;
  const meta = await store.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [
    CLEAN_KEY,
  ]);
  const cleanShutdown = meta === undefined || meta.value === "1";
  await markRunning(core, true);
  const quarantined = await recoverLeases(core);
  const threads = await store.all<{ id: ThreadId }>(
    `SELECT thread_id AS id FROM turns WHERE status IN ${LIVE_TURN_STATUSES}
     UNION SELECT thread_id FROM requests WHERE state IN ('open', 'claimed')
     UNION SELECT thread_id FROM queue_entries WHERE state IN ('pending', 'dispatching')
     UNION SELECT id FROM threads WHERE checkout_id IN
       (SELECT id FROM checkouts WHERE setup IN ('pending', 'running'))
       -- A sub-agent without a turn waits for its launch to be approved; its worktree is made then.
       AND NOT (lineage_kind = 'child' AND id NOT IN (SELECT thread_id FROM turns))`,
  );
  for (const { id } of threads) {
    await recoverThread(core, id, cleanShutdown, quarantined).catch((err) =>
      core.log(`recovery of thread ${id} failed`, err),
    );
  }
  await recoverUndos(core);
  await recoverLands(core);
  await recoverTicks(core);
}

/**
 * Held leases, and shared holds (Run sessions and terminals died with the engine, S11). A check
 * run's lease is freed: its process was in the engine's job. So is a Git op's, though the one Git
 * command it was at may still be finishing (PLATFORM-038): what puts a cut-short Git op right waits
 * for it. Only a turn group's provider can outlive the engine for long (L7).
 */
async function recoverLeases(core: EngineCore): Promise<Set<string>> {
  const { store, ports } = core;
  const quarantined = new Set<string>();
  const rows = await store.all<LeaseRow>(
    `SELECT * FROM checkout_leases
      WHERE state = 'held' OR shared_run_sessions > 0 OR shared_terminals > 0`,
  );
  for (const row of rows) {
    const p =
      row.process_pid !== null && row.process_started_at && row.process_exe
        ? { pid: row.process_pid, startTime: row.process_started_at, exePath: row.process_exe }
        : null;
    const alive = p ? await ports.exec.isAlive(p).catch(() => false) : false;
    const group =
      row.state === "held" && row.writer_kind === "turnGroup" ? (row.writer_ref as ThreadId) : null;
    const threadId =
      group ??
      (
        await store.get<{ id: ThreadId }>(
          `SELECT id FROM threads WHERE checkout_id IN
             (SELECT id FROM checkouts WHERE identity = ?) ORDER BY id LIMIT 1`,
          [row.identity],
        )
      )?.id;
    const checkout = parseDoc<Checkout>(
      await store.get("SELECT doc FROM checkouts WHERE identity = ? LIMIT 1", [row.identity]),
    );
    if (!threadId || !checkout) continue;
    await core
      .actor(threadId)
      .step((s) =>
        applyLease(
          s,
          store,
          checkout,
          group && alive && p
            ? { type: "recoveredAliveWriter", process: p, threadIds: [group] }
            : { type: "recoveredWriterGone" },
        ),
      );
    if (group && alive) quarantined.add(row.identity);
  }
  return quarantined;
}

async function recoverThread(
  core: EngineCore,
  threadId: ThreadId,
  cleanShutdown: boolean,
  quarantined: Set<string>,
): Promise<void> {
  const { store } = core;
  const actor = core.actor(threadId);
  await actor.step(async (s) => {
    const v = s.view;
    const c = v.checkout;
    const hadTurn = v.activeTurn !== null;
    const t = v.activeTurn;
    if (t) {
      const providerAlive = !!c && quarantined.has(c.identity);
      await turnEvent(s, actor, t, { type: "engineRecovered", providerAlive });
    }
    const waiting = await store.all<{ id: string }>(
      `SELECT launch_request_id AS id FROM delegated_tasks
        WHERE parent_thread_id = ? AND status = 'awaiting_launch_approval'`,
      [threadId],
    );
    for (const r of [...v.requests]) {
      const launchWaits = waiting.some((w) => w.id === r.id);
      requestEvent(s, r, { type: "engineRecovered", launchWaits });
    }
    for (const q of [...v.queue]) {
      const r = reduceQueueEntry(queueState(q), {
        type: "engineRecovered",
        cleanShutdown,
        threadHadNonTerminalTurn: hadTurn,
      });
      if (r.ok && r.state.state !== q.state) s.setQueueEntry(mergeQueue(q, r.state));
    }
    if (c && quarantined.has(c.identity)) {
      s.view.thread = {
        ...s.thread,
        hold: { reason: "checkoutQuarantined", since: s.at },
      };
    }
    if (c?.kind === "worktree" && c.setup === "pending") {
      const { base, note } = c.baseCommit
        ? { base: c.baseCommit, note: null }
        : await pendingBase(core, s.thread);
      s.tx.afterCommit(() => setupWorktree(core, threadId, c.id, base, { note }));
    }
    if (c?.kind === "worktree" && c.setup === "running") {
      s.tx.afterCommit(() =>
        setupInterrupted(core, threadId, c.id).catch((err) => core.log("setup recovery", err)),
      );
    }
  });
}

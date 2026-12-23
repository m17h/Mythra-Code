// Snapshot ref garbage collection (PLAN §2 "Files, checks and Git"). Every snapshot the engine pins
// is a private ref in the project's repository; nothing removed them, so they grew with every turn.
//
// Ownership: the repository is shared with other engines (a dev build next to the installed app,
// each with its own database), and a database only knows its own snapshots. So every ref this
// engine pins is scoped `<hostId>.<kind>` (`ownedScope`), and GC looks only at those. Refs of
// other engines, and refs pinned before scopes named an owner, are never removed, with one exception:
// the snapshots checks made were scoped plain `checks` until 2026-12-23. No engine's database ever
// pointed at one (a turn never shared a ref with a check then, and a run's row holds only tree ids),
// so whichever engine made it, it's of no use once its check ended: it goes when it's a day old.
//
// A ref stays while its tree is the tree of a snapshot row that something still needs: a Receipt
// (its tree or its base), a task's base, a hand-off lineage, or any snapshot of a checkout a live
// (not archived) thread uses (its turn diffs), or a tree a check run of such a thread, or one still
// going, had before or after it. Threads the user removed need nothing: they can't come back. So a
// project that was removed is looked at too, or its refs would stay in the user's repository for good.
// A ref younger than an hour stays too: its row may
// not be committed yet. Several rows with the same trees may share one ref, made up to half an hour
// before the last of them (git's known-pin.ts), so `minAgeMs` has to stay well above that. Each run
// removes at most `max` refs per repository.
import { existsSync } from "node:fs";
import type { HostId } from "@mythra/protocol";
import type { EngineCore } from "./core.ts";
import type { GitPort } from "./ports.ts";

export const SNAPSHOT_GC = {
  firstAfterMs: 60_000,
  everyMs: 6 * 60 * 60_000,
  minAgeMs: 60 * 60_000,
  max: 500,
  unowned: { scopes: ["checks"], minAgeMs: 24 * 60 * 60_000 },
};

/** The scope of every snapshot ref this engine pins: garbage collection finds its own by it. */
export function ownedScope(hostId: HostId, kind: string): string {
  return `${hostId}.${kind}`;
}

/** The engine's Git port, with every snapshot ref scoped to this engine (`<hostId>.<kind>`). */
export function ownedGitPort(inner: GitPort, hostId: HostId): GitPort {
  const owned = (scope: string) => ownedScope(hostId, scope);
  const fork = inner.forkWorktree;
  return {
    ...inner,
    snapshot: (path, scope) => inner.snapshot(path, owned(scope)),
    ...(fork
      ? {
          forkWorktree: (o) => fork.call(inner, { ...o, scope: owned(o.scope ?? "delegation") }),
        }
      : {}),
  };
}

/** The trees of every snapshot row still referenced (see the header). */
async function referencedTrees(core: EngineCore): Promise<Set<string>> {
  const rows = await core.store.all<{ tree: string }>(
    `WITH here AS (SELECT id, task_id, doc FROM threads
                    WHERE json_extract(doc, '$.removedAt') IS NULL),
          needed AS (SELECT doc FROM receipts WHERE thread_id IN (SELECT id FROM here))
     SELECT DISTINCT tree FROM snapshots
      WHERE id IN (SELECT json_extract(doc, '$.snapshotId') FROM needed)
         OR id IN (SELECT json_extract(doc, '$.baseSnapshotId') FROM needed)
         OR id IN (SELECT json_extract(doc, '$.baseSnapshotId') FROM tasks
                    WHERE id IN (SELECT task_id FROM here))
         OR id IN (SELECT json_extract(doc, '$.lineage.snapshotId') FROM here)
         OR checkout_id IN (SELECT checkout_id FROM threads
                             WHERE state <> 'archived' AND checkout_id IS NOT NULL)
     UNION
     SELECT j.value FROM check_runs r JOIN json_each(r.doc) j ON j.key IN ('tree', 'treeAfter')
      WHERE r.status IN ('queued', 'preparing', 'running', 'verifying')
         OR r.thread_id IN (SELECT id FROM threads WHERE state <> 'archived')`,
  );
  return new Set(rows.map((r) => r.tree));
}

/** One pass over every Git project's repository. Returns how many refs it removed. */
export async function collectSnapshotGarbage(
  core: EngineCore,
  o: { minAgeMs?: number; max?: number } = {},
): Promise<{ deleted: number }> {
  const prune = core.ports.git.pruneSnapshots;
  if (!prune) return { deleted: 0 };
  const known = await core.store.all<{ path: string }>(
    "SELECT DISTINCT path FROM projects WHERE kind = 'git'",
  );
  const projects = known.filter((p) => existsSync(p.path));
  if (projects.length === 0) return { deleted: 0 };
  const keepTrees = await referencedTrees(core);
  let deleted = 0;
  for (const { path } of projects) {
    try {
      const r = await prune.call(core.ports.git, path, {
        scopePrefix: ownedScope(core.hostId, ""),
        keepTrees,
        minAgeMs: o.minAgeMs ?? SNAPSHOT_GC.minAgeMs,
        max: o.max ?? SNAPSHOT_GC.max,
        unowned: SNAPSHOT_GC.unowned,
        now: core.ports.clock.now(),
      });
      deleted += r.deleted;
    } catch (err) {
      core.log(`snapshot gc in ${path} failed`, err);
    }
  }
  return { deleted };
}

/** Runs GC a minute after start, then every few hours; `stop` waits for a pass in progress. */
export function scheduleSnapshotGc(core: EngineCore): { stop(): Promise<void> } {
  let stopped = false;
  let running: Promise<unknown> = Promise.resolve();
  let cancel = core.ports.clock.setTimer(SNAPSHOT_GC.firstAfterMs, tick);
  function tick(): void {
    if (stopped) return;
    running = collectSnapshotGarbage(core)
      .catch((err) => core.log("snapshot gc failed", err))
      .finally(() => {
        if (!stopped) cancel = core.ports.clock.setTimer(SNAPSHOT_GC.everyMs, tick);
      });
  }
  return {
    async stop() {
      stopped = true;
      cancel();
      await running;
    },
  };
}

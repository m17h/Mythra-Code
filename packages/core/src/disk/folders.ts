// The worktrees Mythra made that are still on disk, whose work each holds and whether it can go
// (`disk.preview`, protocol.md §5.10b). Reads only: the cleanup asks again before it acts.
import { existsSync } from "node:fs";
import {
  attemptTitle,
  type Checkout,
  type DiskFolder,
  type DiskWork,
  type ProjectId,
  type Thread,
  type ThreadId,
} from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { leaseState, loadLeaseRow } from "../engine/leases.ts";
import { LIVE_TURN_STATUSES, parseDocs } from "../engine/rows.ts";
import { folderReason } from "../land/cleanup.ts";
import type { Store } from "../store/store.ts";
import type { Size } from "./sizes.ts";

export interface Worktree {
  checkout: Checkout;
  /** The project folder: the repository it's a worktree of. */
  repo: string;
  /** Its first thread, whose actor takes and frees its lease (as `checkout.remove`). */
  owner: Thread;
  work: DiskWork;
  /** When a thread in it last changed. */
  changedAt: number;
}

/** Done with, best last: what several threads in one folder come to is the least finished of them. */
const WORK: readonly DiskWork[] = ["open", "kept", "archived", "discarded", "handedOff", "landed"];

function workOf(t: Thread): DiskWork {
  if (t.land?.state === "landed") return "landed";
  if (t.state === "archived" || t.state === "handedOff") return t.state;
  if (t.review === "discarded" || t.review === "kept") return t.review;
  return "open";
}

/** Every worktree Mythra made that wasn't removed, or the ones named. */
export async function managedWorktrees(store: Store, ids?: readonly string[]): Promise<Worktree[]> {
  const only = ids ? "AND c.id IN (SELECT value FROM json_each(?))" : "";
  const which = `SELECT c.id FROM checkouts c WHERE c.kind = 'worktree' AND c.path != ''
     AND json_extract(c.doc, '$.removedAt') IS NULL ${only}`;
  const params = ids ? [JSON.stringify(ids)] : [];
  const { results } = await store.read([
    { sql: `SELECT doc FROM checkouts WHERE id IN (${which}) ORDER BY created_at, id`, params },
    { sql: "SELECT id, path FROM projects" },
    {
      sql: `SELECT doc FROM threads WHERE checkout_id IN (${which}) ORDER BY created_at, id`,
      params,
    },
    // A sub-agent's work is part of the thread it works for: that one says what became of it.
    {
      sql: `SELECT t.checkout_id AS checkout, r.doc AS doc FROM threads t
              JOIN threads r ON r.id = coalesce(t.root_thread_id, t.id)
             WHERE t.checkout_id IN (${which})`,
      params,
    },
  ]);
  const [checkouts, projects, threads, roots] = results;
  const repos = new Map((projects ?? []).map((p) => [String(p.id), String(p.path)]));
  const users = parseDocs<Thread>(threads ?? []);
  return parseDocs<Checkout>(checkouts ?? []).flatMap((checkout) => {
    const mine = users.filter((t) => t.checkoutId === checkout.id);
    const owner = mine[0];
    const repo = repos.get(checkout.projectId);
    if (!owner || !repo) return [];
    const works = (roots ?? [])
      .filter((r) => r.checkout === checkout.id)
      .map((r) => WORK.indexOf(workOf(JSON.parse(String(r.doc)) as Thread)));
    return {
      checkout,
      repo,
      owner,
      work: WORK[Math.min(...works)] ?? "open",
      changedAt: Math.max(...mine.map((t) => Date.parse(t.updatedAt))),
    };
  });
}

/** Git made its folder and its setup is done: it can be measured, and maybe removed. */
export const placed = (c: Checkout): boolean =>
  c.setup !== "pending" && c.setup !== "running" && !c.identity.startsWith("pending:");

/** Who uses a worktree right now, as the reason it stays; null when nobody does. */
export async function inUse(store: Store, c: Checkout): Promise<string | null> {
  if (!placed(c)) return "It's still being set up.";
  const lease = leaseState(await loadLeaseRow(store, c.identity));
  if (lease.state === "quarantined") return "An agent from before a restart may still write here.";
  if (lease.writer?.kind === "checkRun") return "Checks are running in it.";
  if (lease.writer?.kind === "gitOp") return "Another Git operation is using it.";
  const live = await store.get<{ status: string }>(
    `SELECT status FROM turns WHERE status IN ${LIVE_TURN_STATUSES} AND thread_id IN
       (SELECT t.id FROM threads t JOIN checkouts c ON c.id = t.checkout_id WHERE c.identity = ?)
     ORDER BY status = 'unresolved' LIMIT 1`,
    [c.identity],
  );
  if (live?.status === "unresolved") {
    return "Its last message may not have reached the agent. Check its thread first.";
  }
  // A turn group holds the lease until its last sub-agent is done, the thread's own turn or not.
  return live || lease.state === "held" ? "An agent is working in it." : null;
}

/** Why it can't go, or null. Asked again under its lease before anything is deleted (clean.ts). */
async function stays(core: EngineCore, w: Worktree): Promise<string | null> {
  if (!existsSync(w.repo)) return "Its project folder isn't there.";
  const busy = await inUse(core.store, w.checkout);
  if (busy) return busy;
  // Deleted by hand: there's nothing to lose, and cleanup records that it's gone.
  if (!existsSync(w.checkout.path)) return null;
  return folderReason(core, w.checkout).catch((err: unknown) => {
    core.log(`reading ${w.checkout.path} for cleanup failed`, err);
    return "Git couldn't read it.";
  });
}

/** Git reads a few worktrees at a time, not all of them at once. */
const AT_ONCE = 4;

export async function previewFolders(
  core: EngineCore,
  sizes: Readonly<Record<string, Size>>,
): Promise<{ folders: DiskFolder[] }> {
  const all = await managedWorktrees(core.store);
  const folders: DiskFolder[] = [];
  const rest = all.values();
  const worker = async () => {
    for (const w of rest) {
      const { checkout: c, owner } = w;
      folders.push({
        checkoutId: c.id,
        rev: c.rev,
        threadId: owner.id as ThreadId,
        projectId: c.projectId as ProjectId,
        title: attemptTitle(owner),
        subagent: owner.lineage.kind === "child",
        path: c.path,
        branch: c.branch ?? null,
        bytes: sizes[c.id]?.bytes ?? null,
        work: w.work,
        stays: await stays(core, w),
      });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  const size = (f: DiskFolder) => f.bytes ?? -1;
  return {
    folders: folders.sort((a, b) => size(b) - size(a) || a.title.localeCompare(b.title)),
  };
}

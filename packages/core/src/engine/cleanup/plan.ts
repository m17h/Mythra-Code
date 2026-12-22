// What removing a thread involves (protocol.md §5.3b): it and its sub-agents, whether work still goes
// on in any of them (then it stays), the folders Mythra made that go with it, and what in them
// wasn't kept. Read-only: the preview shows it, and the removal works it out again before acting.
import { relative, resolve } from "node:path";
import type { Checkout, CleanupBlocked, CleanupLoss, Thread, ThreadId } from "@mythra/protocol";
import { insideChats } from "../chats.ts";
import type { EngineCore } from "../core.ts";
import { leaseState, loadLeaseRow } from "../leases.ts";
import { parseDocs } from "../rows.ts";
import { countFiles } from "./folders.ts";

/** A folder Mythra made that goes with the thread: a managed worktree, or a chat's own folder. */
export interface Folder {
  checkout: Checkout;
  kind: "worktree" | "chat";
  /** The thread whose actor takes and frees the checkout's Git-op lease (its first thread). */
  owner: ThreadId;
}

export interface ThreadPlan {
  root: Thread;
  /** The root and its sub-agents that aren't removed yet: deepest first, the root last. */
  threads: Thread[];
  /** The root's own folder first: it's the likeliest to be open somewhere and fail. */
  folders: Folder[];
}

const NOT_REMOVED = "json_extract(doc, '$.removedAt') IS NULL";
const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/** A top-level thread that isn't removed yet, or null. */
export async function loadRoot(core: EngineCore, id: string): Promise<Thread | null> {
  const [t] = parseDocs<Thread>(
    await core.store.all("SELECT doc FROM threads WHERE id = ? AND parent_thread_id IS NULL", [id]),
  );
  return t ?? null;
}

/** Its own folder, or an empty one, is what a chat's checkout points at: never the chats root. */
function chatFolder(core: EngineCore, c: Checkout): boolean {
  return (
    c.kind === "conversationOnly" &&
    c.path !== "" &&
    insideChats(core, c.path) &&
    relative(resolve(core.chatsRoot), resolve(c.path)) !== ""
  );
}

/**
 * The folders that go: those of a checkout every other user of has been removed (or, for the
 * preview, is in the selection too: `alsoGoing`). A shared checkout another thread still uses
 * stays; a project folder is never one of them.
 */
async function foldersOf(
  core: EngineCore,
  root: Thread,
  threads: readonly Thread[],
  alsoGoing: ReadonlySet<string>,
): Promise<Folder[]> {
  const ids = threads.map((t) => t.id);
  const checkoutIds = [...new Set(threads.flatMap((t) => (t.checkoutId ? [t.checkoutId] : [])))];
  if (checkoutIds.length === 0) return [];
  const checkouts = parseDocs<Checkout>(
    await core.store.all(
      `SELECT doc FROM checkouts WHERE id IN (${marks(checkoutIds.length)})`,
      checkoutIds,
    ),
  );
  const folders: Folder[] = [];
  for (const c of checkouts) {
    if (c.removedAt) continue;
    const kind = c.kind === "worktree" ? "worktree" : chatFolder(core, c) ? "chat" : null;
    if (!kind) continue;
    const users = await core.store.all<{ id: ThreadId; removed: string | null }>(
      `SELECT id, json_extract(doc, '$.removedAt') AS removed FROM threads WHERE checkout_id = ?
         ORDER BY created_at, id`,
      [c.id],
    );
    const shared = users.some((u) => !u.removed && !ids.includes(u.id) && !alsoGoing.has(u.id));
    const owner = users[0]?.id;
    if (!shared && owner) folders.push({ checkout: c, kind, owner });
  }
  return folders.sort(
    (a, b) => Number(b.checkout.id === root.checkoutId) - Number(a.checkout.id === root.checkoutId),
  );
}

/** The thread with its sub-agents, and the folders that go with them. */
export async function planThread(
  core: EngineCore,
  root: Thread,
  alsoGoing: ReadonlySet<string> = new Set(),
): Promise<ThreadPlan> {
  const subtree = parseDocs<Thread>(
    await core.store.all(
      `SELECT doc FROM threads WHERE root_thread_id = ? AND id != ? AND ${NOT_REMOVED}
         ORDER BY depth DESC, created_at DESC, id`,
      [root.id, root.id],
    ),
  );
  const threads = [...subtree, root];
  return { root, threads, folders: await foldersOf(core, root, threads, alsoGoing) };
}

/** Why the thread has to stay for now, if it does: work still goes on in it or a sub-agent. */
export async function blockedReason(
  core: EngineCore,
  plan: ThreadPlan,
): Promise<CleanupBlocked | null> {
  const ids = plan.threads.map((t) => t.id);
  const inThreads = `thread_id IN (${marks(ids.length)})`;
  const any = async (sql: string, params: string[] = ids) =>
    (await core.store.get(sql, params)) !== undefined;
  if (await any(`SELECT 1 FROM requests WHERE ${inThreads} AND state IN ('open', 'claimed')`)) {
    return "waiting";
  }
  // A queued turn isn't work yet: it's cancelled with the thread, as when archiving (T4).
  if (
    (await any(`SELECT 1 FROM turns WHERE ${inThreads}
                  AND status IN ('starting', 'running', 'stopping', 'unresolved')`)) ||
    (await any(`SELECT 1 FROM queue_entries WHERE ${inThreads} AND state = 'dispatching'`)) ||
    (await any(`SELECT 1 FROM review_runs WHERE ${inThreads} AND status = 'running'`))
  ) {
    return "running";
  }
  if (
    await any(`SELECT 1 FROM check_runs WHERE ${inThreads}
                 AND status IN ('queued', 'preparing', 'running', 'verifying')`)
  ) {
    return "checks";
  }
  const folders = plan.folders.map((f) => f.checkout.id);
  const onFolders = folders.length > 0 ? ` OR checkout_id IN (${marks(folders.length)})` : "";
  if (
    (await any(
      `SELECT 1 FROM run_sessions WHERE (${inThreads}${onFolders})
         AND status IN ('awaitingApproval', 'preparing', 'running', 'stopping')`,
      [...ids, ...folders],
    )) ||
    (await any(
      `SELECT 1 FROM terminal_sessions WHERE (${inThreads}${onFolders})
         AND status IN ('opening', 'open')`,
      [...ids, ...folders],
    ))
  ) {
    return "run";
  }
  for (const { checkout: c } of plan.folders) {
    if (c.setup === "pending" || c.setup === "running" || c.identity.startsWith("pending:")) {
      return "setup";
    }
    // A turn group holds it until its last member ends, a sub-agent's turn included (§6).
    const lease = leaseState(await loadLeaseRow(core.store, c.identity));
    if (lease.state === "quarantined") return "quarantined";
    if (lease.state === "held") return "busy";
    if (lease.shared.runSessions + lease.shared.terminals > 0) return "run";
  }
  return null;
}

/** What removing it deletes that wasn't kept, if anything; folders that can't be read count none. */
export async function lossOf(core: EngineCore, plan: ThreadPlan): Promise<CleanupLoss | null> {
  let changes = 0;
  let files = 0;
  for (const f of plan.folders) {
    if (f.kind === "chat") files += await countFiles(f.checkout.path);
    else changes += await core.ports.git.uncommitted(f.checkout.path).catch(() => 0);
  }
  if (changes > 0) return { kind: "changes", count: changes };
  return files > 0 ? { kind: "files", count: files } : null;
}

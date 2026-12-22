// The scripts of a reproduction check (PLAN.md M4.4, lifecycle.md §9.2). The check is made for one
// task, and what the user approves is its command and the files that runs, kept as blobs named by
// their digest. Every run gets those versions, so an attempt can't pass by editing them and a change
// to the files never makes the check need approval again.
import { createHash } from "node:crypto";
import { blobRef, blobUnref, type Store } from "@mythra/core";
import { MAX_PIN_BYTES, type Pin, type ReadFiles, scriptPins } from "@mythra/exec";
import { type Git, readTreeFiles } from "@mythra/git";
import type {
  CheckDefinition,
  CheckDraft,
  CheckId,
  ProjectId,
  Receipt,
  TaskId,
  ThreadId,
} from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  invalidState,
  loadThread,
  notFound,
  parseAll,
  type Tx,
} from "./base.ts";

const OWNER = "checkDefinition";

export interface SaveArgs {
  projectId: ProjectId;
  checkId?: CheckId;
  draft: CheckDraft;
  threadId?: ThreadId;
  scripts?: "base" | "attempt";
}

/** What saving approves besides the draft, read before the command's turn on the global lane. */
export interface ApprovedScripts {
  taskId: TaskId;
  pinnedFiles: NonNullable<CheckDefinition["pinnedFiles"]>;
}

export async function approveScripts(
  a: Attached,
  git: Git,
  args: SaveArgs,
): Promise<ApprovedScripts> {
  if (!args.threadId) {
    throw new EngineError("INVALID_PARAMS", "a reproduction check needs the thread it's for");
  }
  const { store } = a;
  const { thread, project } = await loadThread(store, args.threadId);
  if (project.id !== args.projectId) throw notFound("thread", args.threadId);
  if (project.kind !== "git") {
    throw new EngineError("NOT_GIT", "A reproduction check runs on earlier files, from Git.");
  }
  if (!project.trusted) {
    throw new EngineError("PROJECT_UNTRUSTED", "checks run only in trusted projects");
  }
  const receipt = await latestReceipt(store, thread.id);
  if (args.scripts === "attempt" && !receipt) throw noReceipt();
  const start = receipt?.baseSnapshotId ?? (await taskBase(store, thread.taskId));
  const base = (start && (await snapshotOf(store, start))?.tree) || null;
  const own = receipt?.tree ?? null;
  const folder = await a.host.ports.git.liveTree(project.path).catch(() => null);
  const order = args.scripts === "attempt" ? [own, base, folder] : [base, folder, own];
  const pins = await scriptPins(
    args.draft,
    order.flatMap((tree) => (tree ? [treeFiles(git, project.path, tree)] : [])),
  );
  const big = pins.find((p) => p.bytes.length > MAX_PIN_BYTES);
  if (big) {
    throw invalidState("scriptTooBig", `${big.path} is over 1 MB, too big to keep with the check.`);
  }
  await Promise.all(pins.map((p) => a.host.ports.blobs.put(p.bytes)));
  return {
    taskId: thread.taskId,
    pinnedFiles: pins.map(({ path, digest }) => ({ path, digest })),
  };
}

/** The definition holds its scripts' blobs; a new version lets go of the old ones. */
export function holdScripts(tx: Tx, def: CheckDefinition, at: string): void {
  dropScripts(tx, def.id);
  for (const p of def.pinnedFiles ?? []) tx.write(blobRef(p.digest, OWNER, def.id, at));
}

export function dropScripts(tx: Tx, checkId: CheckId): void {
  tx.write(blobUnref(OWNER, checkId));
}

/** The approved scripts, hashed again: what runs is what was approved, or nothing does. */
export async function readScripts(a: Attached, def: CheckDefinition): Promise<Pin[]> {
  return Promise.all(
    (def.pinnedFiles ?? []).map(async ({ path, digest }) => {
      const bytes = await a.host.ports.blobs.read(digest);
      if (createHash("sha256").update(bytes).digest("hex") !== digest) {
        throw new Error(`The approved ${path} is damaged on disk`);
      }
      return { path, digest, bytes };
    }),
  );
}

/** Reads a tree's files. One byte more than a pin may have, so a cut file never equals one. */
export function treeFiles(git: Git, repo: string, tree: string): ReadFiles {
  return (paths) => readTreeFiles(git, repo, tree, paths, MAX_PIN_BYTES + 1);
}

export const noReceipt = () =>
  invalidState("noReceipt", "This thread has no Receipt yet, so there are no files to check.");

export async function latestReceipt(store: Store, threadId: ThreadId): Promise<Receipt | null> {
  const rows = await store.all(
    `SELECT doc FROM receipts WHERE id =
       (SELECT json_extract(doc, '$.latestReceiptId') FROM threads WHERE id = ?)`,
    [threadId],
  );
  return parseAll<Receipt>(rows)[0] ?? null;
}

export async function snapshotOf(
  store: Store,
  id: string,
): Promise<{ head: string; tree: string } | null> {
  const row = await store.get<{ head: string; tree: string }>(
    "SELECT head, tree FROM snapshots WHERE id = ?",
    [id],
  );
  return row ?? null;
}

async function taskBase(store: Store, taskId: TaskId): Promise<string | null> {
  const row = await store.get<{ id: string | null }>(
    "SELECT json_extract(doc, '$.baseSnapshotId') AS id FROM tasks WHERE id = ?",
    [taskId],
  );
  return row?.id ?? null;
}

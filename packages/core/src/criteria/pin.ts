// Pinning a done criterion, and finding or making the check that proves a command (lifecycle.md
// §9.4 V1, protocol.md §5.4). `pinCriterion` is also for other items: it runs inside the caller's
// transaction, so a plan item can seed a new task's criteria with the task (M5.2).
import type {
  CheckDefinition,
  CheckId,
  Criterion,
  CriterionKind,
  ItemId,
  Task,
} from "@mythra/protocol";
import { EngineError, invalidState, notFound, unsupported } from "../engine/errors.ts";
import type { EnginePorts } from "../engine/ports.ts";
import { loadDoc, loadProject, parseDocs } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import { checkRunsFor } from "../lifecycle/check-run.ts";
import type { Store } from "../store/store.ts";
import { putCriterion } from "./records.ts";

export interface CriteriaHost {
  readonly store: Store;
  readonly ports: Pick<EnginePorts, "ids" | "features">;
}

/** Who asks, and whether they may approve a command to run on this machine (scope `host`). */
export interface Asker {
  readonly id: string;
  readonly mayRun: boolean;
}

export interface Pin {
  task: Pick<Task, "id" | "projectId">;
  kind: CriterionKind;
  text: string;
  /** `command` only: the check that proves it. Without it, one is found or made. */
  checkId?: CheckId | undefined;
  /** The message or the Work log's command it comes from, in one of the task's threads. */
  sourceItemId?: ItemId | undefined;
}

/**
 * V1, in the caller's transaction, on the global lane. The task may be new in it. The same kind and
 * text pinned already answers with that criterion. The user decides what done means: a caller acting
 * for an agent must not call this (I-K6).
 */
export async function pinCriterion(
  core: CriteriaHost,
  tx: Tx,
  p: Pin,
  by: Asker,
  at: string,
): Promise<Criterion> {
  const project = await loadProject(core.store, p.task.projectId);
  // A verdict is about a tree, and only Git has one.
  if (project?.kind !== "git") {
    throw new EngineError("NOT_GIT", "Done criteria need a Git project.");
  }
  const text = tidy(p.kind, p.text);
  if (p.checkId && p.kind !== "command") {
    throw new EngineError("INVALID_PARAMS", "only a command is proven by a check");
  }
  const pinned = parseDocs<Criterion>(
    await core.store.all("SELECT doc FROM criteria WHERE task_id = ? AND removed = 0", [p.task.id]),
  ).find((c) => c.kind === p.kind && c.text === text);
  if (pinned) return pinned;
  if (p.sourceItemId) await requireItem(core.store, p.sourceItemId, p.task.id);
  const checkId =
    p.kind === "command"
      ? await linkCheck(core, tx, { ...p, text, sourceItemId: p.sourceItemId }, by, at)
      : null;
  const c: Criterion = {
    id: core.ports.ids.next("CriterionId"),
    rev: 0,
    taskId: p.task.id,
    kind: p.kind,
    text,
    version: 1,
    ...(checkId ? { checkId } : {}),
    ...(p.sourceItemId ? { sourceItemId: p.sourceItemId } : {}),
    removed: false,
  };
  return putCriterion(tx, c, null, at);
}

/** A criterion's text as it's kept. A command is one line: a check runs it as one. */
export function tidy(kind: CriterionKind, text: string): string {
  const t = text.trim();
  if (!t) throw new EngineError("INVALID_PARAMS", "a criterion needs a text");
  if (kind === "command" && /[\r\n]/.test(t)) {
    throw new EngineError("INVALID_PARAMS", "a command criterion is one line");
  }
  return t;
}

async function requireItem(store: Store, itemId: string, taskId: string): Promise<void> {
  const row = await store.get(
    "SELECT 1 FROM items i JOIN threads t ON t.id = i.thread_id WHERE i.id = ? AND t.task_id = ?",
    [itemId, taskId],
  );
  if (!row) throw notFound("item", itemId);
}

/** The check that proves a command: the one named, else one with that command (or a new one). */
export async function linkCheck(
  core: CriteriaHost,
  tx: Tx,
  p: Omit<Pin, "kind">,
  by: Asker,
  at: string,
): Promise<CheckId> {
  if (p.checkId) {
    const d = await loadCheck(core.store, p.checkId);
    if (!d || d.projectId !== p.task.projectId || !checkRunsFor(d, p.task.id)) {
      throw notFound("check", p.checkId);
    }
    if (d.state === "disabled") throw invalidState("disabled", `the check ${d.name} is turned off`);
    // A reproduction check (M4.4) says something only beside its run on the base, so its pass alone
    // must never read as done.
    if (d.kind !== "candidate") {
      throw invalidState(d.kind, `the check ${d.name} shows a problem; it can't prove a criterion`);
    }
    return d.id;
  }
  const find = core.ports.features.checks.checkFor;
  if (!find) throw unsupported("a done criterion with a command");
  const from = await folderOf(core.store, p.task.id, p.sourceItemId);
  return find.call(
    core.ports.features.checks,
    { taskId: p.task.id, projectId: p.task.projectId, command: p.text, from, by, at },
    tx,
  );
}

export const loadCheck = (s: Store, id: string) =>
  loadDoc<CheckDefinition>(s, "check_definitions", id);

/**
 * Where a new check will run, so its inputs are pinned as they are there: the attempt the command
 * comes from, else the task's newest. Null while the task has no checkout.
 */
async function folderOf(store: Store, taskId: string, itemId?: string): Promise<string | null> {
  const row = await store.get<{ path: string }>(
    `SELECT c.path FROM threads t JOIN checkouts c ON c.id = t.checkout_id
       WHERE t.task_id = ? AND c.path != '' AND json_extract(c.doc, '$.removedAt') IS NULL
       ORDER BY t.id = (SELECT thread_id FROM items WHERE id = ?) DESC, t.id DESC LIMIT 1`,
    [taskId, itemId ?? null],
  );
  return row?.path ?? null;
}

// What the engine answers about done criteria (protocol.md §5.4): one criterion's whole history, and
// where an attempt stands on every criterion of its task.
import {
  type Criterion,
  type CriterionEvaluation,
  type CriterionVersion,
  isMet,
  verdictOf,
} from "@mythra/protocol";
import { notFound } from "../engine/errors.ts";
import { loadCriterion, loadThread, parseDocs } from "../engine/rows.ts";
import type { LiveFiles } from "../evidence/live-trees.ts";
import { type FilesHost, freshVerdict, readFiles, VERDICTS } from "../evidence/read.ts";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";

const verdictFrom = (row: Row, f: LiveFiles): CriterionEvaluation =>
  freshVerdict(row, JSON.parse(String(row.doc)), f);

/** `criteria.history`: every version and verdict, newest first, held against the files now. */
export async function criteriaHistory(
  core: FilesHost,
  p: { criterionId: string; threadId?: string; limit?: number },
) {
  const criterion = await loadCriterion(core.store, p.criterionId);
  if (!criterion) throw notFound("criterion", p.criterionId);
  const versions = parseDocs<CriterionVersion>(
    await core.store.all(
      "SELECT doc FROM criterion_versions WHERE criterion_id = ? ORDER BY version DESC",
      [criterion.id],
    ),
  );
  const rows = await core.store.all(
    `${VERDICTS} WHERE e.criterion_id = ? AND (? IS NULL OR e.thread_id = ?)
       ORDER BY e.at DESC, e.id DESC LIMIT ?`,
    [criterion.id, p.threadId ?? null, p.threadId ?? null, p.limit ?? 50],
  );
  const threads = [...new Set(rows.map((r) => JSON.parse(String(r.doc)).threadId as string))];
  const files = new Map(
    await Promise.all(threads.map(async (id) => [id, await readFiles(core, id)] as const)),
  );
  const evaluations = rows.map((r) => {
    const { threadId } = JSON.parse(String(r.doc)) as CriterionEvaluation;
    return verdictFrom(r, files.get(threadId) as LiveFiles);
  });
  return { criterion, versions, evaluations };
}

export interface Standing {
  criterion: Criterion;
  /** The verdict that counts (`verdictOf`), or null without one. */
  verdict: CriterionEvaluation | null;
  /** `isMet`: the only test of "done". */
  met: boolean;
}

/**
 * Where an attempt stands on its task's done criteria, in the order they were pinned. `files` are
 * the attempt's, read now unless the caller just did. Reads only.
 */
export async function standingOf(
  core: FilesHost,
  threadId: string,
  files?: LiveFiles,
): Promise<Standing[]> {
  return standingOn(core.store, threadId, files ?? (await readFiles(core, threadId)));
}

/** The same, held against these files: a Receipt's, say. */
export async function standingOn(
  store: Store,
  threadId: string,
  files: LiveFiles,
): Promise<Standing[]> {
  const thread = await loadThread(store, threadId);
  if (!thread) throw notFound("thread", threadId);
  const criteria = parseDocs<Criterion>(
    await store.all("SELECT doc FROM criteria WHERE task_id = ? AND removed = 0 ORDER BY rowid", [
      thread.taskId,
    ]),
  );
  const verdicts = (await store.all(`${VERDICTS} WHERE e.thread_id = ?`, [threadId])).map((r) =>
    verdictFrom(r, files),
  );
  return criteria.map((criterion) => {
    const verdict = verdictOf(criterion, verdicts, threadId);
    return { criterion, verdict, met: isMet(criterion, verdict) };
  });
}

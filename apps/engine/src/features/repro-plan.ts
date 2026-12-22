// What a Receipt's reproduction checks need (lifecycle.md §9.1 K11, PLAN.md M4.4): for each check
// made for the task, one run on the files the task started from and one on what the attempt left. A
// result for the same files and version of the check is used again, and the base's by every attempt.
// The attempt's run says which of the tests that judge it the attempt itself changed. An approved
// script doesn't judge it as the attempt left it, but as it was approved (decisions/0016).

import type { Store } from "@mythra/core";
import { editedScripts, type ReadFiles } from "@mythra/exec";
import type { Git } from "@mythra/git";
import type {
  CheckDefinition,
  CheckId,
  CheckRun,
  Receipt,
  ReceiptId,
  ReviewReason,
  RiskFlag,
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
} from "./base.ts";
import { loadRuns } from "./check-rows.ts";
import { snapshotOf, treeFiles } from "./repro-scripts.ts";
import { isTestConfig } from "./risks.ts";

const LIVE: readonly CheckRun["status"][] = ["queued", "preparing", "running", "verifying"];
const RESULT: readonly CheckRun["status"][] = ["passed", "failed"];

export interface PlannedReproductions {
  receiptId: ReceiptId;
  threadId: ThreadId;
  taskId: TaskId;
  projectId: string;
  /** The repository, and what a new worktree of it is set up with. */
  repo: string;
  setupCommand: string | null;
  /** Every run the Receipt names, each check's base before its attempt. */
  runs: CheckRun[];
  /** The new ones among them, and the commit each one's tree was captured on. */
  copies: { run: CheckRun; head: string }[];
}

/**
 * `named`: the checks the user asked for now, which run again even when they have a result.
 * Otherwise every approved one. Null when there's nothing to run.
 */
export async function planReproductions(
  a: Attached,
  git: Git,
  receipt: Receipt,
  named?: readonly CheckId[],
): Promise<PlannedReproductions | null> {
  const { store } = a;
  const { project } = await loadThread(store, receipt.threadId);
  if (named && !project.trusted) {
    throw new EngineError("PROJECT_UNTRUSTED", "checks run only in trusted projects");
  }
  if (project.kind !== "git" || !project.trusted) return null;
  let defs = parseAll<CheckDefinition>(
    await store.all(
      `SELECT doc FROM check_definitions WHERE project_id = ? AND
         json_extract(doc, '$.kind') = 'reproduction' AND json_extract(doc, '$.taskId') = ?
         ORDER BY id`,
      [project.id, receipt.taskId],
    ),
  );
  for (const id of named ?? []) {
    const d = defs.find((x) => x.id === id);
    if (!d) throw notFound("check for this task", id);
    if (d.state !== "approved") throw invalidState(d.state, `check ${d.name} isn't approved`);
  }
  defs = defs.filter((d) => d.state === "approved" && (!named || named.includes(d.id)));
  if (defs.length === 0) return null;
  const base = await snapshotOf(store, receipt.baseSnapshotId);
  const own = await snapshotOf(store, receipt.snapshotId);
  if (!base || !own) return null;
  const earlier = parseAll<CheckRun>(
    await store.all(
      `SELECT doc FROM check_runs WHERE check_id IN (SELECT value FROM json_each(?))
         ORDER BY id DESC`,
      [JSON.stringify(defs.map((d) => d.id))],
    ),
  );
  const usable = named ? LIVE : [...LIVE, ...RESULT];
  const plan: PlannedReproductions = {
    receiptId: receipt.id,
    threadId: receipt.threadId,
    taskId: receipt.taskId,
    projectId: project.id,
    repo: project.path,
    setupCommand: project.worktreeSetupCommand?.trim() || null,
    runs: [],
    copies: [],
  };
  const ids = a.host.ports.ids;
  for (const def of defs) {
    const touched = await touchedTests(def, receipt, treeFiles(git, project.path, own.tree));
    for (const [target, at] of [["base", base] as const, ["attempt", own] as const]) {
      const has = earlier.find(
        (r) =>
          r.checkId === def.id &&
          r.checkVersion === def.version &&
          r.target === target &&
          r.tree === at.tree &&
          (target === "base" || r.threadId === receipt.threadId) &&
          usable.includes(r.status),
      );
      const run: CheckRun = has ?? {
        id: ids.next("CheckRunId"),
        checkId: def.id,
        checkVersion: def.version,
        kind: "reproduction",
        threadId: receipt.threadId,
        // Asked for by hand, it isn't part of how the run ended.
        ...(named ? {} : { turnId: receipt.turnId }),
        target,
        tree: at.tree,
        status: "queued",
        command: def.command,
        cwd: def.cwd ?? ".",
        toolchain: {},
        outputId: ids.next("OutputId"),
        outputTruncated: false,
        ...(target === "attempt" ? touched : {}),
      };
      plan.runs.push(run);
      if (!has) plan.copies.push({ run, head: at.head });
    }
  }
  return plan;
}

const TEST_RISKS: readonly RiskFlag["kind"][] = [
  "testsDeleted",
  "testsSkipped",
  "testsModified",
  "configChanged",
];

/**
 * What the attempt changed of what judges it. The check's approved scripts run as they were approved,
 * so an edit to one is only named. A script the attempt wrote for the check itself, or any other test
 * it changed, runs as the attempt left it, so that holds a pass back. Each file is named once, for the
 * worst reason (the order of `risks`).
 */
async function touchedTests(
  def: CheckDefinition,
  receipt: Receipt,
  read: ReadFiles,
): Promise<Pick<CheckRun, "needsReview" | "replacedScripts">> {
  const pinned = def.pinnedFiles ?? [];
  const approved = new Set(pinned.map((p) => p.path));
  const changed = new Set(receipt.files.flatMap((f) => (f.from ? [f.path, f.from] : [f.path])));
  const edited = await editedScripts(def, pinned, read, changed);
  const known = new Set([...edited, ...approved]);
  const replaced = edited.filter((p) => approved.has(p));
  const unapproved = edited.filter((p) => !approved.has(p));
  const reasons: ReviewReason[] = unapproved.length
    ? [{ kind: "reproScriptUnapproved", paths: unapproved }]
    : [];
  for (const { kind, paths } of receipt.risks) {
    if (!TEST_RISKS.includes(kind)) continue;
    const left = paths.filter(
      (p) => !known.has(p) && (kind !== "configChanged" || isTestConfig(p)),
    );
    for (const p of left) known.add(p);
    if (left.length > 0) reasons.push({ kind: kind as ReviewReason["kind"], paths: left });
  }
  return {
    ...(reasons.length > 0 ? { needsReview: reasons } : {}),
    ...(replaced.length > 0 ? { replacedScripts: replaced } : {}),
  };
}

/**
 * The Receipt naming these runs, in place of earlier ones of the same checks, with a flag for the
 * scripts its attempt edited.
 */
export async function nameReproductions(
  store: Store,
  receipt: Receipt,
  runs: readonly CheckRun[],
): Promise<Receipt> {
  const checks = new Set(runs.map((r) => r.checkId));
  const earlier = await loadRuns(store, receipt.reproRunIds ?? []);
  const all = [...earlier.filter((r) => !checks.has(r.checkId)), ...runs];
  // `reproScriptUnapproved`, and `reproScriptEdited` on a run from before `replacedScripts`.
  const scripts = (r: CheckRun) => r.needsReview?.filter((x) => x.kind.startsWith("reproScript"));
  const edited = all.flatMap((r) => [
    ...(r.replacedScripts ?? []),
    ...(scripts(r) ?? []).flatMap((x) => x.paths),
  ]);
  const risks = receipt.risks.filter((r) => r.kind !== "reproScriptEdited");
  if (edited.length > 0) {
    risks.unshift({ kind: "reproScriptEdited", paths: [...new Set(edited)].sort() });
  }
  return { ...receipt, reproRunIds: all.map((r) => r.id), risks };
}

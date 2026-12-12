import { deferUntilRemoteStateAdopted, loadStored, storeValue, subscribeRemoteStateAdoption } from "../storage";
import { isPullRequestMutationRunning } from "../pullRequestOperations";
import {
  checkpointIsRestorable,
  completeCheckpointSnapshot,
  runCheckpointLabel,
  createCheckpointSnapshot,
  deleteCheckpointSnapshot,
  partitionCheckpointsForRetention,
  readCheckpointDiff,
  restoreCheckpointSnapshot,
  type CheckpointHead,
  type CheckpointRecord,
  type CheckpointRestoreTarget,
} from "../checkpoints";
import { abandonRemoteCheckpoint, completeRemotePreparedCheckpoint } from "../remote/host/promptPreparation";
import { readWorkspaceGitInfo, setWorktreeAppliedBaseline, type ThreadWorktreeRecord } from "../worktrees";
import { isMissingGitCheckpointError } from "../checkpointGitNotice";
import { useTaskStore } from "../taskStore";
import { friendlyError } from "../errors";
import { recordError } from "../errorLog";
import { providerFromThread } from "../threadProvider";
import { normalizedProjectPath } from "../paths";
import type { ThreadSidebarIndex } from "../threadList";
import type { Project, Provider, Thread } from "../../types";

const REMOTE_CHECKPOINT_LOST = "Mythra Code closed before this run from another device finished, so only its starting point was saved.";
const REMOTE_CHECKPOINT_UNFINISHED = "This run from another device ended without permission to save its result, so only its starting point was saved.";
const REMOTE_CHECKPOINT_UNUSED = "This step from another device stopped before it began, so only its starting point was saved.";

const runningRemoteCheckpoint = (records: readonly CheckpointRecord[], threadId: string) =>
  records.find((entry) => entry.threadId === threadId && entry.remotePrepared === true && entry.status === "running");

type ValueRef<T> = { current: T };
type WriteState<T> = (next: T | ((previous: T) => T)) => void;

export interface CheckpointsContext {
  chatWorkspacePath: string;
  activeThread: Thread | null;
  activeProject: Project | null;
  activeThreadId: string | null;
  activeExecutionPath: string;
  /** Fallback provider for checkpoint records (the global settings default). */
  defaultProvider: Provider;
  threadModels: Record<string, string>;
  knownThreadsRef: ValueRef<ThreadSidebarIndex | null>;
  threadProjectBindingsRef: ValueRef<Record<string, string> | null>;
  threadWorktreesRef: ValueRef<Record<string, ThreadWorktreeRecord>>;
  persistThreadWorktrees: WriteState<Record<string, ThreadWorktreeRecord>>;
  refreshDiffFor: (threadId: string, projectPath: string) => Promise<void>;
  setError: (error: string | null) => void;
  setTransientStatus: (message: string) => void;
  /** An automatic checkpoint was skipped because this exact folder has no Git. */
  onCheckpointGitMissing?: (notice: { threadId: string; workspacePath: string }) => void;
  /** A folder previously without Git can now take automatic checkpoints. */
  onCheckpointGitAvailable?: (workspacePath: string) => void;
}

interface CheckpointPorts {
  confirm: (message: string) => Promise<boolean>;
  waitForProviderRecovery: (provider: "claude" | "cursor", threadId: string) => Promise<void>;
  waitForCodexRecovery: (threadId: string) => Promise<void>;
}

interface CheckpointState {
  checkpoints: CheckpointRecord[];
  checkpointHeads: Record<string, CheckpointHead>;
  checkpointBusyId: string | null;
  checkpointPreview: { id: string; diff: string; reveal?: boolean } | null;
}

const RECORDS_KEY = "kiwi.checkpoints";
const HEADS_KEY = "kiwi.checkpointHeads";

/** One owner per hydrated host. A view can reconnect without starting a
 * second Git queue or treating a live capture as a crashed application. */
export function createCheckpointService(ports: CheckpointPorts) {
  let context: CheckpointsContext;
  let state: CheckpointState = {
    checkpoints: loadStored<CheckpointRecord[]>(RECORDS_KEY, []),
    checkpointHeads: loadStored<Record<string, CheckpointHead>>(HEADS_KEY, {}),
    checkpointBusyId: null,
    checkpointPreview: null,
  };
  const checkpointsRef = { current: state.checkpoints };
  const startupRows = state.checkpoints.filter((row) => row.status === "running");
  const listeners = new Set<() => void>();
  function publish(patch: Partial<CheckpointState>) {
    state = { ...state, ...patch };
    checkpointsRef.current = state.checkpoints;
    for (const listener of [...listeners]) listener();
  }
  const setCheckpointBusyId = (checkpointBusyId: string | null) => publish({ checkpointBusyId });
  const setCheckpointPreview: WriteState<CheckpointState["checkpointPreview"]> = (next) => {
    publish({ checkpointPreview: typeof next === "function" ? next(state.checkpointPreview) : next });
  };

  // A successful before-snapshot is a receipt even if a remote commit
  // currently fences the persisted list. Never infer ownership from row order.
  interface Receipt {
    record: CheckpointRecord;
    predecessorTurn?: string;
    recovered?: boolean;
  }
  const activeRuns = new Map<string, Receipt>();
  const preparingRuns = new Map<string, string>();
  const finalizing = new Map<string, { record: CheckpointRecord; done: Promise<void> }>();
  const projectQueues = new Map<string, Promise<void>>();
  const unsupportedPaths = new Set<string>();

  const runCheckpointProjectOperation = async <T,>(
    workspacePath: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const key = normalizedProjectPath(workspacePath);
    const previous = projectQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    projectQueues.set(key, tail);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (projectQueues.get(key) === tail) {
        projectQueues.delete(key);
      }
    }
  };

  function persistCheckpoints(update: (current: CheckpointRecord[]) => CheckpointRecord[]): void {
    // Apply functional mutations to the authoritative rows after remote adoption.
    // Defer the pruning side effects with the mutation that decided them.
    if (deferUntilRemoteStateAdopted(RECORDS_KEY, () => persistCheckpoints(update))) return;
    const next = update(state.checkpoints);
    if (next === state.checkpoints) return;
    const protectedIds = new Set([
      ...Object.values(state.checkpointHeads).map((head) => head.checkpointId),
      ...Array.from(activeRuns.values(), ({ record }) => record.id),
      ...finalizing.keys(),
    ]);
    const { kept, pruned } = partitionCheckpointsForRetention(next, protectedIds);
    storeValue(RECORDS_KEY, kept);
    publish({ checkpoints: kept });
    for (const record of pruned) {
      if (!record.workspacePath || !record.beforeCommit || record.remotePrepared) continue;
      void runCheckpointProjectOperation(
        record.workspacePath,
        () => deleteCheckpointSnapshot(record.id, record.workspacePath!),
      ).catch(() => undefined);
    }
  }

  function persistCheckpointHead(workspacePath: string, head: CheckpointHead | null): void {
    if (deferUntilRemoteStateAdopted(RECORDS_KEY, () => persistCheckpointHead(workspacePath, head))) return;
    if (deferUntilRemoteStateAdopted(HEADS_KEY, () => persistCheckpointHead(workspacePath, head))) return;
    if (head && !state.checkpoints.some((row) => row.id === head.checkpointId)) return;
    const key = normalizedProjectPath(workspacePath);
    const next = { ...state.checkpointHeads };
    if (head) next[key] = head;
    else delete next[key];
    storeValue(HEADS_KEY, next);
    publish({ checkpointHeads: next });
  }

  function bindTurn(receipt: Receipt, turnId: string) {
    if (receipt.record.turnId || receipt.predecessorTurn === turnId || receipt.recovered) return;
    receipt.record = { ...receipt.record, turnId };
    const id = receipt.record.id;
    persistCheckpoints((rows) => rows.map((row) => row.id === id && row.status === "running" && !row.turnId
      ? { ...row, turnId } : row));
  }

  function observeTurnOwnership() {
    return useTaskStore.subscribe((current, previous) => {
      if (!activeRuns.size || current.tasks === previous.tasks) return;
      for (const [threadId, receipt] of activeRuns) {
        if (receipt.record.turnId || receipt.recovered) continue;
        const turnId = current.tasks[threadId]?.activeTurnId;
        if (turnId && previous.tasks[threadId]?.activeTurnId !== turnId) bindTurn(receipt, turnId);
      }
    });
  }

  /** A remote run ended with no way to save its after-snapshot. Says so, without touching Git. */
  const settleRemoteCheckpoint = (id: string, error: string) => {
    persistCheckpoints((current) => current.map((entry) => entry.id === id && entry.remotePrepared && entry.status === "running"
      ? { ...entry, status: "interrupted", completedAt: Date.now(), error } : entry));
  };

  const beginRunCheckpoint = async (
    threadId: string,
    workspacePath: string,
    prompt: string,
    provider: Provider,
    model: string,
  ): Promise<string | undefined> => {
    const { chatWorkspacePath, knownThreadsRef, threadProjectBindingsRef } = context;
    const pathKey = normalizedProjectPath(workspacePath);
    if (chatWorkspacePath && pathKey === normalizedProjectPath(chatWorkspacePath)) return undefined;
    // Claim preparation before the first await, including the cached-folder
    // probe. A stop or a newer preparation must also invalidate that read.
    const id = crypto.randomUUID();
    preparingRuns.set(threadId, id);
    if (unsupportedPaths.has(pathKey)) {
      // Git can appear outside the app (a terminal, or the model running
      // `git init`). A read-only look keeps that discoverable without
      // creating, then discarding, a checkpoint record on every turn.
      const info = await readWorkspaceGitInfo(workspacePath).catch(() => null);
      if (preparingRuns.get(threadId) !== id) return undefined;
      if (!info || !info.isRepo || !info.isRoot || info.error) {
        preparingRuns.delete(threadId);
        // Still no Git at all: the notification decides whether this folder
        // was already announced, so a preempted notice can return later.
        if (info && !info.isRepo && !info.error) context.onCheckpointGitMissing?.({ threadId, workspacePath });
        return undefined;
      }
      unsupportedPaths.delete(pathKey);
      context.onCheckpointGitAvailable?.(workspacePath);
    }
    const parent = state.checkpointHeads[pathKey];
    const taskState = useTaskStore.getState();
    const predecessorTurn = taskState.tasks[threadId]?.lastCompletedTurnId;
    const overlappingRun = Object.entries(taskState.statuses).some(([candidateId, taskStatus]) => {
      if (candidateId === threadId || (taskStatus !== "starting" && taskStatus !== "running" && !taskState.workflowOwners[candidateId])) return false;
      const binding = taskState.tasks[candidateId]?.workspacePath
        ?? threadProjectBindingsRef.current?.[candidateId];
      return Boolean(binding && normalizedProjectPath(binding) === pathKey);
    });
    const label = runCheckpointLabel(prompt);
    const checkpoint: CheckpointRecord = {
      id,
      threadId,
      workspacePath,
      threadLabel: knownThreadsRef.current?.[threadId]?.name || knownThreadsRef.current?.[threadId]?.preview || prompt.slice(0, 72),
      provider,
      model,
      label,
      createdAt: Date.now(),
      status: "running",
      parentId: parent?.checkpointId,
      parentPosition: parent?.position,
      overlappingRun,
    };
    // Preparation has its own identity: an older snapshot cannot replace a
    // newer preparation, and a predecessor's completion cannot finalize a
    // snapshot whose initial capture has not even finished.
    persistCheckpoints((current) => [
      checkpoint,
      ...current.map((entry) => (
        overlappingRun
        && entry.status === "running"
        && entry.workspacePath
        && normalizedProjectPath(entry.workspacePath) === pathKey
          ? { ...entry, overlappingRun: true }
          : entry
      )),
    ]);
    try {
      const snapshot = await runCheckpointProjectOperation(
        workspacePath,
        async () => preparingRuns.get(threadId) === id
          ? createCheckpointSnapshot(id, workspacePath, `${label} · before`)
          : undefined,
      );
      if (!snapshot || preparingRuns.get(threadId) !== id) {
        persistCheckpoints((current) => current.filter((entry) => entry.id !== id));
        if (snapshot) void runCheckpointProjectOperation(
          workspacePath,
          () => deleteCheckpointSnapshot(id, workspacePath),
        ).catch(() => undefined);
        return undefined;
      }
      preparingRuns.delete(threadId);
      const captured = {
        repoRoot: snapshot.repoRoot,
        beforeCommit: snapshot.commit,
        fileCount: snapshot.fileCount,
        branch: snapshot.branch ?? undefined,
        head: snapshot.head ?? undefined,
      };
      const displaced = activeRuns.get(threadId);
      if (displaced?.recovered) interruptRecovery(displaced.record);
      activeRuns.set(threadId, { record: { ...checkpoint, ...captured }, predecessorTurn });
      persistCheckpoints((current) => current.map((entry) => entry.id === id ? { ...entry, ...captured } : entry));
      unsupportedPaths.delete(pathKey);
      context.onCheckpointGitAvailable?.(workspacePath);
      return id;
    } catch (reason) {
      const ownsPreparation = preparingRuns.get(threadId) === id;
      if (ownsPreparation) preparingRuns.delete(threadId);
      if (activeRuns.get(threadId)?.record.id === id) activeRuns.delete(threadId);
      const message = friendlyError(reason);
      persistCheckpoints((current) => current.filter((entry) => entry.id !== id));
      void runCheckpointProjectOperation(
        workspacePath,
        () => deleteCheckpointSnapshot(id, workspacePath),
      ).catch(() => undefined);
      // A cancelled/replaced attempt cannot announce stale folder state or
      // repopulate the unsupported cache after a newer preparation succeeds.
      if (!ownsPreparation) return undefined;
      if (/Checkpoints (?:currently )?require/i.test(message)) {
        unsupportedPaths.add(pathKey);
        if (isMissingGitCheckpointError(message)) {
          // A notification offers to set Git up; the thread itself carries no
          // permanent row, because that state can change at any time.
          context.onCheckpointGitMissing?.({ threadId, workspacePath });
          return undefined;
        }
        useTaskStore.getState().upsertActivity(threadId, {
          id: `checkpoint-unavailable-${id}`,
          kind: "warning",
          title: "Automatic checkpoints unavailable",
          detail: `${message}. The model can still work, but Mythra Code cannot create restorable file snapshots here.`,
        });
      } else {
        recordError(`Could not create the automatic checkpoint: ${message}`);
        useTaskStore.getState().upsertActivity(threadId, {
          id: `checkpoint-failed-${id}`,
          kind: "warning",
          title: "Automatic checkpoint failed",
          detail: message,
        });
      }
      return undefined;
    }
  };

  const finalizeRunCheckpoint = async (
    threadId: string,
    turnId?: string,
    completionStatus: "ready" | "interrupted" | "recovered" = "ready",
  ) => {
    const receipt = activeRuns.get(threadId);
    // The workflow runner can explicitly await an event router's in-flight
    // capture, even if a new turn has already reserved its own receipt.
    for (const { record, done } of finalizing.values()) {
      if (record.threadId === threadId && (turnId ? record.turnId === turnId : !receipt)) return done;
    }
    if (!receipt) {
      // Every turn-end path lands here, so another device's run finishes natively too.
      const prepared = runningRemoteCheckpoint(checkpointsRef.current, threadId);
      if (!prepared) return;
      const saved = await completeRemotePreparedCheckpoint(prepared.id, turnId)?.catch(() => null);
      // Null is an unconfirmed native step: its recovery owns the row, not this path.
      if (saved === null || saved) return;
      settleRemoteCheckpoint(prepared.id, REMOTE_CHECKPOINT_UNFINISHED);
      return;
    }
    if (turnId && (receipt.predecessorTurn === turnId
      || (receipt.record.turnId && receipt.record.turnId !== turnId))) return;
    if (!turnId && completionStatus === "ready" && receipt.record.turnId
      && useTaskStore.getState().tasks[threadId]?.activeTurnId) return;
    // A replay must not borrow the identity of an older unbound record.
    if (receipt.recovered && turnId && !receipt.record.turnId) return;
    if (turnId) bindTurn(receipt, turnId);
    const checkpoint = receipt.record;
    activeRuns.delete(threadId);
    const done = finishSnapshot(checkpoint, receipt.recovered && completionStatus === "ready" ? "recovered" : completionStatus).finally(() => finalizing.delete(checkpoint.id));
    finalizing.set(checkpoint.id, { record: checkpoint, done });
    return done;
  };

  async function finishSnapshot(checkpoint: CheckpointRecord, completionStatus: "ready" | "interrupted" | "recovered") {
    const { id, workspacePath, turnId } = checkpoint;
    if (!workspacePath || checkpoint.remotePrepared) return;
    try {
      const result = await runCheckpointProjectOperation(
        workspacePath,
        () => completeCheckpointSnapshot(id, workspacePath, `${checkpoint.label} · completed`),
      );
      const completedAt = Date.now();
      const commit = () => {
        if (deferUntilRemoteStateAdopted(RECORDS_KEY, commit)) return;
        // Discard/deletion may have won while Git or remote adoption awaited.
        const current = state.checkpoints.find((row) => row.id === id);
        if (!current || current.status !== "running" || current.remotePrepared) return;
        persistCheckpoints((rows) => rows.map((entry) => entry.id === id ? {
          ...entry,
          turnId: turnId ?? entry.turnId,
          status: completionStatus,
          completedAt,
          afterCommit: result.snapshot.commit,
          fileCount: result.snapshot.fileCount,
          changedFiles: result.changedFiles,
          additions: result.additions,
          deletions: result.deletions,
        } : entry));
        if (state.checkpoints.some((row) => row.id === id)) {
          persistCheckpointHead(workspacePath, { checkpointId: id, position: "after" });
        }
      };
      commit();
    } catch (reason) {
      const message = friendlyError(reason);
      persistCheckpoints((current) => current.map((entry) => entry.id === id ? {
        ...entry,
        status: "failed",
        completedAt: Date.now(),
        error: message,
      } : entry));
      recordError(`Could not finish checkpoint “${checkpoint.label}”: ${message}`);
    }
  }

  const discardRunCheckpoint = (threadId: string, expectedCheckpointId?: string) => {
    const prepared = runningRemoteCheckpoint(checkpointsRef.current, threadId);
    if (prepared && (expectedCheckpointId === undefined || expectedCheckpointId === prepared.id)) {
      settleRemoteCheckpoint(prepared.id, REMOTE_CHECKPOINT_UNUSED);
      abandonRemoteCheckpoint(threadId);
    }
    const preparingId = preparingRuns.get(threadId);
    if (preparingId && (expectedCheckpointId === undefined || expectedCheckpointId === preparingId)) {
      preparingRuns.delete(threadId);
      // Its own capture path removes the row and any ref already in flight.
      if (expectedCheckpointId === preparingId) return;
    }
    const activeId = activeRuns.get(threadId)?.record.id;
    const id = expectedCheckpointId ?? activeId;
    if (!id) return;
    if (id === activeId) activeRuns.delete(threadId);
    // A replaced preparation can still discard its own record. Never let a
    // stale failure delete a completed checkpoint or one from another thread.
    const discard = () => {
      if (deferUntilRemoteStateAdopted(RECORDS_KEY, discard)) return;
      const checkpoint = state.checkpoints.find((entry) => entry.id === id && entry.threadId === threadId);
      if (!checkpoint || checkpoint.remotePrepared || checkpoint.status !== "running") return;
      persistCheckpoints((current) => current.filter((entry) => entry.id !== id));
      if (checkpoint.workspacePath) {
        void runCheckpointProjectOperation(
          checkpoint.workspacePath,
          () => deleteCheckpointSnapshot(id, checkpoint.workspacePath!),
        ).catch(() => undefined);
      }
    };
    discard();
  };

  function interruptRecovery(checkpoint: CheckpointRecord) {
    if (activeRuns.get(checkpoint.threadId)?.record.id === checkpoint.id) activeRuns.delete(checkpoint.threadId);
    persistCheckpoints((rows) => rows.map((row) => row.id === checkpoint.id && row.status === "running" ? {
      ...row,
      status: "interrupted",
      completedAt: Date.now(),
      error: "Mythra Code could not identify the end of this run after restart. Its starting point is still available.",
    } : row));
  }

  let owner: symbol | undefined;

  async function recoverRun(receipt: Receipt, session: symbol) {
    const { threadId, turnId, provider } = receipt.record;
    const ownsRecovery = () => owner === session && activeRuns.get(threadId) === receipt;
    // Allow an immediate host remount to install its provider subscriptions.
    await Promise.resolve();
    if (!ownsRecovery()) return;
    // Replay can finish this exact turn through the normal completion path
    // or reattach a still-running native process. Give it the first claim.
    try {
      if (provider === "claude" || provider === "cursor") {
        await ports.waitForProviderRecovery(provider, threadId);
      } else {
        await ports.waitForCodexRecovery(threadId);
      }
    } catch {
      if (ownsRecovery()) interruptRecovery(receipt.record);
      return;
    }
    if (!ownsRecovery()) return;
    const task = useTaskStore.getState().tasks[threadId];
    if (task?.activeTurnId || task?.status === "running" || task?.status === "starting") {
      if (turnId && task.activeTurnId === turnId) {
        receipt.recovered = false;
        return;
      }
      interruptRecovery(receipt.record);
      return;
    }
    if (preparingRuns.has(threadId) || (turnId && task?.lastCompletedTurnId && task.lastCompletedTurnId !== turnId)) {
      interruptRecovery(receipt.record);
      return;
    }
    await finalizeRunCheckpoint(threadId, turnId, "recovered");
  }

  function recoverCheckpoints() {
    // Multiple surviving starts in a thread are ambiguous. Never attach the
    // same working tree to several historical turns.
    const candidates = new Map<string, CheckpointRecord[]>();
    for (const checkpoint of startupRows.splice(0)) {
      if (checkpoint.status === "running" && checkpoint.remotePrepared) {
        settleRemoteCheckpoint(checkpoint.id, REMOTE_CHECKPOINT_LOST);
        continue;
      }
      if (checkpoint.status === "running" && (!checkpoint.workspacePath || !checkpoint.beforeCommit)) {
        persistCheckpoints((current) => current.map((entry) => entry.id === checkpoint.id ? {
          ...entry,
          status: "failed",
          completedAt: Date.now(),
          error: "Mythra Code closed before the initial project snapshot finished.",
        } : entry));
        // checkpoint_create may have written its private Git ref immediately
        // before the renderer closed, before the returned commit could be
        // persisted. Deleting by id is safe even when no ref was created and
        // prevents that half-snapshot from leaking indefinitely.
        if (checkpoint.workspacePath) {
          void runCheckpointProjectOperation(
            checkpoint.workspacePath,
            () => deleteCheckpointSnapshot(checkpoint.id, checkpoint.workspacePath!),
          ).catch(() => undefined);
        }
        continue;
      }
      const rows = candidates.get(checkpoint.threadId) ?? [];
      rows.push(checkpoint);
      candidates.set(checkpoint.threadId, rows);
    }
    for (const [threadId, rows] of candidates) {
      if (rows.length !== 1 || activeRuns.has(threadId) || preparingRuns.has(threadId)) {
        for (const checkpoint of rows) interruptRecovery(checkpoint);
        continue;
      }
      activeRuns.set(threadId, { record: rows[0], recovered: true });
    }
  }

  /**
   * `exceptThreadId` leaves out the caller's own running turn (a model tool
   * call). Kept separate so the one-argument form stays safe as a callback.
   */
  const projectHasOtherActiveTask = (workspacePath: string, exceptThreadId: string | null): boolean => {
    // The first render can query this selector before the host publishes
    // its committed bindings. An explicit task workspace remains authoritative.
    const bindings = context?.threadProjectBindingsRef.current;
    const target = normalizedProjectPath(workspacePath);
    if (projectQueues.has(target)) return true;
    for (const [threadId, receipt] of activeRuns) {
      if (threadId !== exceptThreadId && receipt.recovered && receipt.record.workspacePath
        && normalizedProjectPath(receipt.record.workspacePath) === target) return true;
    }
    const tasks = useTaskStore.getState();
    return Object.entries(tasks.statuses).some(([threadId, taskStatus]) => {
      if (threadId === exceptThreadId) return false;
      if (taskStatus !== "starting" && taskStatus !== "running" && !tasks.workflowOwners[threadId]) return false;
      const binding = bindings?.[threadId];
      const executionPath = tasks.tasks[threadId]?.workspacePath;
      return Boolean(
        (binding && normalizedProjectPath(binding) === target)
        || (executionPath && normalizedProjectPath(executionPath) === target),
      );
    });
  };
  const projectHasActiveTask = (workspacePath: string): boolean => projectHasOtherActiveTask(workspacePath, null);

  const captureCurrentStateCheckpoint = async ({
    threadId,
    workspacePath,
    label,
    status = "ready",
    restoredFromId,
    worktreeThreadId,
    worktreeBaseline,
    serialize = true,
  }: {
    threadId: string;
    workspacePath: string;
    label: string;
    status?: CheckpointRecord["status"];
    restoredFromId?: string;
    worktreeThreadId?: string;
    worktreeBaseline?: string;
    serialize?: boolean;
  }): Promise<CheckpointRecord> => {
    const { defaultProvider, knownThreadsRef, threadModels } = context;
    const id = crypto.randomUUID();
    const pathKey = normalizedProjectPath(workspacePath);
    const parent = state.checkpointHeads[pathKey];
    const thread = knownThreadsRef.current?.[threadId];
    const checkpoint: CheckpointRecord = {
      id,
      threadId,
      workspacePath,
      threadLabel: thread?.name || thread?.preview || "Project state",
      provider: providerFromThread(thread, defaultProvider),
      model: threadModels[threadId],
      label,
      createdAt: Date.now(),
      status: "running",
      parentId: parent?.checkpointId,
      parentPosition: parent?.position,
      restoredFromId,
      worktreeThreadId,
      worktreeBaseline,
    };
    persistCheckpoints((current) => [checkpoint, ...current]);
    const capture = async () => {
      const before = await createCheckpointSnapshot(id, workspacePath, `${label} · saved`);
      const after = await completeCheckpointSnapshot(id, workspacePath, `${label} · saved`);
      const completed: CheckpointRecord = {
        ...checkpoint,
        repoRoot: before.repoRoot,
        beforeCommit: before.commit,
        afterCommit: after.snapshot.commit,
        branch: before.branch ?? undefined,
        head: before.head ?? undefined,
        fileCount: after.snapshot.fileCount,
        changedFiles: after.changedFiles,
        additions: after.additions,
        deletions: after.deletions,
        status,
        completedAt: Date.now(),
      };
      persistCheckpoints((current) => current.map((entry) => entry.id === id ? completed : entry));
      return completed;
    };
    try {
      return serialize
        ? await runCheckpointProjectOperation(workspacePath, capture)
        : await capture();
    } catch (reason) {
      persistCheckpoints((current) => current.filter((entry) => entry.id !== id));
      void runCheckpointProjectOperation(workspacePath, () => deleteCheckpointSnapshot(id, workspacePath)).catch(() => undefined);
      throw reason;
    }
  };

  const createCheckpoint = async () => {
    const { activeThread, activeProject, activeExecutionPath, setError, setTransientStatus } = context;
    if (!activeThread || !activeProject) return;
    if (projectHasActiveTask(activeExecutionPath)) {
      setError("Wait for active tasks in this project to finish before saving a manual checkpoint.");
      return;
    }
    setCheckpointBusyId("manual");
    try {
      const count = checkpointsRef.current.filter((item) => normalizedProjectPath(item.workspacePath ?? "") === normalizedProjectPath(activeExecutionPath)).length + 1;
      const checkpoint = await captureCurrentStateCheckpoint({
        threadId: activeThread.id,
        workspacePath: activeExecutionPath,
        label: `Manual checkpoint ${count}`,
      });
      persistCheckpointHead(activeExecutionPath, { checkpointId: checkpoint.id, position: "after" });
      setTransientStatus("Checkpoint saved");
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setCheckpointBusyId(null);
    }
  };

  const restoreCheckpoint = async (checkpoint: CheckpointRecord, target: CheckpointRestoreTarget) => {
    const ctx = context;
    const { activeThread, activeThreadId, activeExecutionPath, threadWorktreesRef, persistThreadWorktrees, refreshDiffFor, setError, setTransientStatus } = ctx;
    if (!checkpoint.workspacePath || !checkpointIsRestorable(checkpoint, target)) {
      setError("This older conversation marker does not contain a restorable file snapshot.");
      return;
    }
    if (isPullRequestMutationRunning(checkpoint.workspacePath)) {
      setError("Wait for the pull request operation to finish before restoring a checkpoint.");
      return;
    }
    if (projectHasActiveTask(checkpoint.workspacePath)) {
      setError("Stop every active task in this project before restoring a checkpoint.");
      return;
    }
    const action = target === "before"
      ? `restore the project to before “${checkpoint.label}”`
      : `restore the completed state of “${checkpoint.label}”`;
    if (!await ports.confirm(
      `Are you sure you want to ${action}?\n\n`
      + "The complete project source state will move to that point. Later work will leave the active folder, but Mythra Code will save the current state as a new safety checkpoint first. Git commits and ignored files are not changed.",
    )) return;
    // The confirm dialog blocks for as long as the user leaves it open; a
    // scheduler tick, workflow step, or queued turn can start editing in the
    // meantime. Re-check so the restore cannot rewrite the tree under a turn
    // that began while the dialog was up.
    if (isPullRequestMutationRunning(checkpoint.workspacePath)) {
      setError("Wait for the pull request operation to finish before restoring a checkpoint.");
      return;
    }
    if (projectHasActiveTask(checkpoint.workspacePath)) {
      setError("A task started in this project while the confirmation was open. Stop every active task before restoring a checkpoint.");
      return;
    }

    setCheckpointBusyId(checkpoint.id);
    let safetyId: string | null = null;
    try {
      await runCheckpointProjectOperation(checkpoint.workspacePath, async () => {
        const relatedWorktree = checkpoint.worktreeThreadId
          ? threadWorktreesRef.current[checkpoint.worktreeThreadId]
          : undefined;
        const safety = await captureCurrentStateCheckpoint({
          threadId: activeThread?.id ?? checkpoint.threadId,
          workspacePath: checkpoint.workspacePath!,
          label: `Safety copy before restoring ${checkpoint.label}`,
          status: "safety",
          restoredFromId: checkpoint.id,
          worktreeThreadId: relatedWorktree?.threadId,
          worktreeBaseline: relatedWorktree
            ? relatedWorktree.appliedTree ?? relatedWorktree.baseCommit
            : undefined,
          serialize: false,
        });
        safetyId = safety.id;
        await restoreCheckpointSnapshot(checkpoint.id, checkpoint.workspacePath!, target, safety.id);
        if (
          target === "after"
          && checkpoint.worktreeThreadId
          && checkpoint.worktreeBaseline
          && relatedWorktree
          && relatedWorktree.status !== "removed"
        ) {
          const restoredTree = await setWorktreeAppliedBaseline(
            checkpoint.worktreeThreadId,
            checkpoint.workspacePath!,
            checkpoint.worktreeBaseline,
          );
          persistThreadWorktrees((current) => {
            const record = current[checkpoint.worktreeThreadId!];
            if (!record) return current;
            return {
              ...current,
              [record.threadId]: {
                ...record,
                appliedTree: restoredTree,
                status: checkpoint.worktreeBaseline === record.baseCommit ? "active" : "applied",
              },
            };
          });
        }
      });
      persistCheckpoints((current) => current.map((entry) => entry.id === checkpoint.id ? {
        ...entry,
        status: target === "before" ? "restored-before" : "restored-after",
      } : entry));
      persistCheckpointHead(checkpoint.workspacePath, { checkpointId: checkpoint.id, position: target });
      setCheckpointPreview(null);
      if (activeThreadId && normalizedProjectPath(activeExecutionPath) === normalizedProjectPath(checkpoint.workspacePath)) {
        await refreshDiffFor(activeThreadId, activeExecutionPath);
      }
      setTransientStatus(target === "before" ? "Restored before run" : "Completed state restored");
    } catch (reason) {
      if (safetyId) persistCheckpointHead(checkpoint.workspacePath, { checkpointId: safetyId, position: "after" });
      setError(`Checkpoint restore stopped: ${friendlyError(reason)}${safetyId ? " Your pre-restore safety copy is available in Changes → Checkpoints." : ""}`);
    } finally {
      setCheckpointBusyId(null);
    }
  };

  const toggleCheckpointAccepted = (checkpoint: CheckpointRecord) => {
    const { setTransientStatus } = context;
    persistCheckpoints((current) => current.map((entry) => entry.id === checkpoint.id ? {
      ...entry,
      accepted: !entry.accepted,
    } : entry));
    setTransientStatus(checkpoint.accepted ? "Acceptance undone" : "Checkpoint accepted");
  };

  const previewCheckpoint = async (checkpoint: CheckpointRecord, reveal = false) => {
    const { setError } = context;
    if (!checkpoint.workspacePath || !checkpoint.afterCommit) {
      setError("This checkpoint does not have a completed file snapshot to preview.");
      return;
    }
    // Opening from a transcript is a deep link, never a toggle. The
    // existing immutable snapshot can simply be brought back into view.
    const { checkpointPreview } = state;
    if (checkpointPreview?.id === checkpoint.id) {
      setCheckpointPreview(reveal ? { ...checkpointPreview, reveal } : null);
      return;
    }
    if (reveal) setCheckpointPreview(null);
    setCheckpointBusyId(checkpoint.id);
    try {
      const diff = await runCheckpointProjectOperation(
        checkpoint.workspacePath,
        () => readCheckpointDiff(checkpoint.id, checkpoint.workspacePath!),
      );
      setCheckpointPreview({ id: checkpoint.id, diff, reveal });
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setCheckpointBusyId(null);
    }
  };

  const removeCheckpoint = async (checkpoint: CheckpointRecord) => {
    const { setError, setTransientStatus } = context;
    if (!checkpoint.workspacePath) {
      persistCheckpoints((current) => current.filter((entry) => entry.id !== checkpoint.id));
      return;
    }
    if (checkpoint.status === "running") {
      setError("Wait for this run to finish before deleting its checkpoint.");
      return;
    }
    if (!await ports.confirm(`Delete “${checkpoint.label}”?\n\nIts saved file states will no longer be restorable. Your current files and Git history will not change.`)) return;
    setCheckpointBusyId(checkpoint.id);
    try {
      await runCheckpointProjectOperation(
        checkpoint.workspacePath,
        () => deleteCheckpointSnapshot(checkpoint.id, checkpoint.workspacePath!),
      );
      persistCheckpoints((current) => current.filter((entry) => entry.id !== checkpoint.id));
      const pathKey = normalizedProjectPath(checkpoint.workspacePath);
      if (state.checkpointHeads[pathKey]?.checkpointId === checkpoint.id) {
        persistCheckpointHead(checkpoint.workspacePath, null);
      }
      setCheckpointPreview((current) => (current?.id === checkpoint.id ? null : current));
      setTransientStatus("Checkpoint deleted");
    } catch (reason) {
      setError(friendlyError(reason));
    } finally {
      setCheckpointBusyId(null);
    }
  };

  /**
   * Permanent-thread-delete cleanup: drop the thread's checkpoints, any head
   * pointing at them, and their backing git snapshots.
   */
  const forgetThreadCheckpoints = (threadId: string) => {
    preparingRuns.delete(threadId);
    activeRuns.delete(threadId);
    if (deferUntilRemoteStateAdopted(RECORDS_KEY, () => forgetThreadCheckpoints(threadId))) return;
    const deletedCheckpointIds = new Set(
      checkpointsRef.current
        .filter((checkpoint) => checkpoint.threadId === threadId)
        .map((checkpoint) => checkpoint.id),
    );
    for (const [path, head] of Object.entries(state.checkpointHeads)) {
      if (deletedCheckpointIds.has(head.checkpointId)) persistCheckpointHead(path, null);
    }
    const deletedCheckpoints = checkpointsRef.current.filter((checkpoint) => checkpoint.threadId === threadId);
    for (const checkpoint of deletedCheckpoints) {
      if (checkpoint.workspacePath && !checkpoint.remotePrepared) {
        void runCheckpointProjectOperation(
          checkpoint.workspacePath,
          () => deleteCheckpointSnapshot(checkpoint.id, checkpoint.workspacePath!),
        ).catch(() => undefined);
      }
    }
    persistCheckpoints((current) => current.filter((checkpoint) => checkpoint.threadId !== threadId));
  };

  const retryUnsupportedCheckpointPath = (workspacePath: string) => {
    unsupportedPaths.delete(normalizedProjectPath(workspacePath));
  };

  const commands = {
    checkpointsRef,
    runCheckpointProjectOperation,
    persistCheckpoints,
    persistCheckpointHead,
    beginRunCheckpoint,
    retryUnsupportedCheckpointPath,
    finalizeRunCheckpoint,
    discardRunCheckpoint,
    settleRemoteCheckpoint,
    projectHasActiveTask,
    projectHasOtherActiveTask,
    captureCurrentStateCheckpoint,
    createCheckpoint,
    restoreCheckpoint,
    toggleCheckpointAccepted,
    previewCheckpoint,
    removeCheckpoint,
    forgetThreadCheckpoints,
  };

  function start() {
    if (owner) throw new Error("The checkpoint service already has an owner.");
    const session = Symbol();
    owner = session;
    const stopRecords = subscribeRemoteStateAdoption(RECORDS_KEY, (value) => publish({ checkpoints: value as CheckpointRecord[] }));
    const stopHeads = subscribeRemoteStateAdoption(HEADS_KEY, (value) => publish({ checkpointHeads: value as Record<string, CheckpointHead> }));
    const stopObserving = observeTurnOwnership();
    const stop = () => {
      if (owner !== session) return;
      owner = undefined;
      stopObserving();
      stopRecords();
      stopHeads();
    };
    try {
      recoverCheckpoints();
      for (const receipt of activeRuns.values()) {
        if (receipt.recovered) void recoverRun(receipt, session);
      }
      return stop;
    } catch (reason) {
      stop();
      throw reason;
    }
  }

  return {
    commands,
    start,
    update(next: CheckpointsContext) { context = next; },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

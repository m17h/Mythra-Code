/**
 * Thread registry: the per-thread records that outlive a turn, held in one
 * vanilla store instead of `App.tsx` refs and `usePersistedState` pairs.
 *
 * This registry owns all nine storage keys and their adoption listeners.
 * Existing storage keys and JSON formats are preserved.
 *
 * Two write disciplines exist today and both are kept:
 *
 * - **Direct** keys (`kiwi.knownThreads`, `kiwi.threadProjects`) are written with a bare `storeValue`. They are never deferred
 *   behind a remote state fence, and some sites write even when nothing
 *   changed (`rememberThread`, `forgetThreadSidebarEntry`, the `loadThreads`
 *   reconciliations). Remote adoption takes only object values.
 * - **Persisted** keys (all others) follow the same rules as `usePersistedStateRef`
 *   (`src/hooks/usePersistedState.ts`): a write during a remote state commit
 *   is deferred until adoption and a value update is rebased over the adopted
 *   value; an identity-equal result is dropped without a write; remote
 *   adoption takes the value as is.
 *
 * Not here on purpose:
 * - The active thread and the visible thread list. They are UI state.
 * - Side effects App runs next to these writes (runtime-performance
 *   provider registration, turn-context and question cleanup). The caller
 *   keeps them.
 * - Pull request records (`kiwi.threadPullRequests`); they have their own
 *   owner.
 *
 * Remote adoption coverage: every remote write of these keys goes through
 * `withRemoteStateCommit` (thread rows, pin, settings, handoffs, worktree and
 * checkpoint ops, prompt preparation) or `recoverRemoteStateRows`, and both
 * notify `subscribeRemoteStateAdoption` listeners, so subscribing per key
 * covers all of them. Startup normalization only runs on load.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ArchivedThread, Provider, Thread, ThreadHandoff, ThreadReasoning } from "../../types";
import type { WireExecutionSettings } from "../remote/wire";
import type { ThreadWorktreeRecord } from "../worktrees";
import type { OwnershipLinks } from "../nativeAgentLinks";
import {
  deferUntilRemoteStateAdopted,
  loadStored,
  storeValue,
  subscribeRemoteStateAdoption,
} from "../storage";
import {
  compactSidebarIndex,
  forgetSidebarThread,
  reconcileSidebarIndex,
  rememberSidebarThread,
  repairRootThreadMetadata,
  type ThreadSidebarIndex,
} from "../threadList";
import { rebasePersistedIntent } from "../persistedIntent";
export { rebasePersistedIntent };
import { normalizedProjectPath } from "../paths";
import { providerFromThread } from "../threadProvider";
import type { EngineRegistrySource, EngineTaskStatus, EngineThreadRow, RegistryEvent } from "./protocol";

// ---------------------------------------------------------------------------
// Keys and state
// ---------------------------------------------------------------------------

export const THREAD_REGISTRY_KEYS = {
  knownThreads: "kiwi.knownThreads",
  threadProjects: "kiwi.threadProjects",
  threadWorktrees: "kiwi.threadWorktrees",
  pinnedThreads: "kiwi.pinnedThreads",
  archivedThreads: "kiwi.archivedThreads",
  threadModels: "kiwi.threadModels",
  threadReasoning: "kiwi.threadReasoning",
  threadExecutionPreferences: "kiwi.threadExecutionPreferences",
  threadHandoffs: "kiwi.threadHandoffs",
} as const;

export type ThreadRegistryField = keyof typeof THREAD_REGISTRY_KEYS;

export interface ThreadRegistryState {
  /** Sidebar index including titles. */
  knownThreads: ThreadSidebarIndex;
  /** Thread id to logical project path. */
  threadProjects: Record<string, string>;
  threadWorktrees: Record<string, ThreadWorktreeRecord>;
  /** Order is pin order. */
  pinnedThreads: string[];
  /** Newest archive first. */
  archivedThreads: ArchivedThread[];
  threadModels: Record<string, string>;
  threadReasoning: Record<string, ThreadReasoning>;
  /** Execution preferences saved by a paired device. */
  threadExecutionPreferences: Record<string, WireExecutionSettings>;
  threadHandoffs: Record<string, ThreadHandoff>;
}

/** Same shape as `PersistedUpdate` in `src/hooks/usePersistedState.ts`. */
export type RegistryUpdate<T> = T | ((current: T) => T);

/** Keys App holds in a ref and writes with a bare `storeValue`. */
const DIRECT_FIELDS: ReadonlySet<ThreadRegistryField> = new Set(["knownThreads", "threadProjects"]);

const FIELDS = Object.keys(THREAD_REGISTRY_KEYS) as ThreadRegistryField[];

// ---------------------------------------------------------------------------
// Mirrors of logic that is private to App.tsx or React-bound modules
// ---------------------------------------------------------------------------

const COMPOSER_REASONING_EFFORTS: ThreadReasoning["reasoningEffort"][] = ["default", "low", "medium", "high", "xhigh", "max"];

/** Migrate the legacy ultra effort when opening stored thread settings. */
export function sanitizeThreadReasoningRecords(value: unknown): Record<string, ThreadReasoning> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([threadId, reasoning]) => {
    if (!reasoning || typeof reasoning !== "object") return [];
    const rawEffort = (reasoning as Partial<ThreadReasoning>).reasoningEffort;
    if (typeof rawEffort !== "string" || (rawEffort !== "ultra" && !COMPOSER_REASONING_EFFORTS.includes(rawEffort as ThreadReasoning["reasoningEffort"]))) return [];
    return [[threadId, { reasoningEffort: rawEffort === "ultra" ? "max" : rawEffort as ThreadReasoning["reasoningEffort"], ultra: false }]];
  }));
}

/**
 * Copy of `withoutHostPreference` (`src/lib/remote/host/executionPreferences.ts`).
 * Importing that module would pull the provider runtime modules into the
 * engine; the test checks both produce the same JSON.
 */
export function withoutHostPreference(current: Record<string, WireExecutionSettings>, threadId: string, key: "permission" | "serviceTier"): Record<string, WireExecutionSettings> {
  const { [key]: _replaced, ...kept } = current[threadId] ?? {};
  return { ...current, [threadId]: kept };
}

function withoutKey<T>(current: Record<string, T>, threadId: string): Record<string, T> {
  if (!(threadId in current)) return current;
  const next = { ...current };
  delete next[threadId];
  return next;
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** The storage functions the registry uses. Defaults to `src/lib/storage.ts`. */
export interface ThreadRegistryPersistence {
  load<T>(key: string, fallback: T): T;
  store(key: string, value: unknown): void;
  /** `deferUntilRemoteStateAdopted`: true when the mutation was queued behind a remote commit. */
  deferUntilAdopted(key: string, mutation: () => void): boolean;
  subscribeAdoption(key: string, listener: (value: unknown) => void): () => void;
}

export const storagePersistence: ThreadRegistryPersistence = {
  load: loadStored,
  store: (key, value) => { storeValue(key, value); },
  deferUntilAdopted: deferUntilRemoteStateAdopted,
  subscribeAdoption: subscribeRemoteStateAdoption,
};

/** Per-thread state the registry does not own (task store, ownership links, schedules). */
export interface ThreadRowLiveState {
  status?: EngineTaskStatus;
  unread?: boolean;
  waiting?: boolean;
  parentThreadId?: string;
  scheduledCount?: number;
}

export interface ThreadRegistryOptions {
  persistence?: ThreadRegistryPersistence;
  /** Fallback for `providerFromThread`; App passes `projectDefaultProvider`. */
  defaultProvider?: () => Provider;
  /** Fills the row fields owned elsewhere. Call `refreshRows()` when they change. */
  liveRowState?: (threadId: string, thread: Thread) => ThreadRowLiveState | undefined;
}

type RemovalReason = Extract<RegistryEvent, { type: "thread.removed" }>["reason"];
type RegistryChange = Exclude<RegistryEvent, { type: "registry.snapshot" }>;

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export interface ThreadRegistry extends EngineRegistrySource {
  readonly store: StoreApi<ThreadRegistryState>;
  getState(): ThreadRegistryState;
  /**
   * Generic setter with the same contract as the holder App uses for `field`
   * today: `usePersistedStateRef`'s setter for persisted keys, ref assignment
   * plus `storeValue` (always writes, never deferred) for direct keys.
   */
  update<F extends ThreadRegistryField>(field: F, change: RegistryUpdate<ThreadRegistryState[F]>): void;

  // kiwi.knownThreads
  /** App.tsx:2858 `rememberThread` (the caller keeps `registerRuntimePerformanceProvider`). */
  rememberThread(thread: Thread): void;
  /** App.tsx:2869 `forgetThreadSidebarEntry`, the sidebar part of `forgetThread` (App.tsx:2875). Writes even when absent. */
  forgetThread(threadId: string): void;
  /** App.tsx:3190, 3283, 3298 in `loadThreads`. Always writes; returns the new index. */
  reconcileKnownThreads(runtimeThreads: Thread[]): ThreadSidebarIndex;
  /** App.tsx:2885 root-metadata repair effect. Writes only when a record changed. */
  repairKnownThreads(childLinks: OwnershipLinks, rootIds?: ReadonlySet<string>): void;

  // kiwi.threadProjects
  /** App.tsx:2850 `bindThreadToProject`. Skips the write when the normalized path is unchanged. */
  bindThreadToProject(threadId: string, projectPath: string): void;
  /** App.tsx:7766 in `deleteThreadRecord`. Writes only when bound. */
  unbindThreadProject(threadId: string): void;

  // kiwi.threadWorktrees
  /** `{ ...current, [threadId]: record }`: App.tsx:2407, 8069, 8129, 8193, 8279, 8351; useTurnRunner.ts:1195, 1645. */
  setThreadWorktree(threadId: string, record: ThreadWorktreeRecord): void;
  /**
   * App.tsx:7773 (`deleteThreadRecord`), which returns `current` when absent.
   * App.tsx:8292 and 8326 delete without that check; they map to
   * `update("threadWorktrees", …)` with their own updater.
   */
  removeThreadWorktree(threadId: string): void;

  // kiwi.pinnedThreads
  /** App.tsx:7814 `toggleThreadPin`: a value update (rebased if deferred), appends when pinning. */
  togglePinned(threadId: string): void;
  /**
   * Functional update. Unpinning mirrors App.tsx:7763 (`deleteThreadRecord`).
   * Pinning appends like `toggleThreadPin` and is a no-op when already pinned.
   */
  setPinned(threadId: string, pinned: boolean): void;

  // kiwi.archivedThreads
  /**
   * App.tsx:7578-7580 in `archiveThreadRecord`: the path is the normalized
   * project binding or cwd, the provider falls back to `openai`, and the new
   * record goes first. `label` is resolved by the caller (App.tsx:7569).
   */
  archive(thread: Thread, label: string, archivedAt?: number): void;
  /** App.tsx:7675 (`unarchiveThread`) and 7752 (`deleteThreadRecord`). Always writes a filtered copy. */
  restore(threadId: string): void;

  // kiwi.threadModels
  /** App.tsx:2221 `persistThreadModel`. */
  setThreadModel(threadId: string, model: string): void;
  /** App.tsx:2426 `forgetThreadModel`. */
  forgetThreadModel(threadId: string): void;

  // kiwi.threadReasoning
  /** App.tsx:2225 `persistThreadReasoning`. Stores `reasoning` as given. */
  setThreadReasoning(threadId: string, reasoning: ThreadReasoning): void;
  /** App.tsx:2435 `forgetThreadReasoning`. */
  forgetThreadReasoning(threadId: string): void;

  // kiwi.threadExecutionPreferences
  /**
   * App.tsx:2482 and 2493: a local permission or Fast choice drops what a
   * paired device saved for that one setting. Like App, it writes only when
   * the setting is present.
   */
  clearExecutionPreference(threadId: string, key: "permission" | "serviceTier"): void;

  // kiwi.threadHandoffs
  /** App.tsx:6308. */
  setHandoff(threadId: string, handoff: ThreadHandoff): void;
  /** App.tsx:7753 in `deleteThreadRecord`. */
  forgetHandoff(threadId: string): void;

  /** Re-derive rows after `liveRowState` inputs changed, emitting upserts for changed rows. */
  refreshRows(): void;
  /** Stop adopting remote commits. */
  dispose(): void;
}

function loadInitialState(persistence: ThreadRegistryPersistence): ThreadRegistryState {
  return {
    // App.tsx:607 `initialKnownThreads`.
    knownThreads: compactSidebarIndex(persistence.load<ThreadSidebarIndex>(THREAD_REGISTRY_KEYS.knownThreads, {})),
    // App.tsx:1294.
    threadProjects: persistence.load<Record<string, string>>(THREAD_REGISTRY_KEYS.threadProjects, {}),
    threadWorktrees: persistence.load<Record<string, ThreadWorktreeRecord>>(THREAD_REGISTRY_KEYS.threadWorktrees, {}),
    pinnedThreads: persistence.load<string[]>(THREAD_REGISTRY_KEYS.pinnedThreads, []),
    archivedThreads: persistence.load<ArchivedThread[]>(THREAD_REGISTRY_KEYS.archivedThreads, []),
    threadModels: persistence.load<Record<string, string>>(THREAD_REGISTRY_KEYS.threadModels, {}),
    threadReasoning: sanitizeThreadReasoningRecords(persistence.load<unknown>(THREAD_REGISTRY_KEYS.threadReasoning, {})),
    threadExecutionPreferences: persistence.load<Record<string, WireExecutionSettings>>(THREAD_REGISTRY_KEYS.threadExecutionPreferences, {}),
    threadHandoffs: persistence.load<Record<string, ThreadHandoff>>(THREAD_REGISTRY_KEYS.threadHandoffs, {}),
  };
}

function sameRow(left: EngineThreadRow, right: EngineThreadRow): boolean {
  return left.thread === right.thread && left.projectPath === right.projectPath && left.worktreePath === right.worktreePath
    && left.provider === right.provider && left.status === right.status && left.archived === right.archived
    && left.pinned === right.pinned && left.unread === right.unread && left.waiting === right.waiting
    && left.parentThreadId === right.parentThreadId && left.scheduledCount === right.scheduledCount;
}

export function createThreadRegistry(options: ThreadRegistryOptions = {}): ThreadRegistry {
  const persistence = options.persistence ?? storagePersistence;
  const defaultProvider = options.defaultProvider ?? (() => "openai" as Provider);
  const store = createStore<ThreadRegistryState>()(() => loadInitialState(persistence));
  const get = () => store.getState();

  // Rows, kept by reference so unchanged rows keep their identity.
  const rowCache = new Map<string, EngineThreadRow>();
  const listeners = new Set<(change: RegistryChange) => void>();
  let emitted: Map<string, EngineThreadRow> | null = null;
  let removalHint: RemovalReason = "unavailable";

  const deriveRows = (): EngineThreadRow[] => {
    const state = get();
    const known = state.knownThreads ?? {};
    const archivedIds = new Set((state.archivedThreads ?? []).map((record) => record.id));
    const pinned = new Set(state.pinnedThreads ?? []);
    const bindings = state.threadProjects ?? {};
    const worktrees = state.threadWorktrees ?? {};
    const rows: EngineThreadRow[] = [];
    const seen = new Set<string>();
    // Same order as the sidebar (`reconcileWorkspaceThreads`): newest first, stable.
    const threads = Object.values(known).filter((thread) => !archivedIds.has(thread.id))
      .sort((left, right) => right.updatedAt - left.updatedAt);
    for (const thread of threads) {
      const live = options.liveRowState?.(thread.id, thread);
      const parentThreadId = live?.parentThreadId ?? thread.parentThreadId ?? undefined;
      const worktreePath = worktrees[thread.id]?.path;
      const row: EngineThreadRow = {
        thread,
        // Grouping uses the binding, then the thread's cwd (`threadBelongsToWorkspace`).
        projectPath: bindings[thread.id] || thread.cwd || null,
        ...(worktreePath ? { worktreePath } : {}),
        provider: providerFromThread(thread, defaultProvider()),
        status: live?.status ?? "idle",
        archived: false,
        pinned: pinned.has(thread.id),
        unread: live?.unread ?? false,
        waiting: live?.waiting ?? false,
        ...(parentThreadId ? { parentThreadId } : {}),
        ...(live?.scheduledCount !== undefined ? { scheduledCount: live.scheduledCount } : {}),
      };
      const cached = rowCache.get(thread.id);
      const kept = cached && sameRow(cached, row) ? cached : row;
      rowCache.set(thread.id, kept);
      seen.add(thread.id);
      rows.push(kept);
    }
    for (const id of [...rowCache.keys()]) if (!seen.has(id)) rowCache.delete(id);
    return rows;
  };

  const emitChanges = () => {
    const reason = removalHint;
    removalHint = "unavailable";
    if (!listeners.size || !emitted) return;
    const rows = deriveRows();
    const next = new Map(rows.map((row) => [row.thread.id, row]));
    const archivedIds = new Set((get().archivedThreads ?? []).map((record) => record.id));
    const changes: RegistryChange[] = [];
    for (const id of emitted.keys()) {
      if (!next.has(id)) changes.push({ type: "thread.removed", threadId: id, reason: archivedIds.has(id) ? "archived" : reason });
    }
    for (const row of rows) if (emitted.get(row.thread.id) !== row) changes.push({ type: "thread.upserted", thread: row });
    emitted = next;
    for (const change of changes) for (const listener of [...listeners]) listener(change);
  };

  const commit = <F extends ThreadRegistryField>(field: F, next: ThreadRegistryState[F]) => {
    // Storage first, like App: a store listener that writes the same key must
    // not have its newer value overwritten by this older one.
    persistence.store(THREAD_REGISTRY_KEYS[field], next);
    store.setState({ [field]: next } as unknown as Partial<ThreadRegistryState>);
    emitChanges();
  };

  const update = <F extends ThreadRegistryField>(field: F, change: RegistryUpdate<ThreadRegistryState[F]>): void => {
    const resolve = (current: ThreadRegistryState[F]) => typeof change === "function"
      ? (change as (value: ThreadRegistryState[F]) => ThreadRegistryState[F])(current)
      : change;
    if (DIRECT_FIELDS.has(field)) {
      // Ref assignment plus `storeValue`: no fence check, no identity skip.
      commit(field, resolve(get()[field]));
      return;
    }
    // `usePersistedStateRef`'s setter.
    const key = THREAD_REGISTRY_KEYS[field];
    const base = get()[field];
    if (persistence.deferUntilAdopted(key, () => update(field, typeof change === "function"
      ? change
      : rebasePersistedIntent(base, change, get()[field]) as ThreadRegistryState[F]))) return;
    const next = resolve(get()[field]);
    if (Object.is(next, get()[field])) return;
    commit(field, next);
  };

  const unsubscribeAdoption = FIELDS.map((field) => persistence.subscribeAdoption(THREAD_REGISTRY_KEYS[field], (adopted) => {
    // Adoption already updated storage; only the in-memory copy changes.
    if (DIRECT_FIELDS.has(field) && !(adopted && typeof adopted === "object")) return;
    store.setState({ [field]: adopted } as unknown as Partial<ThreadRegistryState>);
    emitChanges();
  }));

  const registry: ThreadRegistry = {
    store,
    getState: get,
    update,

    rememberThread(thread) {
      update("knownThreads", (current) => rememberSidebarThread(current ?? {}, thread));
    },
    forgetThread(threadId) {
      removalHint = "deleted";
      update("knownThreads", (current) => forgetSidebarThread(current ?? {}, threadId));
    },
    reconcileKnownThreads(runtimeThreads) {
      const remembered = reconcileSidebarIndex(get().knownThreads ?? {}, runtimeThreads);
      update("knownThreads", remembered);
      return remembered;
    },
    repairKnownThreads(childLinks, rootIds) {
      const remembered = get().knownThreads ?? {};
      let changed = false;
      const next: ThreadSidebarIndex = {};
      for (const [threadId, thread] of Object.entries(remembered)) {
        const repaired = repairRootThreadMetadata(thread, childLinks, rootIds);
        next[threadId] = repaired;
        if (repaired !== thread) changed = true;
      }
      if (changed) update("knownThreads", next);
    },

    bindThreadToProject(threadId, projectPath) {
      const current = get().threadProjects ?? {};
      if (current[threadId] && normalizedProjectPath(current[threadId]) === normalizedProjectPath(projectPath)) return;
      update("threadProjects", { ...current, [threadId]: projectPath });
    },
    unbindThreadProject(threadId) {
      const bindings = get().threadProjects ?? {};
      if (!(threadId in bindings)) return;
      const next = { ...bindings };
      delete next[threadId];
      update("threadProjects", next);
    },

    setThreadWorktree(threadId, record) {
      update("threadWorktrees", (current) => ({ ...current, [threadId]: record }));
    },
    removeThreadWorktree(threadId) {
      update("threadWorktrees", (current) => withoutKey(current, threadId));
    },

    togglePinned(threadId) {
      const pinned = get().pinnedThreads;
      update("pinnedThreads", pinned.includes(threadId) ? pinned.filter((id) => id !== threadId) : [...pinned, threadId]);
    },
    setPinned(threadId, pinned) {
      update("pinnedThreads", (current) => pinned
        ? (current.includes(threadId) ? current : [...current, threadId])
        : (current.includes(threadId) ? current.filter((id) => id !== threadId) : current));
    },

    archive(thread, label, archivedAt = Date.now()) {
      const path = normalizedProjectPath(get().threadProjects?.[thread.id] || thread.cwd);
      const provider = providerFromThread(thread, "openai");
      update("archivedThreads", (current) => [{ id: thread.id, label, path, archivedAt, provider }, ...current.filter((entry) => entry.id !== thread.id)]);
    },
    restore(threadId) {
      update("archivedThreads", (current) => current.filter((entry) => entry.id !== threadId));
    },

    setThreadModel(threadId, model) {
      update("threadModels", (current) => (current[threadId] === model ? current : { ...current, [threadId]: model }));
    },
    forgetThreadModel(threadId) {
      update("threadModels", (current) => withoutKey(current, threadId));
    },

    setThreadReasoning(threadId, reasoning) {
      update("threadReasoning", (current) => {
        const existing = current[threadId];
        return existing?.reasoningEffort === reasoning.reasoningEffort && existing.ultra === reasoning.ultra
          ? current
          : { ...current, [threadId]: reasoning };
      });
    },
    forgetThreadReasoning(threadId) {
      update("threadReasoning", (current) => withoutKey(current, threadId));
    },

    clearExecutionPreference(threadId, key) {
      if (get().threadExecutionPreferences[threadId]?.[key] === undefined) return;
      update("threadExecutionPreferences", (current) => withoutHostPreference(current, threadId, key));
    },

    setHandoff(threadId, handoff) {
      update("threadHandoffs", (current) => ({ ...current, [threadId]: handoff }));
    },
    forgetHandoff(threadId) {
      update("threadHandoffs", (current) => withoutKey(current, threadId));
    },

    rows: deriveRows,
    subscribe(listener) {
      // The baseline is the snapshot a caller just read with `rows()`.
      if (!listeners.size) emitted = new Map(deriveRows().map((row) => [row.thread.id, row]));
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) emitted = null;
      };
    },
    refreshRows: emitChanges,
    dispose() {
      for (const unsubscribe of unsubscribeAdoption) unsubscribe();
      listeners.clear();
      emitted = null;
    },
  };
  return registry;
}

// ---------------------------------------------------------------------------
// Shared instance
// ---------------------------------------------------------------------------

let shared: ThreadRegistry | null = null;

/**
 * The renderer's registry, created on first use. Call it only after
 * `hydrateNativeStorage` has run, like App's own initializers.
 */
export function getThreadRegistry(): ThreadRegistry {
  shared ??= createThreadRegistry();
  return shared;
}

export function resetThreadRegistryForTests(): void {
  shared?.dispose();
  shared = null;
}

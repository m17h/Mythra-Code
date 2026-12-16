import { invoke, isTauri } from "@tauri-apps/api/core";
import { boundThreadPreview } from "./threadPreview";
import { STARTUP_DATA_KEYS, validateStartupData } from "./startupData";

export const DURABLE_STORAGE_KEYS = [
  "kiwi.schemaVersion",
  "kiwi.projects",
  "kiwi.projectKnowledge",
  "kiwi.workspaceMode",
  "kiwi.pinnedWorkspacesCollapsed",
  "kiwi.settings",
  "kiwi.runDiscovery",
  "kiwi.headerUsageWindows",
  "kiwi.threadProjects",
  "kiwi.threadWorktrees",
  "kiwi.threadBranches",
  "kiwi.threadPullRequests",
  "kiwi.gitAutoPublish",
  "kiwi.knownThreads",
  "kiwi.threadModels",
  "kiwi.threadReasoning",
  "kiwi.threadExecutionPreferences",
  "kiwi.turnDurations",
  "kiwi.checkpoints",
  "kiwi.checkpointHeads",
  "kiwi.promptProfiles",
  "kiwi.customAgents",
  "kiwi.projectActions",
  "kiwi.scheduledTasks",
  "kiwi.pinnedThreads",
  "kiwi.archivedThreads",
  "kiwi.skillsFolder",
  "kiwi.skillAliases",
  "kiwi.disabledSkills",
  "kiwi.removedSkills",
  "kiwi.drafts",
  "kiwi.workspaceDraftKeys",
  "kiwi.savedWorkspaceDraftKeys",
  "kiwi.reviewFeedback",
  "kiwi.remoteReviewFeedback",
  "kiwi.agentQuestions",
  "kiwi.scheduleRuns",
  "kiwi.workflows",
  "kiwi.workflowRuns",
  "kiwi.costLedger",
  "kiwi.usageLedger",
  "kiwi.spending",
  "kiwi.usageHistory",
  "kiwi.modelPricingCatalog",
  "kiwi.officialModelPricing",
  "kiwi.usagePriceOverrides",
  "kiwi.usageBackground",
  "kiwi.usageReceipts",
  "kiwi.openRouterPricing",
  "kiwi.paneSizes",
  "kiwi.sidebarSplitRatio",
  "kiwi.queuedTurns",
  "kiwi.parentRuns",
  "kiwi.newThreadTimedPrompts",
  "kiwi.threadHandoffs",
  "kiwi.pendingHandoff",
  "kiwi.childAgentPolicies",
  "kiwi.threadSubagentSettings",
  "kiwi.childAgentLinks",
  "kiwi.childAgentMailbox",
  "kiwi.nativeAgentLinks",
  "kiwi.threadSubagentCapabilities",
  "kiwi.onboardingVersion",
  "kiwi.modelFavorites",
  "kiwi.turnContextReceipts",
  "kiwi.turnContextReceiptsEnabled",
  "kiwi.trayStatus",
  "kiwi.keepRunningOnClose",
  "kiwi.performanceOverlay",
  "kiwi.customFonts",
  "kiwi.customThemes",
  "kiwi.customThemeBoot",
] as const;

/**
 * Bump when any kiwi.* value changes shape, and add a corresponding step in
 * migrateStorage. Old installs then upgrade their data instead of loading
 * garbage into the new code.
 */
export const STORAGE_SCHEMA_VERSION = 31;
const nativeWriteQueues = new Map<string, Promise<void>>();
type NativeStateRevision = { operation: () => Promise<unknown>; barrier?: Promise<void> };
const remoteStateFences = new Map<string, Promise<void>>();
const uncertainRemoteStateKeys = new Set<string>();
const fenceReleases = new Map<string, () => void>();
const remoteAdoptionListeners = new Map<string, Set<(value: unknown) => void>>();
const deferredStateMutations = new Map<string, Array<() => void>>();
let remoteStateTail: Promise<unknown> = Promise.resolve();
export const isRemoteStateFenced = (key: string): boolean => remoteStateFences.has(key);
export function deferUntilRemoteStateAdopted(key: string, mutation: () => void): boolean {
  if (!remoteStateFences.has(key)) return false;
  const waiting = deferredStateMutations.get(key) ?? [];
  waiting.push(mutation); deferredStateMutations.set(key, waiting); return true;
}
export function subscribeRemoteStateAdoption(key: string, listener: (value: unknown) => void): () => void {
  const listeners = remoteAdoptionListeners.get(key) ?? new Set();
  listeners.add(listener); remoteAdoptionListeners.set(key, listeners);
  return () => { listeners.delete(listener); if (!listeners.size) remoteAdoptionListeners.delete(key); };
}
/** Remote-only exclusive lane in the SAME queue as ordinary local persistence. */
export function withRemoteStateCommit<T>(keys: readonly string[], work: (adopt: (key: string, value: unknown) => void) => Promise<T>): Promise<T> {
  if (fixtureValues) return Promise.reject(new Error("Remote state is unavailable in the theme preview."));
  const operation = remoteStateTail.catch(() => undefined).then(async () => {
    if (keys.some((key) => uncertainRemoteStateKeys.has(key))) throw new Error("A remote state commit needs recovery before this value can be changed.");
    await flushPendingStateWrites();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    for (const key of keys) { remoteStateFences.set(key, barrier); fenceReleases.set(key, release); }
    const oldWrites = keys.flatMap((key) => nativeWriteQueues.get(key) ? [nativeWriteQueues.get(key)!] : []);
    let uncertain = false;
    try {
      await Promise.all(oldWrites);
      return await work((key, value) => {
        if (remoteStateFences.get(key) !== barrier) throw new Error("Unowned remote state adoption");
        // Blocked blind writes describe pre-commit state. They are superseded,
        // not released later to overwrite the accepted stamped transaction.
        const old = unacknowledgedNativeState.get(key);
        if (old?.barrier === barrier) { old.operation = releasedNativeOperation; unacknowledgedNativeState.delete(key); }
        latestNativeState.set(key, (latestNativeState.get(key) ?? 0) + 1);
        cacheValue(key, JSON.stringify(value));
        invalidatePendingMarker(key);
        for (const listener of remoteAdoptionListeners.get(key) ?? []) listener(value);
      });
    } catch (reason) {
      uncertain = Boolean(reason && typeof reason === "object" && "holdRemoteState" in reason);
      if (uncertain) for (const key of keys) { uncertainRemoteStateKeys.add(key); invalidatePendingMarker(key); }
      throw reason;
    } finally {
      if (!uncertain) {
      for (const key of keys) if (remoteStateFences.get(key) === barrier) remoteStateFences.delete(key);
      for (const key of keys) fenceReleases.delete(key);
      release();
      for (const key of keys) {
        const mutations = deferredStateMutations.get(key); deferredStateMutations.delete(key);
        for (const mutation of mutations ?? []) mutation();
      }
      }
    }
  });
  remoteStateTail = operation;
  return operation;
}
/** Call only after the SAME stamped operation has been reconciled natively. */
export function recoverRemoteStateRows(rows: readonly { key: string; value: unknown }[]): void {
  const keys = new Set(rows.map((row) => row.key));
  for (const { key } of rows) {
    const release = fenceReleases.get(key);
    if (release && [...fenceReleases].some(([other, done]) => done === release && !keys.has(other))) throw new Error("Incomplete remote commit recovery");
  }
  const release = new Set<() => void>();
  for (const { key, value } of rows) {
    if (!uncertainRemoteStateKeys.has(key)) continue;
    unacknowledgedNativeState.delete(key); cacheValue(key, JSON.stringify(value)); invalidatePendingMarker(key);
    latestNativeState.set(key, (latestNativeState.get(key) ?? 0) + 1);
    for (const listener of remoteAdoptionListeners.get(key) ?? []) listener(value);
    uncertainRemoteStateKeys.delete(key); remoteStateFences.delete(key);
    const done = fenceReleases.get(key); if (done) release.add(done); fenceReleases.delete(key);
  }
  for (const done of release) done();
  for (const { key } of rows) { const mutations = deferredStateMutations.get(key); deferredStateMutations.delete(key); for (const mutation of mutations ?? []) mutation(); }
}
const releasedNativeOperation = async () => undefined;
// A settled promise is not a persistence receipt. Keep the latest immutable
// operation until SQLite acknowledges it, even when the cache also failed.
const unacknowledgedNativeState = new Map<string, NativeStateRevision>();
// Hydration reads can finish after a new revision is already acknowledged.
// Keep an identity for the latest operation independently of pending state.
const latestNativeState = new Map<string, number>();
let nativeFlush: Promise<void> | undefined;
const NATIVE_PENDING_PREFIX = "kiwi.nativePending.";
let nativeOperationSequence = 0;
// Keep a readable copy when the webview cache is full or unavailable. The
// observed cache value lets explicit external cache changes supersede it.
const uncachedValues = new Map<string, { cached: string | null; value: string | null }>();
// Native-only fallback must preserve physically unreadable pending records for
// the rest of this document, including migration writes and explicit updates.
const unreadableCacheKeys = new Set<string>();

// Write revisions let parsed-value caches skip re-reading a large stored
// string on every render. Every write through this module bumps its key; any
// change this module cannot attribute to one key (another document's storage
// event, a reset, an unreadable cache) bumps the shared epoch instead.
let revisionSequence = 0;
let revisionEpoch = 0;
const keyRevisions = new Map<string, number>();
function bumpRevision(key: string): void {
  keyRevisions.set(key, ++revisionSequence);
}
function bumpRevisionEpoch(): void {
  revisionEpoch = ++revisionSequence;
}
if (typeof window !== "undefined") window.addEventListener("storage", bumpRevisionEpoch);

/**
 * The hidden theme preview (src/themePreview) draws bundled sample content
 * only. Once it calls `enterFixtureStorage` (before any view module loads),
 * every read here answers from an empty in-memory map and every write stays
 * there: nothing reads the webview cache or the app's saved state, and
 * nothing reaches native storage. There is no way back for that page.
 */
let fixtureValues: Map<string, string> | null = null;

export function enterFixtureStorage(): void {
  fixtureValues ??= new Map();
}

/** Changes whenever `readStoredRaw(key)` may have changed. Equal revisions
 * mean the stored value is unchanged, so callers can reuse what they parsed. */
export function storedRevision(key: string): number {
  return Math.max(keyRevisions.get(key) ?? 0, revisionEpoch);
}

function readCache(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function readCacheChecked(key: string): { ok: true; value: string | null } | { ok: false } {
  try { return { ok: true, value: localStorage.getItem(key) }; } catch { return { ok: false }; }
}

function cacheValue(key: string, value: string | null): boolean {
  bumpRevision(key);
  if (unreadableCacheKeys.has(key)) {
    uncachedValues.set(key, { cached: null, value });
    return false;
  }
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    uncachedValues.delete(key);
    return true;
  } catch {
    uncachedValues.set(key, { cached: readCache(key), value });
    return false;
  }
}

export function resetStorageMemoryForTests(): void {
  uncachedValues.clear(); unreadableCacheKeys.clear(); bumpRevisionEpoch();
  unacknowledgedNativeState.clear(); latestNativeState.clear(); nativeWriteQueues.clear(); nativeFlush = undefined;
}

function invalidatePendingMarker(key: string): void {
  if (unreadableCacheKeys.has(key)) return;
  try { localStorage.removeItem(pendingMarkerKey(key)); } catch { /* Cache unavailable. */ }
}

function pendingMarkerKey(key: string): string {
  return `${NATIVE_PENDING_PREFIX}${key}`;
}

function markNativeOperationPending(key: string): string {
  const token = `${Date.now()}-${nativeOperationSequence += 1}`;
  try {
    localStorage.setItem(pendingMarkerKey(key), token);
  } catch {
    // SQLite can still persist the value when localStorage is unavailable.
  }
  return token;
}

function clearNativeOperationPending(key: string, token: string): void {
  try {
    const marker = pendingMarkerKey(key);
    // A newer queued write owns a different token and must keep its marker.
    if (localStorage.getItem(marker) === token) localStorage.removeItem(marker);
  } catch {
    // The marker is only a recovery aid for the localStorage cache.
  }
}

function runNativeStateRevision(key: string, revision: NativeStateRevision): void {
  const previous = nativeWriteQueues.get(key);
  const write = async () => {
    if (revision.barrier) await revision.barrier;
    // Every operation writes or deletes the key's whole value. If a newer
    // revision was queued while this one waited, it supersedes this write;
    // SQLite only needs the latest value, and the newer revision owns the
    // acknowledgement and the pending marker.
    if (unacknowledgedNativeState.get(key) !== revision) return;
    try { await revision.operation(); }
    catch (error) {
      // Browser-only development has no native store. It must not acquire
      // a permanent unsaved-native state merely because IPC is unavailable.
      let native = false;
      try { native = isTauri(); } catch { /* Test/web adapter has no native identity. */ }
      if (!native && unacknowledgedNativeState.get(key) === revision) unacknowledgedNativeState.delete(key);
      throw error;
    }
    if (unacknowledgedNativeState.get(key) === revision) unacknowledgedNativeState.delete(key);
  };
  const next = previous
    ? previous.catch(() => undefined).then(write)
    : write();
  nativeWriteQueues.set(key, next);
  void next.finally(() => {
    if (nativeWriteQueues.get(key) === next) nativeWriteQueues.delete(key);
  }).catch(() => {
    // Failure remains represented by the unacknowledged revision. A future
    // close can retry it; the cache is not proof that SQLite saved it.
  });
}

function queueNativeStateOperation(key: string, operation: () => Promise<unknown>): void {
  // A superseded revision never runs again, so a backlog behind a slow write
  // need not keep every serialized value alive until its turn to be skipped.
  const superseded = unacknowledgedNativeState.get(key);
  if (superseded) superseded.operation = releasedNativeOperation;
  const revision: NativeStateRevision = { operation, barrier: remoteStateFences.get(key) };
  latestNativeState.set(key, (latestNativeState.get(key) ?? 0) + 1);
  unacknowledgedNativeState.set(key, revision);
  runNativeStateRevision(key, revision);
}

export function hasPendingStateWrites(): boolean {
  return unacknowledgedNativeState.size > 0 || remoteStateFences.size > 0;
}

/** Resolves once native storage holds this key's latest value; rejects if it can't. */
export async function settleStateWrite(key: string): Promise<void> {
  for (let queue = nativeWriteQueues.get(key); queue; queue = nativeWriteQueues.get(key)) await queue.catch(() => undefined);
  if (unacknowledgedNativeState.has(key)) throw new Error("A change could not be saved.");
}

export function flushPendingStateWrites(): Promise<void> {
  if (remoteStateFences.size) return Promise.reject(new Error("Remote state is still being committed or recovered. Try again after it settles."));
  if (nativeFlush) return nativeFlush;
  const flush = async (): Promise<void> => {
    const retried = new Set<NativeStateRevision>();
    try {
      for (;;) {
        await Promise.allSettled([...nativeWriteQueues.values()]);
        // Writes added during a wait belong to this flush too. Serial per-key
        // ordering prevents a retry of an older value overtaking a newer edit.
        if (nativeWriteQueues.size) continue;
        const retries = [...unacknowledgedNativeState].filter(([, revision]) => !retried.has(revision));
        if (!retries.length) break;
        for (const [key, revision] of retries) {
          retried.add(revision);
          runNativeStateRevision(key, revision);
        }
      }
      if (unacknowledgedNativeState.size) {
        // Do not include backend error details or saved values in close UI.
        throw new Error(`Pending changes could not be saved (${[...unacknowledgedNativeState.keys()].join(", ")}).`);
      }
    } finally {
      // A new caller must not join a drain that has already checked its queue.
      if (nativeFlush === current) nativeFlush = undefined;
    }
  };
  const current = flush();
  nativeFlush = current;
  return current;
}

if (typeof window !== "undefined") {
  // Best-effort quit-time flush: without it, native-mirror writes queued just
  // before the window closes can be lost, and the next launch hydrates stale
  // data over the newer localStorage copy.
  window.addEventListener("pagehide", () => {
    void flushPendingStateWrites().catch(() => { /* Native close guard owns failure consent. */ });
  });
}

export function migrateStorage(readRaw: (key: string) => string | null = readStoredRaw): void {
  validateStartupData(readRaw);
  applyStorageMigrations(readRaw);
}

function applyStorageMigrations(readRaw: (key: string) => string | null): void {
  const loadMigrationStored = <T,>(key: string, fallback: T): T => {
    const raw = readRaw(key);
    return raw === null ? fallback : JSON.parse(raw) as T;
  };
  const stored = loadMigrationStored<number>("kiwi.schemaVersion", 0);
  if (stored >= STORAGE_SCHEMA_VERSION) return;
  // Version 2 adds the optional project systemPromptMode field. Version 3 adds
  // provider metadata to newly archived threads. Version 4 adds a separate
  // per-turn duration store. Version 5 adds the current filesystem checkpoint
  // head for each project. Version 6 adds per-thread isolated worktree records.
  // Version 7 adds the persisted Projects/Threads sidebar split ratio.
  // Version 8 adds the durable per-thread and all-time token usage ledger.
  // Version 9 adds cumulative usage baselines, cache-write accounting, and
  // checkpoint metadata that can restore an applied worktree baseline.
  // Version 10 adds durable queued follow-up turns, provider-handoff
  // provenance, and an in-progress handoff draft. These stores are empty by
  // default, so no eager rewrite is required.
  // Version 11 adds frozen cross-provider delegation policies and parent/child
  // ownership records. They are optional and likewise need no eager rewrite.
  // Version 12 records the sub-agent capability config last applied to each
  // runtime thread, and the app-server instance it was applied to, so a
  // renderer reload can still tell a real on/off change from a restarted
  // runtime that is holding nothing at all.
  // Version 13 adds the last validated model-pricing catalog snapshot so the
  // app has current forward-looking estimates even when a later launch is offline.
  // Version 14 adds per-thread reasoning and removes the three legacy bundled
  // prompt profiles. User-created profiles and the currently selected prompt
  // text are preserved.
  if (stored < 14) {
    const legacyProfileIds = new Set(["empty", "concise", "reviewer"]);
    const profiles = loadMigrationStored<Array<{ id?: string; builtIn?: boolean }>>("kiwi.promptProfiles", []);
    const userProfiles = profiles.filter((profile) => !profile.builtIn && !legacyProfileIds.has(profile.id ?? ""));
    if (userProfiles.length !== profiles.length) storeValue("kiwi.promptProfiles", userProfiles);
    const settings = loadMigrationStored<Record<string, unknown>>("kiwi.settings", {});
    if (legacyProfileIds.has(String(settings.promptProfileId ?? ""))) {
      storeValue("kiwi.settings", { ...settings, promptProfileId: "" });
    }
  }
  // Version 15 persists provider-native sub-agent ownership so their durable
  // Codex threads remain browsable and depth-limited after a renderer reload.
  // Version 16 stops treating cumulative provider usage as current context.
  // The old field cannot be distinguished from a real latest-request value,
  // so clear only that derived value and preserve the full token/cost ledger.
  if (stored < 16) {
    const records = loadMigrationStored<Array<Record<string, unknown>>>("kiwi.usageLedger", []);
    if (Array.isArray(records) && records.length) {
      const withoutLegacyContext = (value: unknown): unknown => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return value;
        const next = { ...(value as Record<string, unknown>) };
        delete next.contextTokens;
        return next;
      };
      storeValue("kiwi.usageLedger", records.map((record) => ({
        ...record,
        usage: withoutLegacyContext(record.usage),
        ...(record.cumulativeSnapshot === undefined
          ? {}
          : { cumulativeSnapshot: withoutLegacyContext(record.cumulativeSnapshot) }),
      })));
    }
  }
  // Version 17 adds app-only skill removals. It starts empty and needs no
  // eager migration, but is mirrored natively with the other durable state.
  // Version 18 adds LM Studio as a persisted provider value. Existing
  // settings already merge with the current defaults, so no eager rewrite is
  // required.
  // Version 19 adds per-provider starred models. The store starts empty and
  // is sanitized on read, so no eager migration is required.
  // Version 21 adds optional provider usage subtotals and cost-only OpenRouter
  // receipts. Legacy usage remains authoritative and is interpreted on read;
  // no eager rewrite or guessed attribution is needed.
  // Version 22 sorts pinned projects ahead of unpinned ones in the stored
  // project order and adds the collapsed state of that pinned group. The order
  // is normalized on read and the new flag defaults to expanded, so no eager
  // rewrite is required.
  // Version 20 removes accidentally retained turns from sidebar metadata and
  // bounds legacy previews. Canonical transcript messages live in provider
  // history and are not changed.
  if (stored < 20) {
    const index = loadMigrationStored<Record<string, unknown>>("kiwi.knownThreads", {});
    let changed = false;
    const compacted = Object.fromEntries(Object.entries(index).map(([threadId, value]) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [threadId, value];
      const next = { ...(value as Record<string, unknown>) };
      if ("turns" in next) {
        delete next.turns;
        changed = true;
      }
      if (typeof next.preview === "string") {
        const preview = boundThreadPreview(next.preview);
        if (preview !== next.preview) {
          next.preview = preview;
          changed = true;
        }
      }
      return [threadId, next];
    }));
    if (changed) storeValue("kiwi.knownThreads", compacted);
  }
  // All other additions are optional and require no eager rewrite of existing records.
  // Version 23 adds optional per-thread GitHub PR links, independent of provider transcripts.
  // Version 25 adds an optional queued-turn editing hold. Missing means false;
  // sanitizeStoredQueuedTurns preserves true so reopening cannot send an unfinished edit.
  // Version 26 adds optional project setup/check commands and scoped feedback
  // drafts. Existing projects keep their single launch command unchanged.
  // kiwi.usageHistory (dated per-model usage detail) starts empty and is never
  // backfilled: earlier usage stays in the ledger as unallocated all-time usage.
  // kiwi.officialModelPricing (rates read from the providers' pricing pages)
  // likewise starts empty; the catalog and bundled rates apply until a check.
  // Version 27 adds the optional last successful model count to each official
  // pricing source. Older snapshots infer it until their next successful read.
  // Version 28 adds optional thread-local spawning switches. Missing entries
  // retain existing threads' legacy opt-ins; fresh threads explicitly store off.
  // Version 29 adds optional user-created prompt profiles to project overrides.
  // Existing active prompts remain authoritative and need no eager rewrite.
  // Learned preferences live in their separately versioned native registry.
  // Version 30 adds optional daily wall-clock times to scheduled tasks. Missing
  // scheduleMode retains the original interval behavior without rewriting tasks.
  // Version 31 makes Studio the default effort slider. Installs still on the
  // previous default (Aurora) move to Studio once; any other chosen style, and
  // per-project slider overrides, are left alone. Aurora stays selectable.
  if (stored < 31) {
    const settings = loadMigrationStored<Record<string, unknown>>("kiwi.settings", {});
    if (settings.effortSlider === "aurora") storeValue("kiwi.settings", { ...settings, effortSlider: "studio" });
  }
  storeValue("kiwi.schemaVersion", STORAGE_SCHEMA_VERSION);
}

/** The current serialized value, including a write that could not fit in the
 * webview cache. Callers that cache parsed values must key on this value too. */
export function readStoredRaw(key: string): string | null {
  if (fixtureValues) return fixtureValues.get(key) ?? null;
  if (unreadableCacheKeys.has(key)) return uncachedValues.get(key)?.value ?? null;
  const cached = readCache(key);
  const uncached = uncachedValues.get(key);
  if (uncached && uncached.cached !== cached) { uncachedValues.delete(key); bumpRevision(key); }
  return uncached && uncached.cached === cached ? uncached.value : cached;
}

export function loadStored<T>(key: string, fallback: T): T {
  try {
    const value = readStoredRaw(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Returns the stored JSON text, so callers that cache it need not
 * serialize the same value a second time. */
export function storeValue<T>(key: string, value: T, options?: { requireCache?: boolean }): string {
  // Capture the exact revision now: callers such as drafts mutate their maps
  // while earlier writes are still queued.
  const serialized = JSON.stringify(value);
  if (fixtureValues) {
    fixtureValues.set(key, serialized);
    bumpRevision(key);
    return serialized;
  }
  const cached = cacheValue(key, serialized);
  const token = cached ? markNativeOperationPending(key) : null;
  if (!cached) invalidatePendingMarker(key);
  queueNativeStateOperation(key, async () => {
    await invoke("state_write", { key, value: JSON.parse(serialized) });
    if (token) clearNativeOperationPending(key, token);
  });
  // Ordinary saves can rely on SQLite when the browser cache is unavailable.
  // Privacy-sensitive clearing must not report success while its browser copy
  // survives. Still queue the empty native value before surfacing that failure.
  if (options?.requireCache && !cached) throw new Error("The local browser copy could not be replaced.");
  return serialized;
}

export function removeStoredValue(key: string): void {
  if (fixtureValues) {
    fixtureValues.delete(key);
    bumpRevision(key);
    return;
  }
  const cached = cacheValue(key, null);
  const token = cached ? markNativeOperationPending(key) : null;
  if (!cached) invalidatePendingMarker(key);
  queueNativeStateOperation(key, async () => {
    await invoke("state_delete", { key });
    if (token) clearNativeOperationPending(key, token);
  });
}

type NativeStateRecord = { status: "absent" } | { status: "saved"; raw: string } | { status: "failed" };

/** Hydration's per-key native reads, served by one `state_read_snapshot` call.
 * Each read answers exactly as its single-key command would: a value, null, or
 * a rejection. If the batch itself is unavailable (browser development, the
 * release QA profile, a failed transaction) each key reads individually. */
function createNativeStateReader(native: boolean) {
  const requests = new Map<string, boolean>();
  let snapshot: Promise<Map<string, NativeStateRecord> | null> | undefined;
  const readSnapshot = async () => {
    const batch = [...requests].map(([key, parse]) => ({ key, parse }));
    try {
      const records = await invoke<NativeStateRecord[]>("state_read_snapshot", { requests: batch });
      if (!Array.isArray(records) || records.length !== batch.length) return null;
      return new Map(batch.map(({ key }, index) => [key, records[index]]));
    } catch {
      return null;
    }
  };
  const read = async (
    key: string,
    parse: boolean,
    readSingle: () => Promise<string | null>,
  ): Promise<string | null> => {
    if (!native) return readSingle();
    requests.set(key, parse);
    // Hydration requests every key in one synchronous pass, so the batch is
    // complete by the time this microtask sends it.
    snapshot ??= Promise.resolve().then(readSnapshot);
    const record = (await snapshot)?.get(key);
    if (record?.status === "saved") return record.raw;
    if (record?.status === "absent") return null;
    if (record?.status === "failed") throw new Error("Saved state could not be read.");
    return readSingle();
  };
  return {
    /** The stored text, for records that must be validated without being lost. */
    readRaw: (key: string) => read(key, false, () => invoke<string | null>("state_read_raw", { key })),
    /** Serialized JSON, or null for a missing record or a saved JSON null. */
    readValue: (key: string) => read(key, true, async () => {
      const value = await invoke<unknown | null>("state_read", { key });
      return value === null ? null : JSON.stringify(value);
    }),
  };
}

export async function hydrateNativeStorage(
  keys: readonly string[] = DURABLE_STORAGE_KEYS,
): Promise<void> {
  if (fixtureValues) return;
  const hydrationWrites: Array<{ key: string; write: () => Promise<unknown> }> = [];
  const initialRevisions = new Map([...new Set([...keys, ...STARTUP_DATA_KEYS])].map((key) => [key, latestNativeState.get(key)]));
  const startupSnapshot = new Map<string, string | null>();
  const nativeStartup = isTauri();
  const nativeState = createNativeStateReader(nativeStartup);
  let startupReadFailure: string | null = null;
  const preserveNewerStartupValues = (): boolean => {
    let changed = false;
    for (const key of STARTUP_DATA_KEYS) {
      if (latestNativeState.get(key) === initialRevisions.get(key)) continue;
      const raw = readStoredRaw(key);
      if (startupSnapshot.get(key) === raw) continue;
      startupSnapshot.set(key, raw);
      changed = true;
    }
    return changed;
  };
  await Promise.all(
    keys.map(async (key) => {
      try {
        // Rehydration in the same document must not replace a failed cache-
        // and-native write with older persisted data.
        if (unacknowledgedNativeState.has(key)) {
          if (STARTUP_DATA_KEYS.has(key)) startupSnapshot.set(key, readStoredRaw(key));
          return;
        }
        const marker = pendingMarkerKey(key);
        const markerRead = readCacheChecked(marker);
        const cachedRead = readCacheChecked(key);
        // Unknown pending ownership must not replace a readable cache record.
        // When the entire cache is inaccessible, native data can still be
        // used in memory without touching those unreadable recovery records.
        if (!markerRead.ok && (cachedRead.ok || !nativeStartup)) {
          startupReadFailure ??= key;
          return;
        }
        const cacheUnavailable = !markerRead.ok && !cachedRead.ok;
        if (cacheUnavailable) { unreadableCacheKeys.add(key); bumpRevisionEpoch(); }
        const pendingToken = markerRead.ok ? markerRead.value : null;
        if (STARTUP_DATA_KEYS.has(key) && cachedRead.ok) startupSnapshot.set(key, cachedRead.value);
        const acceptNative = (raw: string) => {
          if (latestNativeState.get(key) !== initialRevisions.get(key)) return;
          if (STARTUP_DATA_KEYS.has(key)) startupSnapshot.set(key, raw);
          if (cacheUnavailable) { uncachedValues.set(key, { cached: null, value: raw }); bumpRevision(key); }
          else {
            // Another document can change the cache while the native read is
            // pending. Only elide a write when its current physical copy still
            // matches the value being accepted and no fallback needs updating.
            const currentCache = readCacheChecked(key);
            if (!currentCache.ok || currentCache.value !== raw || uncachedValues.has(key) || unreadableCacheKeys.has(key)) cacheValue(key, raw);
          }
        };
        if (pendingToken !== null) {
          // A pending deletion requires proven absence, not a read failure.
          if (!cachedRead.ok) {
            startupReadFailure ??= key;
            return;
          }
          const cached = cachedRead.value;
          if (cached === null) {
            hydrationWrites.push({ key, write: async () => {
              await invoke("state_delete", { key });
              clearNativeOperationPending(key, pendingToken);
            } });
            return;
          }
          try {
            const value: unknown = JSON.parse(cached);
            hydrationWrites.push({ key, write: async () => {
              await invoke("state_write", { key, value });
              clearNativeOperationPending(key, pendingToken);
            } });
            return;
          } catch {
            // Preserve invalid startup input for diagnosis; validation below
            // stops mounting without replaying or replacing the pending value.
            if (STARTUP_DATA_KEYS.has(key)) return;
            // Other stores retain their existing durable fallback behavior.
            localStorage.removeItem(marker);
          }
        }
        if (nativeStartup && STARTUP_DATA_KEYS.has(key)) {
          try {
            // Raw reads distinguish a saved JSON null from a missing row and
            // let validation reject malformed JSON without losing its bytes.
            const raw = await nativeState.readRaw(key);
            if (raw !== null) {
              acceptNative(raw);
              return;
            }
          } catch {
            startupReadFailure ??= key;
            return;
          }
        } else {
          const raw = await nativeState.readValue(key);
          if (raw !== null) {
            acceptNative(raw);
            return;
          }
        }
        if (!cachedRead.ok && !cacheUnavailable && STARTUP_DATA_KEYS.has(key)) {
          startupReadFailure ??= key;
          return;
        }
        const legacy = cachedRead.ok ? cachedRead.value : null;
        if (STARTUP_DATA_KEYS.has(key)) startupSnapshot.set(key, legacy);
        if (legacy !== null) {
          const value: unknown = JSON.parse(legacy);
          hydrationWrites.push({ key, write: () => invoke("state_write", { key, value }) });
        }
      } catch {
        // Web-only development keeps using localStorage.
      }
    }),
  );
  // A write during an awaited read supersedes both native results and the
  // recovery operations collected before other keys finished reading.
  preserveNewerStartupValues();
  // Custom key lists still validate all startup records. Production's durable
  // list already captured them above, including raw native values and pending
  // replay inputs; never reread those values during validation or migration.
  for (const key of STARTUP_DATA_KEYS) {
    if (startupSnapshot.has(key)) continue;
    const cached = readCacheChecked(key);
    if (!cached.ok) startupReadFailure ??= key;
    else startupSnapshot.set(key, cached.value);
  }
  if (startupReadFailure !== null) throw new Error(`Saved startup data could not be read (${startupReadFailure}).`);
  // Never replay, mirror, migrate, or mount malformed startup data. In
  // particular, defaults must not overwrite the original saved records.
  const readStartupSnapshot = (key: string): string | null => startupSnapshot.get(key) ?? null;
  validateStartupData(readStartupSnapshot);
  for (const { key, write } of hydrationWrites) {
    if (latestNativeState.get(key) === initialRevisions.get(key)) queueNativeStateOperation(key, write);
  }
  // Startup can continue from a valid recovery cache, but failed replay must
  // remain visible to the normal retry/close path rather than disappearing.
  await Promise.allSettled([...nativeWriteQueues.values()]);
  // A new startup edit can also arrive while recovery itself is persisting.
  // Migrations must use that edit, not the older pre-replay snapshot. Text
  // that already passed validation above does not need parsing a second time.
  if (preserveNewerStartupValues()) validateStartupData(readStartupSnapshot);
  applyStorageMigrations(readStartupSnapshot);
}

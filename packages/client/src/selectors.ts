// Selectors over ClientState. Each returns the same array or object until the tables it reads
// change, so `useSyncExternalStore(client.store.subscribe, () => selectX(client.store.getSnapshot()))`
// doesn't re-render on unrelated updates. Order is the engine's where it has one (Desk: bucket, then
// `since`); everything else is sorted here for display only, never to infer state.
import type { ClientState, EntityOf, ItemPaging, OutputBuffer, TopicStatus } from "./store.ts";
import { itemById, SINGLETON_ID } from "./store.ts";

type Thread = EntityOf<"thread">;
type Item = EntityOf<"item">;

/** Caches one result per argument key, recomputed when any dependency changes identity. */
function memo<A extends string, R>(
  deps: (s: ClientState, arg: A) => readonly unknown[],
  compute: (s: ClientState, arg: A) => R,
): (s: ClientState, arg: A) => R {
  const cache = new Map<A, { deps: readonly unknown[]; value: R }>();
  return (s, arg) => {
    const d = deps(s, arg);
    const hit = cache.get(arg);
    if (hit && hit.deps.length === d.length && hit.deps.every((x, i) => x === d[i])) {
      return hit.value;
    }
    const value = compute(s, arg);
    cache.set(arg, { deps: d, value });
    return value;
  };
}

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const selectConnection = (s: ClientState) => s.connection;

export const selectTopic = (s: ClientState, key: string): TopicStatus | undefined =>
  s.topics.get(key);

export const selectThread = (s: ClientState, threadId: string): Thread | undefined =>
  s.entities.thread.get(threadId);

export interface ThreadFilter {
  projectId?: string;
  taskId?: string;
  includeArchived?: boolean;
}

const threadsMemo = memo(
  (s) => [s.entities.thread],
  (s, key: string) => {
    const f = JSON.parse(key) as ThreadFilter;
    return [...s.entities.thread.values()]
      .filter(
        (t) =>
          (f.projectId === undefined || t.projectId === f.projectId) &&
          (f.taskId === undefined || t.taskId === f.taskId) &&
          (f.includeArchived === true || t.state !== "archived"),
      )
      .sort((a, b) => byString(b.updatedAt, a.updatedAt));
  },
);

/** Threads in the store, most recently updated first. Archived ones only when asked. */
export function selectThreads(s: ClientState, filter: ThreadFilter = {}): readonly Thread[] {
  return threadsMemo(s, JSON.stringify(filter));
}

const BUCKET_UNKNOWN = 99;

const deskMemo = memo(
  (s) => [s.entities.deskEntry],
  (s) =>
    [...s.entities.deskEntry.values()].sort((a, b) => {
      const ba = typeof a.bucket === "number" ? a.bucket : BUCKET_UNKNOWN;
      const bb = typeof b.bucket === "number" ? b.bucket : BUCKET_UNKNOWN;
      return ba - bb || byString(a.since, b.since) || byString(a.id, b.id);
    }),
);

/** The Desk: bucket 1 (needs you) to 4 (running), each oldest first. Unknown buckets go last. */
export const selectDesk = (s: ClientState) => deskMemo(s, "");

export interface ThreadItems {
  items: readonly Item[];
  /** Older items exist; `client.loadOlderItems(threadId)` fetches the next page. */
  hasMore: boolean;
  loadingOlder: boolean;
}

const NO_PAGING: ItemPaging = { hasMore: false, loadingOlder: false };
const NO_ITEMS: readonly Item[] = [];

/** Kept only as long as the items themselves, so a long thread is freed once nobody shows it. */
const transcripts = new WeakMap<readonly Item[] | ItemPaging, ThreadItems>();

/** A thread's transcript, oldest first, with its paging state. */
export function selectThreadItems(s: ClientState, threadId: string): ThreadItems {
  const items = s.threadItems.get(threadId);
  const paging = s.itemPaging.get(threadId) ?? NO_PAGING;
  const { hasMore, loadingOlder } = paging;
  const hit = transcripts.get(items ?? paging);
  if (hit && hit.hasMore === hasMore && hit.loadingOlder === loadingOlder) return hit;
  const value = { items: items ?? NO_ITEMS, hasMore, loadingOlder };
  transcripts.set(items ?? paging, value);
  return value;
}

/** One of a thread's items, by id. Cheap in a long thread, also while text streams into it. */
export const selectItem = (s: ClientState, threadId: string, id: string): Item | undefined =>
  itemById(s.threadItems.get(threadId) ?? NO_ITEMS, id);

const OPEN_REQUEST_STATES: ReadonlySet<string> = new Set(["open", "claimed"]);

const requestsMemo = memo(
  (s) => [s.entities.request],
  (s, threadId: string) =>
    [...s.entities.request.values()]
      .filter(
        (r) =>
          (threadId === "" || r.threadId === threadId) &&
          // A sub-agent's request goes to its parent agent, never to Morgan (decisions/0006).
          !r.routedTo &&
          (OPEN_REQUEST_STATES.has(r.state) || r.state === "unknown"),
      )
      .sort((a, b) => byString(a.createdAt, b.createdAt)),
);

/**
 * Open and claimed requests Morgan answers (approvals, questions…), oldest first; all threads when
 * omitted. Requests routed to a parent agent are left out.
 */
export const selectRequests = (s: ClientState, threadId?: string) =>
  requestsMemo(s, threadId ?? "");

const childrenMemo = memo(
  (s) => [s.entities.childTask],
  (s, parentThreadId: string) =>
    [...s.entities.childTask.values()]
      .filter((c) => c.parentThreadId === parentThreadId)
      .sort((a, b) => byString(a.createdAt, b.createdAt) || byString(a.id, b.id)),
);

/** Direct children launched from a thread, in launch order. */
export const selectChildren = (s: ClientState, parentThreadId: string) =>
  childrenMemo(s, parentThreadId);

const runSessionsMemo = memo(
  (s) => [s.entities.runSession],
  (s, threadId: string) =>
    [...s.entities.runSession.values()]
      .filter((r) => r.threadId === threadId)
      .sort((a, b) => byString(b.startedAt ?? "", a.startedAt ?? "") || byString(a.id, b.id)),
);

/** A thread's run sessions, newest first. */
export const selectRunSessions = (s: ClientState, threadId: string) => runSessionsMemo(s, threadId);

export interface UsageView {
  summary: EntityOf<"usageSummary"> | null;
  budgets: readonly EntityOf<"budget">[];
  limits: readonly EntityOf<"providerLimit">[];
  /** The credits left on a provider's key, by provider (M3.34). */
  credits: readonly EntityOf<"providerCredits">[];
  /** The usage-history scan, from engines with `usageHistory` (M3.35). */
  history: EntityOf<"usageHistoryStatus"> | null;
}

const usageMemo = memo(
  (s) => [
    s.entities.usageSummary,
    s.entities.budget,
    s.entities.providerLimit,
    s.entities.providerCredits,
    s.entities.usageHistoryStatus,
  ],
  (s): UsageView => ({
    summary: s.entities.usageSummary.get(SINGLETON_ID) ?? null,
    budgets: [...s.entities.budget.values()].sort((a, b) => byString(a.id, b.id)),
    limits: [...s.entities.providerLimit.values()].sort(
      (a, b) => byString(a.provider, b.provider) || byString(a.window, b.window),
    ),
    credits: [...s.entities.providerCredits.values()].sort((a, b) =>
      byString(a.provider, b.provider),
    ),
    history: s.entities.usageHistoryStatus.get(SINGLETON_ID) ?? null,
  }),
);

/** Usage summary, budgets, provider limits, credits and the history scan (the `usage` topic). */
export const selectUsage = (s: ClientState) => usageMemo(s, "");

export const selectRelayStatus = (s: ClientState): EntityOf<"relayStatus"> | null =>
  s.entities.relayStatus.get(SINGLETON_ID) ?? null;

/** What Mythra's folders take (the `disk` topic, M4.6). */
export const selectDiskUsage = (s: ClientState): EntityOf<"diskUsage"> | null =>
  s.entities.diskUsage.get(SINGLETON_ID) ?? null;

/** Mythra's sign-in to GitHub (the `github` topic). */
export const selectGitHubStatus = (s: ClientState): EntityOf<"githubStatus"> | null =>
  s.entities.githubStatus.get(SINGLETON_ID) ?? null;

/** The providers' programs and their updates (the `updates` topic). */
export const selectProgramUpdates = (s: ClientState): EntityOf<"programUpdates"> | null =>
  s.entities.programUpdates.get(SINGLETON_ID) ?? null;

export const selectEngineStatus = (s: ClientState): EntityOf<"engine"> | null =>
  s.entities.engine.get(SINGLETON_ID) ?? null;

export const selectSettings = (s: ClientState): EntityOf<"settings"> | null =>
  s.entities.settings.get(SINGLETON_ID) ?? null;

export const selectOutput = (s: ClientState, outputId: string): OutputBuffer | undefined =>
  s.outputs.get(outputId);

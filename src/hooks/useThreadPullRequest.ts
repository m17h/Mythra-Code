import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatGitError } from "../lib/errors";
import { normalizedProjectPath } from "../lib/paths";
import { acquirePullRequestMutation, releasePullRequestMutation } from "../lib/pullRequestOperations";
import {
  createPullRequest,
  createPullRequestBranch,
  findPullRequest,
  getPullRequest,
  getPullRequestContext,
  mergePullRequest,
  markPullRequestReady,
  parsePullRequestReference,
  type CreatePullRequestInput,
  type CreatePullRequestResult,
  type PullRequest,
  type PullRequestContext,
  type PullRequestMergeMethod,
  type PullRequestTarget,
  type ThreadPullRequestLink,
} from "../lib/pullRequests";
import {
  MAX_THREAD_PULL_REQUESTS,
  THREAD_PULL_REQUESTS_KEY,
  linkForPullRequest,
  migrateThreadPullRequestRecord,
  normalizeThreadPullRequestRecord,
  primaryThreadPullRequest,
  samePullRequestTarget,
  threadArchiveBlockedReason,
  threadPullRequestLinks,
  threadPullRequestSnapshots,
  withThreadPullRequestLinks,
  type ThreadPullRequestAccess,
  type ThreadPullRequestScope,
} from "../lib/threadPullRequests";
import { usePersistedStateRef } from "./usePersistedState";
import { createPullRequestCreationDraftStore } from "../lib/pullRequestCreationDrafts";

/** Where pull request work happens. Another machine supplies its own, and its
 * `cwd` values are only labels: that machine resolves the checkout itself. */
export interface PullRequestBackend {
  context: (cwd: string) => Promise<PullRequestContext>;
  find: (cwd: string, repository: string, branch: string) => Promise<PullRequest | null>;
  view: (cwd: string, repository: string, number: number) => Promise<PullRequest>;
  create: (cwd: string, repository: string, input: CreatePullRequestInput) => Promise<CreatePullRequestResult>;
  merge: (cwd: string, repository: string, number: number, method: PullRequestMergeMethod, expectedHeadOid: string, auto: boolean) => Promise<PullRequest>;
  ready: (cwd: string, repository: string, number: number, expectedHeadOid: string) => Promise<PullRequest>;
  createBranch: (cwd: string, name: string, expectedHeadOid: string) => Promise<void>;
}
const LOCAL_BACKEND: PullRequestBackend = {
  context: getPullRequestContext, find: findPullRequest, view: getPullRequest, create: createPullRequest,
  merge: mergePullRequest, ready: markPullRequestReady, createBranch: createPullRequestBranch,
};

const REFRESH_MS = 60_000;
const CACHE_LIMIT = 64;
const viewCache = new Map<string, { value: PullRequest; at: number }>();
const viewRequests = new Map<string, Promise<PullRequest>>();
const viewGenerations = new Map<string, { generation: number; active: number }>();
function samePullRequest(left: PullRequest, right: PullRequest): boolean {
  return left.repository === right.repository
    && left.number === right.number
    && left.url === right.url
    && left.title === right.title
    && left.body === right.body
    && left.state === right.state
    && left.isDraft === right.isDraft
    && left.headRefName === right.headRefName
    && left.baseRefName === right.baseRefName
    && left.headOid === right.headOid
    && left.mergeable === right.mergeable
    && left.mergeStateStatus === right.mergeStateStatus
    && left.reviewDecision === right.reviewDecision
    && left.updatedAt === right.updatedAt
    && left.canMerge === right.canMerge
    && left.viewerCanMerge === right.viewerCanMerge
    && left.autoMergeAllowed === right.autoMergeAllowed
    && left.mergeMethods.length === right.mergeMethods.length
    && left.mergeMethods.every((method, index) => method === right.mergeMethods[index])
    && left.checks.length === right.checks.length
    && left.checks.every((check, index) => {
      const other = right.checks[index];
      return check.name === other.name && check.state === other.state && check.url === other.url;
    });
}
function cacheKey(cwd: string, repository: string, number: number) {
  return `${normalizedProjectPath(cwd)}\0${repository.toLowerCase()}#${number}`;
}

async function cachedPullRequest(cwd: string, repository: string, number: number, force = false, backend = LOCAL_BACKEND) {
  const key = cacheKey(cwd, repository, number);
  const cached = viewCache.get(key);
  if (!force && cached && Date.now() - cached.at < REFRESH_MS) return cached.value;
  const pending = viewRequests.get(key);
  if (pending) return pending;
  if (viewRequests.size >= CACHE_LIMIT) throw new Error("Too many pull request status reads are already running.");
  const generationState = viewGenerations.get(key) ?? { generation: 0, active: 0 };
  viewGenerations.set(key, generationState);
  const generation = generationState.generation;
  generationState.active += 1;
  const request = backend.view(cwd, repository, number).then((value) => {
    if (generationState.generation !== generation) throw new Error("Pull request status changed while this read was running.");
    viewCache.delete(key);
    viewCache.set(key, { value, at: Date.now() });
    while (viewCache.size > CACHE_LIMIT) viewCache.delete(viewCache.keys().next().value!);
    return value;
  }).finally(() => {
    if (viewRequests.get(key) === request) viewRequests.delete(key);
    generationState.active -= 1;
    if (generationState.active === 0 && viewGenerations.get(key) === generationState) viewGenerations.delete(key);
  });
  viewRequests.set(key, request);
  return request;
}

function invalidatePullRequest(cwd: string, repository: string, number: number) {
  const key = cacheKey(cwd, repository, number);
  const generationState = viewGenerations.get(key);
  if (generationState) generationState.generation += 1;
  viewCache.delete(key);
  viewRequests.delete(key);
}

export interface UseThreadPullRequestOptions {
  threadId: string | null;
  cwd: string | null;
  projectPath: string | null;
  isolated: boolean;
  enabled: boolean;
  visible: boolean;
  mutationBlockedReason: string | null;
  checkMutationAllowed: (cwd: string) => string | null;
  checkArchiveAllowed?: (threadId: string) => string | null;
  archiveThread?: (threadId: string) => Promise<void>;
  onChanged?: () => void;
  /** A user's attach or create just linked this pull request. */
  onLinked?: (threadId: string, pullRequest: PullRequest) => void;
  backend?: PullRequestBackend;
}

interface Scoped<T> { scope: string; value: T }
const stateScope = (threadId: string, cwd: string | null) => `${threadId}\0${cwd ?? ""}`;
interface RefreshSnapshot {
  threadId: string;
  cwd: string | null;
  projectPath: string | null;
  enabled: boolean;
  visible: boolean;
}

/** Stored per thread as `lib/threadPullRequests` describes; always read through it. */
type StoredLinks = Record<string, unknown>;
type PullRequestLinks = ReturnType<typeof usePersistedStateRef<StoredLinks>>;
const NO_LINKS: ThreadPullRequestLink[] = [];

export function useThreadPullRequest(options: UseThreadPullRequestOptions) {
  return usePullRequestWorkflow(options, usePersistedStateRef<StoredLinks>(THREAD_PULL_REQUESTS_KEY, {}, {
    // Single-link records from earlier builds become one-entry lists here.
    init: (load) => migrateThreadPullRequestRecord(load()),
  }));
}

/** For a conversation on another machine: links last for this session and never reach storage. */
export function useSessionThreadPullRequest(options: UseThreadPullRequestOptions, saved?: readonly PullRequestTarget[] | null) {
  const [links, setValue] = useState<StoredLinks>({});
  const linksRef = useRef(links);
  const setLinks = useCallback<PullRequestLinks[1]>((update) => {
    const next = typeof update === "function" ? (update as (current: StoredLinks) => StoredLinks)(linksRef.current) : update;
    linksRef.current = next;
    setValue(next);
  }, []);
  // The other machine owns the list. Each answer it gives reconciles this
  // session against the one before: links it dropped go, links it gained are
  // read in. A link removed here stays out while the host still lists it (the
  // removal is on its way), and one added here stays until the host has it.
  const hostLists = useRef(new Map<string, Set<string>>());
  const { threadId, cwd, backend } = options;
  // Runs on every host answer (`saved` is a new list each time), not only when
  // its contents change, so a link whose read failed is tried again on the
  // next answer even when the host's list is the same.
  useEffect(() => {
    const targets = saved?.slice(0, MAX_THREAD_PULL_REQUESTS);
    if (!threadId || !targets || !cwd || !backend) return;
    const next = new Set(targets.map(targetKey));
    const previous = hostLists.current.get(threadId) ?? new Set<string>();
    hostLists.current.set(threadId, next);
    const dropped = new Set([...previous].filter((key) => !next.has(key)));
    if (dropped.size) {
      setLinks((current) => {
        const list = threadPullRequestLinks(current[threadId]);
        const kept = list.filter((link) => !dropped.has(targetKey(link)));
        return kept.length === list.length ? current : withThreadLinks(current, threadId, kept);
      });
    }
    const local = new Set(threadPullRequestLinks(linksRef.current[threadId]).map(targetKey));
    const gained = targets.filter((target) => !previous.has(targetKey(target)) && !local.has(targetKey(target)));
    if (!gained.length) return;
    void Promise.allSettled(gained.map((target) => backend.view(cwd, target.repository, target.number))).then((results) => {
      const latest = hostLists.current.get(threadId);
      const attachedAt = Date.now();
      const read: ThreadPullRequestLink[] = [];
      results.forEach((result, index) => {
        const key = targetKey(gained[index]);
        // A failed read is tried again on the host's next answer.
        if (result.status !== "fulfilled") latest?.delete(key);
        // Only while the host still lists it.
        else if (latest?.has(key)) read.push(linkForPullRequest(result.value, attachedAt));
      });
      if (!read.length) return;
      setLinks((current) => {
        const list = threadPullRequestLinks(current[threadId]);
        const missing = read.filter((link) => !list.some((entry) => samePullRequestTarget(entry, link)));
        return missing.length ? withThreadLinks(current, threadId, [...list, ...missing]) : current;
      });
    });
  }, [backend, cwd, saved, setLinks, threadId]);
  return usePullRequestWorkflow(options, [links, setLinks, linksRef] as PullRequestLinks);
}

function withThreadLinks(current: StoredLinks, threadId: string, links: readonly ThreadPullRequestLink[]): StoredLinks {
  return withThreadPullRequestLinks(current, threadId, links.slice(0, MAX_THREAD_PULL_REQUESTS));
}
const describeTarget = (target: PullRequestTarget) => `#${target.number}`;
const targetKey = (target: PullRequestTarget) => `${target.repository.toLowerCase()}#${target.number}`;

function usePullRequestWorkflow(options: UseThreadPullRequestOptions, [storedLinks, setLinks, linksRef]: PullRequestLinks) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const backend = () => optionsRef.current.backend ?? LOCAL_BACKEND;
  const [contextState, setContextState] = useState<Scoped<PullRequestContext | null> | null>(null);
  const [candidateState, setCandidateState] = useState<Scoped<PullRequest | null> | null>(null);
  const [loadingState, setLoadingState] = useState<Scoped<boolean> | null>(null);
  const [busyState, setBusyState] = useState<Scoped<boolean> | null>(null);
  const [errorState, setErrorState] = useState<Scoped<string | null> | null>(null);
  const [noticeState, setNoticeState] = useState<Scoped<string | null> | null>(null);
  const [creationDraftStore] = useState(createPullRequestCreationDraftStore);
  const readRevisionsRef = useRef(new Map<string, number>());
  const mutationRevisionsRef = useRef(new Map<string, number>());
  const readSequenceRef = useRef(0);
  const mutationSequenceRef = useRef(0);
  const operationCountsRef = useRef(new Map<string, number>());
  const attachLocksRef = useRef(new Set<string>());
  const refreshRequestsRef = useRef(new Map<string, Promise<string | null>>());
  const forcedRefreshesRef = useRef(new Map<string, RefreshSnapshot>());
  const lastRefreshesRef = useRef(new Map<string, number>());
  const requestRefreshRef = useRef<(snapshot: RefreshSnapshot, force?: boolean) => void>(() => undefined);
  const contextCacheRef = useRef(new Map<string, PullRequestContext | null>());
  const candidateCacheRef = useRef(new Map<string, PullRequest | null>());

  const threadId = options.threadId;
  const currentScope = threadId ? stateScope(threadId, options.cwd) : "";
  const links = useMemo(() => normalizeThreadPullRequestRecord(storedLinks), [storedLinks]);
  const threadLinks = threadId ? links[threadId] ?? NO_LINKS : NO_LINKS;
  const linkedPullRequests = threadPullRequestSnapshots(threadLinks);
  const linked = threadLinks.length > 0;
  const linkedKey = threadLinks.map((link) => `${link.repository}#${link.number}`).join("\n");
  const linksOf = useCallback((id: string) => threadPullRequestLinks(linksRef.current[id]), [linksRef]);
  // A recent checkout may be served from the cache after thread navigation.
  // Both its visible controls and their actions must consume that same scope.
  const contextForScope = useCallback((scope: string) => contextState?.scope === scope
    ? contextState.value : contextCacheRef.current.get(scope) ?? null, [contextState]);
  const scopedContext = threadId ? contextForScope(currentScope) : null;
  const scopedCandidate = threadId && candidateState?.scope === currentScope ? candidateState.value : candidateCacheRef.current.get(currentScope) ?? null;
  // A pull request found on this branch is only offered while it is not linked.
  const candidate = scopedCandidate && !linkedPullRequests.some((entry) => samePullRequestTarget(entry, scopedCandidate)) ? scopedCandidate : null;
  const pullRequest = primaryThreadPullRequest(linkedPullRequests) ?? candidate;

  const bumpReadRevision = useCallback((id: string) => {
    const next = readSequenceRef.current += 1;
    readRevisionsRef.current.set(id, next);
    return next;
  }, []);

  const rememberContext = useCallback((scope: string, value: PullRequestContext | null) => {
    contextCacheRef.current.delete(scope);
    contextCacheRef.current.set(scope, value);
    while (contextCacheRef.current.size > CACHE_LIMIT) contextCacheRef.current.delete(contextCacheRef.current.keys().next().value!);
    const current = optionsRef.current;
    if (current.threadId && stateScope(current.threadId, current.cwd) === scope) setContextState({ scope, value });
  }, []);

  const rememberCandidate = useCallback((scope: string, value: PullRequest | null) => {
    candidateCacheRef.current.delete(scope);
    candidateCacheRef.current.set(scope, value);
    while (candidateCacheRef.current.size > CACHE_LIMIT) candidateCacheRef.current.delete(candidateCacheRef.current.keys().next().value!);
    const current = optionsRef.current;
    if (current.threadId && stateScope(current.threadId, current.cwd) === scope) setCandidateState({ scope, value });
  }, []);

  /**
   * `add` links a pull request that is not linked yet; `update` only refreshes
   * one that still is, so a late read can never bring a removed link back.
   */
  const persistLink = useCallback((id: string, pullRequest: PullRequest, expectedMutationRevision?: number, mode: "add" | "update" = "add") => {
    if (expectedMutationRevision !== undefined && (mutationRevisionsRef.current.get(id) ?? 0) !== expectedMutationRevision) return false;
    if (mode === "update" && !linksOf(id).some((link) => samePullRequestTarget(link, pullRequest))) return false;
    setLinks((current) => {
      const list = threadPullRequestLinks(current[id]);
      const index = list.findIndex((link) => samePullRequestTarget(link, pullRequest));
      if (index < 0) return mode === "add" ? withThreadLinks(current, id, [...list, linkForPullRequest(pullRequest)]) : current;
      const existing = list[index];
      if (existing.repository === pullRequest.repository
        && existing.number === pullRequest.number
        && existing.url === pullRequest.url
        && samePullRequest(existing.snapshot, pullRequest)) return current;
      const next = list.slice();
      next[index] = { ...linkForPullRequest(pullRequest), attachedAt: existing.attachedAt };
      return withThreadLinks(current, id, next);
    });
    return true;
  }, [linksOf, setLinks]);

  /** Resolves with the error it reported, or null. */
  const refreshThread = useCallback(async (snapshot: RefreshSnapshot, force = false): Promise<string | null> => {
    if (!snapshot.enabled || !snapshot.visible) return null;
    const currentLinks = linksOf(snapshot.threadId);
    const readRevision = bumpReadRevision(snapshot.threadId);
    const current = () => readRevisionsRef.current.get(snapshot.threadId) === readRevision;
    const uiScope = stateScope(snapshot.threadId, snapshot.cwd);
    setLoadingState({ scope: uiScope, value: true });
    setErrorState({ scope: uiScope, value: null });
    try {
      let context: PullRequestContext | null = null;
      // Linked pull requests live on GitHub, so an unreadable folder does not
      // stop them refreshing. With nothing linked, the folder is the point.
      const contextRequest = snapshot.cwd
        ? backend().context(snapshot.cwd).then((value) => {
          if (!current()) return;
          context = value;
          rememberContext(uiScope, value);
        }, (error) => { if (!currentLinks.length) throw error; })
        : Promise.resolve();
      let failure: { target: PullRequestTarget; error: unknown } | null = null;
      if (currentLinks.length) {
        const paths = [snapshot.cwd, snapshot.projectPath].filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index);
        if (!paths.length) return null;
        const results = await Promise.all(currentLinks.map(async (link) => {
          let error: unknown;
          for (const path of paths) {
            try {
              return { link, value: await cachedPullRequest(path, link.repository, link.number, force, backend()) };
            } catch (reason) {
              error = reason;
              if (!current()) return { link, value: null };
            }
          }
          return { link, value: null, error };
        }));
        if (!current()) return null;
        for (const result of results) {
          if (result.value) persistLink(snapshot.threadId, result.value, undefined, "update");
          else if ("error" in result && !failure) failure = { target: result.link, error: result.error };
        }
      }
      await contextRequest;
      if (!current()) return null;
      const readContext = context as PullRequestContext | null;
      if (readContext) {
        const previousCandidate = candidateCacheRef.current.get(uiScope);
        if (previousCandidate && (previousCandidate.repository.toLowerCase() !== readContext.repository.toLowerCase()
          || previousCandidate.headRefName !== readContext.branch)) rememberCandidate(uiScope, null);
        // Look for this branch's pull request only when none of the links is it.
        const branchLinked = linksOf(snapshot.threadId).some((link) => link.snapshot.headRefName === readContext.branch
          && link.repository.toLowerCase() === readContext.repository.toLowerCase());
        if (branchLinked) rememberCandidate(uiScope, null);
        else {
          try {
            const found = await backend().find(snapshot.cwd!, readContext.repository, readContext.branch);
            if (current()) rememberCandidate(uiScope, found);
          } catch (error) {
            if (!currentLinks.length) throw error;
          }
        }
      }
      if (failure) {
        const { target, error } = failure as { target: PullRequestTarget; error: unknown };
        throw new Error(currentLinks.length > 1 ? `Pull request ${describeTarget(target)}: ${formatGitError(error)}` : formatGitError(error));
      }
      return null;
    } catch (error) {
      const message = formatGitError(error);
      if (optionsRef.current.threadId && stateScope(optionsRef.current.threadId, optionsRef.current.cwd) === uiScope && current()) {
        setErrorState({ scope: uiScope, value: message });
      }
      return message;
    } finally {
      if (optionsRef.current.threadId && stateScope(optionsRef.current.threadId, optionsRef.current.cwd) === uiScope && current()) {
        setLoadingState({ scope: uiScope, value: false });
      }
      if (current()) readRevisionsRef.current.delete(snapshot.threadId);
    }
  }, [bumpReadRevision, linksOf, persistLink, rememberCandidate, rememberContext]);

  const requestRefresh = useCallback((snapshot: RefreshSnapshot, force = false) => {
    if (!snapshot.enabled || !snapshot.visible) return;
    const key = stateScope(snapshot.threadId, snapshot.cwd);
    const lastRefresh = lastRefreshesRef.current.get(key);
    if (!force && lastRefresh !== undefined && Date.now() - lastRefresh < REFRESH_MS) return;
    const pending = refreshRequestsRef.current.get(key);
    if (pending) {
      if (force) forcedRefreshesRef.current.set(key, snapshot);
      return;
    }
    if (refreshRequestsRef.current.size >= CACHE_LIMIT) return;
    const request = refreshThread(snapshot, force).finally(() => {
      if (refreshRequestsRef.current.get(key) !== request) return;
      refreshRequestsRef.current.delete(key);
      lastRefreshesRef.current.set(key, Date.now());
      while (lastRefreshesRef.current.size > CACHE_LIMIT) lastRefreshesRef.current.delete(lastRefreshesRef.current.keys().next().value!);
      const queued = forcedRefreshesRef.current.get(key);
      if (!queued) return;
      forcedRefreshesRef.current.delete(key);
      requestRefreshRef.current(queued, true);
    });
    refreshRequestsRef.current.set(key, request);
  }, [refreshThread]);
  requestRefreshRef.current = requestRefresh;

  const refreshCurrent = useCallback((force = true) => {
    const current = optionsRef.current;
    if (!current.threadId) return;
    requestRefresh({ threadId: current.threadId, cwd: current.cwd, projectPath: current.projectPath, enabled: current.enabled, visible: current.visible }, force);
  }, [requestRefresh]);

  useEffect(() => {
    if (!threadId) return;
    if (!options.enabled || !options.visible) return;
    requestRefresh({ threadId, cwd: options.cwd, projectPath: options.projectPath, enabled: options.enabled, visible: options.visible });
  }, [threadId, options.cwd, options.projectPath, options.enabled, options.visible, requestRefresh]);

  useEffect(() => {
    if (!threadId || !linked || !options.enabled || !options.visible) return;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      refreshCurrent(false);
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [threadId, linked, linkedKey, options.enabled, options.visible, refreshCurrent]);

  /** `guard` replaces the on-screen thread's checks for a thread-addressed write. */
  const beginMutation = useCallback((cwd: string, id: string, guard?: (cwd: string) => string | null) => {
    const initial = guard ? guard(cwd) : optionsRef.current.mutationBlockedReason ?? optionsRef.current.checkMutationAllowed(cwd);
    if (initial) throw new Error(initial);
    if (operationCountsRef.current.has(id)) throw new Error("A pull request action is already running for this thread.");
    const lockKey = acquirePullRequestMutation(cwd);
    if (!lockKey) throw new Error("A pull request action is already running for this project.");
    const revision = mutationRevisionsRef.current.get(id) ?? 0;
    operationCountsRef.current.set(id, (operationCountsRef.current.get(id) ?? 0) + 1);
    const uiScope = stateScope(id, cwd);
    const readRevision = bumpReadRevision(id);
    setBusyState({ scope: uiScope, value: true });
    setErrorState({ scope: uiScope, value: null });
    setNoticeState({ scope: uiScope, value: null });
    return { key: lockKey, revision, readRevision };
  }, [bumpReadRevision]);

  const runMutation = useCallback(async <T,>(id: string, cwd: string, operation: (revision: number) => Promise<T>, scope?: ThreadPullRequestScope) => {
    const projectPath = scope ? scope.projectPath : optionsRef.current.projectPath;
    const guard = scope?.checkMutationAllowed;
    const originalLinks = linksOf(id);
    let lock: { key: string; revision: number; readRevision: number };
    try {
      lock = beginMutation(cwd, id, guard);
    } catch (error) {
      setErrorState({ scope: stateScope(id, cwd), value: formatGitError(error) });
      throw error;
    }
    try {
      const latestBlock = guard ? guard(cwd) : optionsRef.current.checkMutationAllowed(cwd);
      if (latestBlock) throw new Error(latestBlock);
      return await operation(lock.revision);
    } catch (error) {
      setErrorState({ scope: stateScope(id, cwd), value: formatGitError(error) });
      throw error;
    } finally {
      releasePullRequestMutation(lock.key);
      // A refresh may have started after beginMutation. None of those reads
      // can replace the authoritative write result, even if they finish later.
      bumpReadRevision(id);
      readRevisionsRef.current.delete(id);
      for (const target of [...originalLinks, ...linksOf(id)]) {
        invalidatePullRequest(cwd, target.repository, target.number);
        if (projectPath && projectPath !== cwd) invalidatePullRequest(projectPath, target.repository, target.number);
      }
      const remaining = (operationCountsRef.current.get(id) ?? 1) - 1;
      if (remaining > 0) operationCountsRef.current.set(id, remaining);
      else {
        operationCountsRef.current.delete(id);
        mutationRevisionsRef.current.delete(id);
      }
      const uiScope = stateScope(id, cwd);
      const activeScope = optionsRef.current.threadId === id ? stateScope(id, optionsRef.current.cwd) : uiScope;
      setBusyState((current) => current?.scope.startsWith(`${id}\0`) || optionsRef.current.threadId === id
        ? { scope: activeScope, value: false } : current);
      setLoadingState((current) => current?.scope.startsWith(`${id}\0`) ? { ...current, value: false } : current);
    }
  }, [beginMutation, bumpReadRevision, linksOf]);

  /** Link one pull request to a thread: the panel's attach, addressed by thread. */
  const attachTo = useCallback(async (snapshot: { threadId: string; cwd: string | null; projectPath: string | null; onChanged?: () => void }, parsed: PullRequestTarget): Promise<{ pullRequest: PullRequest | null; alreadyLinked: boolean }> => {
    const uiScope = stateScope(snapshot.threadId, snapshot.cwd);
    const executionCwd = snapshot.cwd ?? snapshot.projectPath;
    const nativeCwd = snapshot.projectPath ?? executionCwd;
    if (!executionCwd || !nativeCwd) throw new Error("This thread has no project path.");
    const existing = linksOf(snapshot.threadId);
    const linkedAlready = existing.find((link) => samePullRequestTarget(link, parsed));
    if (linkedAlready) {
      setErrorState({ scope: uiScope, value: null });
      setNoticeState({ scope: uiScope, value: `Pull request #${parsed.number} is already linked to this thread.` });
      return { pullRequest: linkedAlready.snapshot, alreadyLinked: true };
    }
    if (existing.length >= MAX_THREAD_PULL_REQUESTS) {
      const error = new Error(`A thread can link up to ${MAX_THREAD_PULL_REQUESTS} pull requests. Remove one first.`);
      setErrorState({ scope: uiScope, value: error.message });
      throw error;
    }
    const lockKey = `${cacheKey(nativeCwd, parsed.repository, parsed.number)}\0attach`;
    if (attachLocksRef.current.has(lockKey)) throw new Error("This pull request is already being attached.");
    if (operationCountsRef.current.has(snapshot.threadId)) throw new Error("A pull request action is already running for this thread.");
    attachLocksRef.current.add(lockKey);
    operationCountsRef.current.set(snapshot.threadId, (operationCountsRef.current.get(snapshot.threadId) ?? 0) + 1);
    const revision = mutationRevisionsRef.current.get(snapshot.threadId) ?? 0;
    const readRevision = bumpReadRevision(snapshot.threadId);
    setBusyState({ scope: uiScope, value: true });
    setErrorState({ scope: uiScope, value: null });
    try {
      const pullRequest = await cachedPullRequest(nativeCwd, parsed.repository, parsed.number, true, backend());
      if (persistLink(snapshot.threadId, pullRequest, revision)) {
        setNoticeState({ scope: uiScope, value: existing.length ? `Linked pull request #${pullRequest.number} as well.` : `Attached pull request #${pullRequest.number}.` });
        optionsRef.current.onLinked?.(snapshot.threadId, pullRequest);
        snapshot.onChanged?.();
        return { pullRequest, alreadyLinked: false };
      }
      return { pullRequest: null, alreadyLinked: false };
    } catch (error) {
      setErrorState({ scope: uiScope, value: formatGitError(error) });
      throw error;
    } finally {
      attachLocksRef.current.delete(lockKey);
      if (readRevisionsRef.current.get(snapshot.threadId) === readRevision) readRevisionsRef.current.delete(snapshot.threadId);
      const remaining = (operationCountsRef.current.get(snapshot.threadId) ?? 1) - 1;
      if (remaining > 0) operationCountsRef.current.set(snapshot.threadId, remaining);
      else {
        operationCountsRef.current.delete(snapshot.threadId);
        mutationRevisionsRef.current.delete(snapshot.threadId);
      }
      const activeScope = optionsRef.current.threadId === snapshot.threadId ? stateScope(snapshot.threadId, optionsRef.current.cwd) : uiScope;
      setBusyState((current) => current?.scope.startsWith(`${snapshot.threadId}\0`) || optionsRef.current.threadId === snapshot.threadId
        ? { scope: activeScope, value: false } : current);
      setLoadingState((current) => current?.scope.startsWith(`${snapshot.threadId}\0`) ? { ...current, value: false } : current);
    }
  }, [bumpReadRevision, linksOf, persistLink]);

  const onAttach = useCallback(async (reference: string) => {
    const snapshot = optionsRef.current;
    if (!snapshot.threadId) throw new Error("No thread is selected.");
    const uiScope = stateScope(snapshot.threadId, snapshot.cwd);
    const parsed = parsePullRequestReference(reference, contextForScope(uiScope)?.repository);
    if (!parsed) {
      const error = new Error("Enter a GitHub pull request URL or a number for this repository.");
      setErrorState({ scope: uiScope, value: error.message });
      throw error;
    }
    await attachTo({ threadId: snapshot.threadId, cwd: snapshot.cwd, projectPath: snapshot.projectPath, onChanged: snapshot.onChanged }, parsed);
  }, [attachTo, contextForScope]);

  const onDetach = useCallback((target?: PullRequestTarget) => {
    const id = optionsRef.current.threadId;
    if (!id) return;
    const list = linksOf(id);
    const removed = target ? list.find((link) => samePullRequestTarget(link, target)) : list[0];
    if (!removed) return;
    bumpReadRevision(id);
    readRevisionsRef.current.delete(id);
    mutationRevisionsRef.current.set(id, mutationSequenceRef.current += 1);
    setLinks((current) => {
      const links = threadPullRequestLinks(current[id]);
      const next = links.filter((link) => !samePullRequestTarget(link, removed));
      return next.length === links.length ? current : withThreadLinks(current, id, next);
    });
    const uiScope = stateScope(id, optionsRef.current.cwd);
    setLoadingState((current) => current?.scope.startsWith(`${id}\0`) ? { ...current, value: false } : current);
    rememberCandidate(uiScope, null);
    setNoticeState({ scope: uiScope, value: list.length > 1 ? `Removed pull request #${removed.number} from this thread.` : "Pull request detached." });
    optionsRef.current.onChanged?.();
    if (!operationCountsRef.current.has(id)) mutationRevisionsRef.current.delete(id);
  }, [bumpReadRevision, linksOf, rememberCandidate, setLinks]);

  /**
   * The panel's create, addressed by thread: the native command re-checks the
   * branch and HEAD, pushes committed history first, then opens the pull
   * request, and the result is linked to the thread.
   */
  const createFor = useCallback(async (snapshot: RefreshSnapshot & { cwd: string; onChanged?: () => void }, repository: string, input: CreatePullRequestInput, scope?: ThreadPullRequestScope): Promise<CreatePullRequestResult> => {
    const uiScope = stateScope(snapshot.threadId, snapshot.cwd);
    const id = snapshot.threadId;
    const cwd = snapshot.cwd;
    const capturedRepository = repository;
    const before = linksOf(id);
    if (before.length >= MAX_THREAD_PULL_REQUESTS) throw new Error(`A thread can link up to ${MAX_THREAD_PULL_REQUESTS} pull requests. Remove one first.`);
    const stackedOn = before.find((link) => link.snapshot.state === "OPEN" && link.snapshot.headRefName === input.base
      && link.repository.toLowerCase() === capturedRepository.toLowerCase());
    let result: CreatePullRequestResult | null = null;
    await runMutation(id, cwd, async (revision) => {
      const pullRequest = await backend().create(cwd, capturedRepository, { ...input });
      result = pullRequest;
      if (!persistLink(id, pullRequest, revision)) return;
      optionsRef.current.onLinked?.(id, pullRequest);
      const creationOutcome = "creationOutcome" in pullRequest ? pullRequest.creationOutcome : "created";
      const stacked = stackedOn && pullRequest.baseRefName === stackedOn.snapshot.headRefName ? `, stacked on #${stackedOn.number}` : "";
      const notice = creationOutcome === "existing"
        ? `Attached existing pull request #${pullRequest.number}. No local changes were committed or pushed. Use Push commits or Commit & push to update it.`
        : creationOutcome === "updated"
          ? `Pushed the branch and attached existing pull request #${pullRequest.number}${stacked}.`
        : `Created and attached pull request #${pullRequest.number}${stacked}.`;
      setNoticeState({ scope: uiScope, value: notice });
      snapshot.onChanged?.();
      try {
        const refreshed = await cachedPullRequest(cwd, pullRequest.repository, pullRequest.number, true, backend());
        persistLink(id, refreshed, revision, "update");
      } catch {
        // The create result remains the durable snapshot when the follow-up
        // status read is temporarily unavailable.
      }
    }, scope);
    requestRefresh({ threadId: id, cwd, projectPath: snapshot.projectPath, enabled: snapshot.enabled, visible: snapshot.visible }, true);
    if (!result) throw new Error("GitHub did not return the pull request. Refresh before retrying.");
    return result;
  }, [linksOf, persistLink, requestRefresh, runMutation]);

  const onCreate = useCallback(async (input: CreatePullRequestInput) => {
    const snapshot = optionsRef.current;
    if (!snapshot.threadId || !snapshot.cwd) throw new Error("This thread has no working directory.");
    const repository = contextForScope(stateScope(snapshot.threadId, snapshot.cwd))?.repository;
    if (!repository) throw new Error("Refresh pull request status before creating a pull request.");
    await createFor({ threadId: snapshot.threadId, cwd: snapshot.cwd, projectPath: snapshot.projectPath, enabled: snapshot.enabled, visible: snapshot.visible, onChanged: snapshot.onChanged }, repository, input);
  }, [contextForScope, createFor]);

  const archiveMerged = useCallback(async (id: string) => {
    const current = optionsRef.current;
    if (!current.archiveThread) throw new Error("Thread archiving is unavailable.");
    const block = current.checkArchiveAllowed?.(id);
    if (block) throw new Error(block);
    await current.archiveThread(id);
  }, []);

  /** The named link, or the primary one. */
  const targetLink = useCallback((id: string, target?: PullRequestTarget) => {
    const list = linksOf(id);
    const chosen = target ?? primaryThreadPullRequest(threadPullRequestSnapshots(list));
    return chosen ? list.find((link) => samePullRequestTarget(link, chosen)) ?? null : null;
  }, [linksOf]);

  const merge = useCallback(async (method: PullRequestMergeMethod, auto: boolean, archive: boolean, target?: PullRequestTarget) => {
    const snapshot = optionsRef.current;
    if (!snapshot.threadId) throw new Error("No thread is selected.");
    const stored = targetLink(snapshot.threadId, target);
    if (!stored) throw new Error(target ? `Pull request #${target.number} is no longer linked to this thread.` : "Attach a pull request before merging.");
    const cwd = snapshot.cwd ?? snapshot.projectPath;
    const nativeCwd = snapshot.projectPath ?? cwd;
    if (!cwd || !nativeCwd) throw new Error("This thread has no project path.");
    const id = snapshot.threadId;
    const uiScope = stateScope(id, snapshot.cwd);
    await runMutation(id, cwd, async (revision) => {
      if (archive) {
        if (!snapshot.archiveThread) throw new Error("Thread archiving is unavailable.");
        const block = snapshot.checkArchiveAllowed?.(id);
        if (block) throw new Error(block);
        // Archiving finishes the thread, so it waits for the last open link.
        const others = linksOf(id).filter((link) => link.snapshot.state === "OPEN" && !samePullRequestTarget(link, stored));
        if (others.length) throw new Error(`${others.map(describeTarget).join(", ")} ${others.length === 1 ? "is" : "are"} still open in this thread. Nothing was merged; merge without archiving, or finish the others first.`);
      }
      invalidatePullRequest(nativeCwd, stored.repository, stored.number);
      if (nativeCwd !== cwd) invalidatePullRequest(cwd, stored.repository, stored.number);
      const result = await backend().merge(nativeCwd, stored.repository, stored.number, method, stored.snapshot.headOid, auto);
      if (archive && (result.repository !== stored.repository || result.number !== stored.number)) {
        throw new Error("GitHub returned a different pull request. Refresh its status before trying again.");
      }
      if (!persistLink(id, result, revision, "update")) {
        if (archive) throw new Error("The PR attachment changed. The thread was not archived.");
        return;
      }
      const message = result.state === "MERGED"
        ? `Pull request #${result.number} merged on GitHub. Your local folder is unchanged.`
        : auto ? `GitHub will merge pull request #${result.number} when its requirements pass. Not merged yet.` : `Merge requested for pull request #${result.number}; it remains open.`;
      setNoticeState({ scope: uiScope, value: message });
      snapshot.onChanged?.();
      if (archive) {
        if (result.state !== "MERGED") throw new Error("The merge is not confirmed on GitHub. The thread was not archived.");
        const block = threadArchiveBlockedReason(threadPullRequestSnapshots(linksOf(id)));
        if (block) throw new Error(`Pull request #${result.number} merged, but the thread was not archived. ${block}`);
        await archiveMerged(id);
      }
    });
  }, [archiveMerged, linksOf, persistLink, runMutation, targetLink]);

  const onMerge = useCallback((method: PullRequestMergeMethod, auto: boolean, target?: PullRequestTarget) => merge(method, auto, false, target), [merge]);
  const onMergeAndArchive = useCallback((method: PullRequestMergeMethod, target?: PullRequestTarget) => merge(method, false, true, target), [merge]);
  const onArchiveMergedThread = useCallback(async () => {
    const snapshot = optionsRef.current;
    const id = snapshot.threadId;
    if (!id) throw new Error("No thread is selected.");
    const block = threadArchiveBlockedReason(threadPullRequestSnapshots(linksOf(id)));
    if (block) throw new Error(block);
    const cwd = snapshot.cwd ?? snapshot.projectPath;
    if (!cwd) throw new Error("This thread has no project path.");
    await runMutation(id, cwd, () => archiveMerged(id));
  }, [archiveMerged, linksOf, runMutation]);

  const onReady = useCallback(async (target?: PullRequestTarget) => {
    const snapshot = optionsRef.current;
    if (!snapshot.threadId) throw new Error("No thread is selected.");
    const stored = targetLink(snapshot.threadId, target);
    if (!stored) throw new Error(target ? `Pull request #${target.number} is no longer linked to this thread.` : "Attach a pull request before marking it ready.");
    const cwd = snapshot.cwd ?? snapshot.projectPath;
    const nativeCwd = snapshot.projectPath ?? cwd;
    if (!cwd || !nativeCwd) throw new Error("This thread has no project path.");
    const id = snapshot.threadId;
    const uiScope = stateScope(id, snapshot.cwd);
    await runMutation(id, cwd, async (revision) => {
      invalidatePullRequest(nativeCwd, stored.repository, stored.number);
      if (nativeCwd !== cwd) invalidatePullRequest(cwd, stored.repository, stored.number);
      const result = await backend().ready(nativeCwd, stored.repository, stored.number, stored.snapshot.headOid);
      if (!persistLink(id, result, revision, "update")) return;
      setNoticeState({ scope: uiScope, value: `Pull request #${result.number} is ready for review.` });
      snapshot.onChanged?.();
    });
  }, [persistLink, runMutation, targetLink]);

  const onCreateBranch = useCallback(async (name: string) => {
    const snapshot = optionsRef.current;
    if (!snapshot.threadId || !snapshot.cwd) throw new Error("This thread has no working directory.");
    if (snapshot.isolated) throw new Error("Branch creation is only available for shared project threads.");
    const uiScope = stateScope(snapshot.threadId, snapshot.cwd);
    const currentContext = contextForScope(uiScope);
    if (!currentContext) throw new Error("Refresh pull request status before creating a branch.");
    await runMutation(snapshot.threadId, snapshot.cwd, async () => {
      await backend().createBranch(snapshot.cwd!, name, currentContext.headOid);
      setNoticeState({ scope: uiScope, value: `Created branch ${name}.` });
      snapshot.onChanged?.();
    });
    // Mutation completion invalidates every read begun while the write was
    // running. Start the branch owner's follow-up only after that boundary,
    // so a slow native context read can settle into its originating checkout.
    requestRefresh({ threadId: snapshot.threadId, cwd: snapshot.cwd, projectPath: snapshot.projectPath, enabled: snapshot.enabled, visible: snapshot.visible }, true);
  }, [contextForScope, requestRefresh, runMutation]);

  /** Changes only follow up on screen when they were made for the thread on screen. */
  const onChangedFor = (id: string) => () => { if (optionsRef.current.threadId === id) optionsRef.current.onChanged?.(); };
  const access = useMemo<ThreadPullRequestAccess>(() => ({
    stored: () => linksRef.current,
    context: async (scope) => {
      const value = await backend().context(scope.cwd);
      rememberContext(stateScope(scope.threadId, scope.cwd), value);
      return value;
    },
    refresh: async (scope) => {
      const snapshot: RefreshSnapshot = { threadId: scope.threadId, cwd: scope.cwd, projectPath: scope.projectPath, enabled: true, visible: true };
      const key = stateScope(scope.threadId, scope.cwd);
      // A refresh already running may have read before the caller asked.
      await refreshRequestsRef.current.get(key)?.catch(() => null);
      requestRefresh(snapshot, true);
      const request = refreshRequestsRef.current.get(key);
      if (!request) return "Too many pull request reads are running. Try again in a moment.";
      return request.catch((error) => formatGitError(error));
    },
    remember: (threadId, pullRequest) => persistLink(threadId, pullRequest, undefined, "update"),
    attach: async (scope, target) => {
      const { pullRequest, alreadyLinked } = await attachTo({ threadId: scope.threadId, cwd: scope.cwd, projectPath: scope.projectPath, onChanged: onChangedFor(scope.threadId) }, target);
      if (!pullRequest) throw new Error("This thread's pull requests changed while linking. Nothing was linked.");
      return { pullRequest, alreadyLinked };
    },
    create: (scope, repository, input) => createFor({
      threadId: scope.threadId, cwd: scope.cwd, projectPath: scope.projectPath, enabled: true, visible: true, onChanged: onChangedFor(scope.threadId),
    }, repository, input, scope),
  // optionsRef and linksRef are read on every call.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [attachTo, createFor, persistLink, rememberContext, requestRefresh]);

  const forgetThread = useCallback((id: string) => {
    creationDraftStore.forgetThread(id);
    bumpReadRevision(id);
    readRevisionsRef.current.delete(id);
    mutationRevisionsRef.current.set(id, mutationSequenceRef.current += 1);
    setLinks((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    for (const scope of contextCacheRef.current.keys()) if (scope.startsWith(`${id}\0`)) contextCacheRef.current.delete(scope);
    for (const scope of candidateCacheRef.current.keys()) if (scope.startsWith(`${id}\0`)) candidateCacheRef.current.delete(scope);
    if (!operationCountsRef.current.has(id)) mutationRevisionsRef.current.delete(id);
  }, [bumpReadRevision, creationDraftStore, setLinks]);

  return {
    /** Every thread's linked pull requests, primary first. */
    links,
    context: scopedContext,
    pullRequest,
    /** The active thread's linked pull requests, in link order. */
    pullRequests: linkedPullRequests,
    candidate,
    linked,
    loading: Boolean(threadId && (loadingState?.scope === currentScope
      ? loadingState.value
      : options.enabled && options.visible && !lastRefreshesRef.current.has(currentScope))),
    busy: Boolean(threadId && (operationCountsRef.current.has(threadId) || busyState?.scope === currentScope && busyState.value)),
    error: threadId && errorState?.scope === currentScope ? errorState.value : null,
    notice: threadId && noticeState?.scope === currentScope ? noticeState.value : null,
    creationDraftStore,
    creationDraftScope: currentScope,
    onRefresh: refreshCurrent,
    onAttach,
    onDetach,
    onCreate,
    onMerge,
    onMergeAndArchive: options.archiveThread ? onMergeAndArchive : undefined,
    onArchiveMergedThread: options.archiveThread ? onArchiveMergedThread : undefined,
    onReady,
    onCreateBranch,
    forgetThread,
    /** The same paths addressed by thread, for the project control tools. */
    access,
  };
}

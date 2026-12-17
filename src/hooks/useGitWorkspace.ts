import { useCallback, useEffect, useRef, useState } from "react";
import { formatGitError } from "../lib/errors";
import { normalizedProjectPath } from "../lib/paths";
import { acquirePullRequestMutation, releasePullRequestMutation } from "../lib/pullRequestOperations";
import { changeGitBranch, fetchGitWorkspace, getGitWorkspace, updateLocalGitBase, type GitWorkspaceSnapshot } from "../lib/gitWorkspace";

interface Options {
  cwd: string | null;
  projectPath: string | null;
  /** Read at all (on open, window focus and refresh requests). */
  enabled: boolean;
  /** Also reread every 10s: only while a Git tool is on screen. Otherwise
   *  reads happen on window focus, when Tools opens and when the caller asks
   *  (a turn ending, a mutation). */
  poll?: boolean;
  /** Nothing on screen needs every read (Tools closed, or on another tool):
   *  a read that changes nothing keeps the old state, so the caller doesn't
   *  re-render, and window focus rereads at most once per settle. */
  quiet?: boolean;
  isolated: boolean;
  blocked: (paths: string[]) => string | null;
  onChanged?: () => void;
  confirmUpdate: (snapshot: GitWorkspaceSnapshot, base: string) => Promise<boolean>;
}
interface State {
  cwd: string | null;
  snapshot: GitWorkspaceSnapshot | null;
  busy: boolean;
  error: string;
  readError: string;
  notice: string;
  branchNotice: string;
  /** Successful reads, including reads whose summary did not change. */
  readRevision: number;
  lastFetchedAt?: number;
}
const empty = (cwd: string | null): State => ({ cwd, snapshot: null, busy: false, error: "", readError: "", notice: "", branchNotice: "", readRevision: 0 });

/** The checkout is the scope: thread navigation must never retarget a Git action. */
export function useGitWorkspace(options: Options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const viewerRef = useRef({ cwd: options.cwd, projectPath: options.projectPath, enabled: options.enabled, isolated: options.isolated, generation: 0 });
  const viewer = viewerRef.current;
  if (viewer.cwd !== options.cwd || viewer.projectPath !== options.projectPath
    || viewer.enabled !== options.enabled || viewer.isolated !== options.isolated) {
    viewerRef.current = { cwd: options.cwd, projectPath: options.projectPath, enabled: options.enabled, isolated: options.isolated, generation: viewer.generation + 1 };
  }
  const [state, setState] = useState<State>(() => empty(options.cwd));
  const stateRef = useRef(state);
  stateRef.current = state;
  const generation = useRef(0);
  const mounted = useRef(true);
  const readSequence = useRef(0);
  const successfulReads = useRef(0);
  const successfulReadViewer = useRef(-1);
  const readsPending = useRef(new Map<string, { request: number; rerun: boolean; invalidated: boolean; promise: Promise<void> }>());
  const mutationsPending = useRef(new Set<string>());
  const update = useCallback((cwd: string, value: Partial<State>) => {
    if (!mounted.current || optionsRef.current.cwd !== cwd) return;
    setState((old) => {
      const next = { ...(old.cwd === cwd ? old : empty(cwd)), ...value, cwd };
      // A successful read always advances readRevision, so it can never equal
      // the old state; skip serializing both snapshots to find that out.
      if (next.readRevision !== old.readRevision) {
        if (!optionsRef.current.quiet || old.cwd !== cwd) return next;
        return JSON.stringify({ ...old, readRevision: 0 }) === JSON.stringify({ ...next, readRevision: 0 }) ? old : next;
      }
      return JSON.stringify(old) === JSON.stringify(next) ? old : next;
    });
  }, []);
  const accept = useCallback((cwd: string, snapshot: GitWorkspaceSnapshot, value: Partial<State> = {}) => {
    if (!snapshot || !mounted.current || optionsRef.current.cwd !== cwd) return;
    const previous = stateRef.current.cwd === cwd ? stateRef.current.snapshot : null;
    const branchNotice = previous?.branch && previous.branch !== snapshot.branch
      ? `${optionsRef.current.isolated ? "This folder" : "The shared project"} moved from ${previous.branch} to ${snapshot.branch ?? "a detached commit"}.${optionsRef.current.isolated ? "" : " All shared threads use this branch."}`
      : stateRef.current.cwd === cwd ? stateRef.current.branchNotice : "";
    // Counts, HEAD and staging paths cannot reveal same-count content edits.
    // Consumers may lazily reread their selected preview after this signal.
    successfulReads.current += 1;
    successfulReadViewer.current = viewerRef.current.generation;
    update(cwd, { snapshot, branchNotice, readError: "", ...value, readRevision: successfulReads.current });
  }, [update]);

  const refresh = useCallback((invalidate = true): Promise<void> => {
    const { cwd, enabled } = optionsRef.current;
    const scope = cwd ? normalizedProjectPath(cwd) : "";
    if (!mounted.current || !cwd || !enabled || mutationsPending.current.has(scope)) return Promise.resolve();
    // Clearing an operation error belongs to an explicit refresh request,
    // never to a later asynchronous read result. An older coalesced read may
    // settle after a failed operation and must not erase that failure.
    if (invalidate) update(cwd, { error: "" });
    const pending = readsPending.current.get(scope);
    if (pending) {
      // Background polls and focus events reuse the active read. Queuing a
      // replacement on every poll would keep this promise pending forever when
      // reads take longer than the polling interval (including read timeouts).
      // Only an explicit invalidation, such as mutation completion, requires a
      // newer read so pre-operation state cannot become the settled result.
      if (invalidate) {
        pending.rerun = true;
        if (!pending.invalidated) {
          pending.invalidated = true;
          generation.current += 1;
        }
      }
      return pending.promise;
    }
    const request = readSequence.current += 1;
    const entry = { request, rerun: false, invalidated: false, promise: Promise.resolve() };
    readsPending.current.set(scope, entry);
    // A mutation's caller must await the fresh read, not merely an older
    // in-flight read or a timer that schedules its replacement. Keep one promise
    // for the whole coalesced read so progress ends only after status settles.
    entry.promise = (async () => {
      try {
        while (true) {
          entry.rerun = false;
          entry.invalidated = false;
          const revision = generation.current;
          try {
            const snapshot = await getGitWorkspace(cwd);
            if (revision === generation.current) accept(cwd, snapshot);
          } catch (error) {
            if (revision === generation.current) update(cwd, { readError: formatGitError(error) });
          }
          // Navigation or a native mutation can supersede this read. Never
          // retry an old checkout or poll through an owned mutation.
          if (!(entry.rerun || revision !== generation.current)
            || !mounted.current || !optionsRef.current.enabled || !optionsRef.current.cwd
            || normalizedProjectPath(optionsRef.current.cwd) !== scope
            || mutationsPending.current.has(scope)) break;
        }
      } finally {
        if (readsPending.current.get(scope) === entry) readsPending.current.delete(scope);
      }
    })();
    return entry.promise;
  }, [accept, update]);

  // A newly opened consumer needs current rows, but a read already in progress
  // satisfies that request. Unlike mutation completion, it needs no rerun.
  const refreshIfIdle = useCallback((observedRevision?: number) => {
    // A read can complete between the consumer's render/effect and microtask.
    // That newer result already satisfies surface entry, even if no read remains pending.
    if (observedRevision !== undefined && successfulReadViewer.current === viewerRef.current.generation
      && observedRevision !== successfulReads.current) return;
    const cwd = optionsRef.current.cwd;
    if (cwd && !readsPending.current.has(normalizedProjectPath(cwd))) void refresh(false);
  }, [refresh]);

  useEffect(() => {
    generation.current += 1;
    void refresh(false);
    if (!options.enabled) return;
    const timer = options.poll ? window.setInterval(() => { if (!document.hidden) void refresh(false); }, 10_000) : undefined;
    // Focus can fire in bursts (Cmd-Tab through windows): one read once it settles.
    let focusTimer: number | undefined;
    const focus = () => { window.clearTimeout(focusTimer); focusTimer = window.setTimeout(() => void refresh(false), 250); };
    window.addEventListener("focus", focus);
    return () => { generation.current += 1; window.clearInterval(timer); window.clearTimeout(focusTimer); window.removeEventListener("focus", focus); };
  }, [options.cwd, options.enabled, options.poll, refresh]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current += 1; }; }, []);

  const mutate = useCallback(async (operation: (captured: Options) => Promise<boolean>): Promise<boolean> => {
    const captured = optionsRef.current;
    if (!captured.cwd) return false;
    const scope = normalizedProjectPath(captured.cwd);
    if (mutationsPending.current.has(scope)) return false;
    const paths = [...new Set([captured.cwd, captured.projectPath].filter((p): p is string => !!p).map(normalizedProjectPath))];
    const reason = captured.blocked(paths);
    if (reason) { update(captured.cwd, { error: reason }); return false; }
    const leases: string[] = [];
    for (const path of paths) {
      const lease = acquirePullRequestMutation(path);
      if (!lease) {
        leases.forEach(releasePullRequestMutation);
        update(captured.cwd, { error: "Wait for the current Git operation to finish." });
        return false;
      }
      leases.push(lease);
    }
    mutationsPending.current.add(scope);
    generation.current += 1;
    update(captured.cwd, { busy: true, error: "", notice: "" });
    let changed = false;
    let failed = false;
    try { changed = await operation(captured); }
    catch (error) { failed = true; update(captured.cwd, { error: formatGitError(error) }); }
    finally {
      leases.forEach(releasePullRequestMutation);
      mutationsPending.current.delete(scope);
      update(captured.cwd, { busy: false });
      // The checkout is the scope. Leaving the Git tab and coming back changes
      // the viewer, but the result and its dependents still belong to this cwd.
      if (mounted.current && optionsRef.current.cwd === captured.cwd) {
        if (changed) captured.onChanged?.();
        // A native operation may change refs/files before a later step fails.
        // Reconcile those facts without clearing its error or retrying it.
        void refresh(!failed);
      }
    }
    return changed && !failed;
  }, [refresh, update]);

  const onBranch = useCallback((name: string, create: boolean) => mutate(async (captured) => {
    const cwd = captured.cwd!;
    if (captured.isolated) throw new Error("This isolated thread keeps its own branch. Use a shared project thread to create or switch branches.");
    const before = stateRef.current.cwd === cwd && stateRef.current.snapshot ? stateRef.current.snapshot : await getGitWorkspace(cwd);
    if (!before?.headOid || !before.branch) throw new Error("Create an initial commit and use a named branch first.");
    const next = await changeGitBranch(cwd, name.trim(), create, before.headOid, before.branch);
    accept(cwd, next, { notice: `${create ? "Created" : "Switched to"} local branch ${next.branch}. All shared threads now use it.` });
    return true;
  }), [accept, mutate]);

  const fetch = useCallback(async () => {
    await mutate(async (captured) => {
      const next = await fetchGitWorkspace(captured.cwd!);
      accept(captured.cwd!, next, { lastFetchedAt: Date.now(), notice: "Remote status refreshed. Your working files are unchanged." });
      return true;
    });
  }, [accept, mutate]);

  const updateBase = useCallback(async (repository: string, base: string) => {
    const intent = viewerRef.current.generation;
    const stillSelected = () => mounted.current && optionsRef.current.enabled && viewerRef.current.generation === intent;
    if (!stillSelected()) return;
    await mutate(async (captured) => {
      const path = captured.projectPath || captured.cwd!;
      const before = await getGitWorkspace(path);
      if (!stillSelected()) return false;
      if (!before.headOid || !before.branch) throw new Error("The local project needs a named branch and an initial commit before updating.");
      if (!await captured.confirmUpdate(before, base)) return false;
      if (!stillSelected()) return false;
      const reason = optionsRef.current.blocked([...new Set(
        [captured.cwd, captured.projectPath]
          .filter((value): value is string => Boolean(value))
          .map(normalizedProjectPath),
      )]);
      if (reason) throw new Error(reason);
      const next = await updateLocalGitBase(path, repository, base, before.headOid, before.branch);
      if (path === captured.cwd) accept(path, next);
      update(captured.cwd!, { lastFetchedAt: Date.now(), notice: `Local project updated to ${base} from GitHub.${captured.isolated ? " This isolated thread stays in its own folder." : " Shared threads now use this branch."}` });
      return true;
    });
  }, [accept, mutate, update]);

  return { ...(state.cwd === options.cwd ? state : empty(options.cwd)),
    busy: Boolean(options.cwd && mutationsPending.current.has(normalizedProjectPath(options.cwd))),
    refresh, refreshIfIdle, onBranch, fetch, updateBase };
}

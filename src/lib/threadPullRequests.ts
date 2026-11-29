import { parsePullRequestReference, type CreatePullRequestInput, type CreatePullRequestResult, type PullRequest, type PullRequestContext, type PullRequestTarget, type ThreadPullRequestLink } from "./pullRequests";
import { loadStored } from "./storage";

/**
 * A thread's linked pull requests.
 *
 * One storage key, `kiwi.threadPullRequests`, maps a thread to its links. The
 * first build of this feature stored exactly one link per thread. Version 2
 * keeps that link's fields at the top level, as the thread's primary link,
 * and adds every further link under `additional`. Older builds and older
 * remote hosts that read the primary fields keep working; nothing they wrote
 * is lost, because a legacy record reads back as a one-entry list.
 */
export const THREAD_PULL_REQUESTS_KEY = "kiwi.threadPullRequests";
export const THREAD_PULL_REQUESTS_VERSION = 2;
/** Enough for a tall stack; a thread past this is refused rather than slowing every refresh. */
export const MAX_THREAD_PULL_REQUESTS = 12;

export type StoredThreadPullRequests = ThreadPullRequestLink & { version: typeof THREAD_PULL_REQUESTS_VERSION; additional: ThreadPullRequestLink[] };
export type { PullRequestTarget };

export const pullRequestKey = (target: PullRequestTarget) => `${target.repository.toLowerCase()}#${target.number}`;
export const samePullRequestTarget = (left: PullRequestTarget, right: PullRequestTarget) =>
  left.number === right.number && left.repository.toLowerCase() === right.repository.toLowerCase();
const sameRepository = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** A snapshot that was never read: every field refuses an action until a refresh fills it. */
function placeholderSnapshot(repository: string, number: number, url: string): PullRequest {
  return {
    repository, number, url, title: "", body: "", state: "OPEN", isDraft: false, headRefName: "", baseRefName: "", headOid: "",
    mergeable: "", mergeStateStatus: "", reviewDecision: "", checks: [], updatedAt: "", canMerge: false, mergeMethods: [],
  };
}

function linkOf(value: unknown): ThreadPullRequestLink | null {
  const row = record(value);
  if (!row || typeof row.repository !== "string" || !row.repository) return null;
  if (typeof row.number !== "number" || !Number.isSafeInteger(row.number) || row.number <= 0) return null;
  const url = typeof row.url === "string" ? row.url : "";
  const snapshot = record(row.snapshot);
  return {
    repository: row.repository,
    number: row.number,
    url,
    attachedAt: typeof row.attachedAt === "number" && Number.isFinite(row.attachedAt) ? row.attachedAt : 0,
    snapshot: snapshot && Array.isArray(snapshot.checks) && Array.isArray(snapshot.mergeMethods)
      ? snapshot as unknown as PullRequest
      : placeholderSnapshot(row.repository, row.number, url),
  };
}

const EMPTY: ThreadPullRequestLink[] = [];
const listCache = new WeakMap<object, ThreadPullRequestLink[]>();

/** Every link stored for one thread, primary first. Legacy and current records both read here. */
export function threadPullRequestLinks(value: unknown): ThreadPullRequestLink[] {
  const row = record(value);
  if (!row) return EMPTY;
  const cached = listCache.get(row);
  if (cached) return cached;
  const links: ThreadPullRequestLink[] = [];
  const seen = new Set<string>();
  // A link whose snapshot parses is kept as the same object, so a list read
  // twice from one record compares equal entry by entry.
  const primary = Array.isArray(row.additional) || row.version !== undefined
    ? linkOf({ repository: row.repository, number: row.number, url: row.url, attachedAt: row.attachedAt, snapshot: row.snapshot })
    : linkOf(row);
  for (const link of [primary, ...(Array.isArray(row.additional) ? row.additional.map(linkOf) : [])]) {
    if (!link || seen.has(pullRequestKey(link))) continue;
    seen.add(pullRequestKey(link));
    links.push(link);
  }
  const result = links.length ? links : EMPTY;
  listCache.set(row, result);
  return result;
}

/** The stored form of one thread's list; `undefined` removes the thread's entry. */
export function storedThreadPullRequests(links: readonly ThreadPullRequestLink[]): StoredThreadPullRequests | undefined {
  if (!links.length) return undefined;
  const [primary, ...additional] = links;
  const stored: StoredThreadPullRequests = { ...primary, version: THREAD_PULL_REQUESTS_VERSION, additional: [...additional] };
  // The list just written is the list read back, without a second parse.
  listCache.set(stored, links.slice());
  return stored;
}

export function withThreadPullRequestLinks<T extends Record<string, unknown>>(current: T, threadId: string, links: readonly ThreadPullRequestLink[]): T {
  const { [threadId]: _replaced, ...rest } = current;
  const stored = storedThreadPullRequests(links);
  return (stored ? { ...rest, [threadId]: stored } : rest) as T;
}

/** On load: every legacy single link becomes a version 2 list of one. Unreadable rows stay as they were. */
export function migrateThreadPullRequestRecord(value: unknown): Record<string, unknown> {
  const row = record(value);
  if (!row) return {};
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [threadId, entry] of Object.entries(row)) {
    const links = threadPullRequestLinks(entry);
    const current = record(entry);
    if (links.length && current?.version !== THREAD_PULL_REQUESTS_VERSION) {
      next[threadId] = storedThreadPullRequests(links);
      changed = true;
    } else next[threadId] = entry;
  }
  return changed ? next : row;
}

const recordCache = new WeakMap<object, Record<string, ThreadPullRequestLink[]>>();
/** The whole store as lists. Unchanged threads keep the same array between reads. */
export function normalizeThreadPullRequestRecord(value: unknown): Record<string, ThreadPullRequestLink[]> {
  const row = record(value);
  if (!row) return {};
  const cached = recordCache.get(row);
  if (cached) return cached;
  const result: Record<string, ThreadPullRequestLink[]> = {};
  for (const [threadId, entry] of Object.entries(row)) {
    const links = threadPullRequestLinks(entry);
    if (links.length) result[threadId] = links;
  }
  recordCache.set(row, result);
  return result;
}

export const linkForPullRequest = (pullRequest: PullRequest, attachedAt = Date.now()): ThreadPullRequestLink =>
  ({ repository: pullRequest.repository, number: pullRequest.number, url: pullRequest.url, attachedAt, snapshot: pullRequest });

/**
 * One change to a thread's list, as a remote viewer asks for it. `legacy` is
 * what viewers from before linked lists send: they only know one link, so a
 * reference replaces the primary link and `null` removes it, leaving the
 * rest of the list alone.
 */
export type ThreadPullRequestChange =
  | { mode: "add"; link: ThreadPullRequestLink }
  | { mode: "remove"; reference: string }
  | { mode: "legacy"; link: ThreadPullRequestLink | null };

export function changeThreadPullRequestLinks(links: readonly ThreadPullRequestLink[], change: ThreadPullRequestChange): ThreadPullRequestLink[] {
  const refreshed = (link: ThreadPullRequestLink) => links.map((entry) => samePullRequestTarget(entry, link) ? { ...link, attachedAt: entry.attachedAt } : entry);
  if (change.mode === "remove") {
    const target = parsePullRequestReference(change.reference, links[0]?.repository);
    return target ? links.filter((entry) => !samePullRequestTarget(entry, target)) : links.slice();
  }
  const { link } = change;
  if (!link) return links.slice(1);
  if (links.some((entry) => samePullRequestTarget(entry, link))) return refreshed(link);
  if (change.mode === "add" || !links.length) return [...links, link];
  return [link, ...links.slice(1)];
}

/* ------------------------------------------------------------------ *
 * Reading the list: stacks, the primary link and what needs attention
 * ------------------------------------------------------------------ */

export const FAILING_CHECK_STATES = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
export const RUNNING_CHECK_STATES = new Set(["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "EXPECTED"]);
/** Only these mean "not going to stop a merge"; anything else is reported as unknown. */
export const PASSING_CHECK_STATES = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

export function countChecks(checks: PullRequest["checks"]) {
  let failing = 0, running = 0, unknown = 0, passed = 0;
  for (const check of checks) {
    const state = (check.state || "").toUpperCase();
    if (FAILING_CHECK_STATES.has(state)) failing += 1;
    else if (RUNNING_CHECK_STATES.has(state)) running += 1;
    else if (PASSING_CHECK_STATES.has(state)) passed += 1;
    else unknown += 1;
  }
  return { failing, running, unknown, passed, total: checks.length };
}

/** Why an open pull request needs someone to act, or null when it does not. */
export function pullRequestAttention(pullRequest: PullRequest): string | null {
  if (pullRequest.state !== "OPEN") return null;
  const failing = countChecks(pullRequest.checks).failing;
  if (failing) return `${failing} check${failing === 1 ? "" : "s"} failing`;
  if ((pullRequest.reviewDecision || "").toUpperCase() === "CHANGES_REQUESTED") return "changes requested";
  if ((pullRequest.mergeable || "").toUpperCase() === "CONFLICTING") return "merge conflicts";
  return null;
}

export type ThreadPullRequestTone = "attention" | "open" | "draft" | "merged" | "closed";
const TONE_RANK: Record<ThreadPullRequestTone, number> = { attention: 0, open: 1, draft: 2, merged: 3, closed: 4 };
export function pullRequestTone(pullRequest: PullRequest): ThreadPullRequestTone {
  if (pullRequest.state === "MERGED") return "merged";
  if (pullRequest.state === "CLOSED") return "closed";
  if (pullRequestAttention(pullRequest)) return "attention";
  return pullRequest.isDraft ? "draft" : "open";
}

export interface ThreadPullRequestLayer {
  pullRequest: PullRequest;
  /** Zero-based, base of the stack first. */
  position: number;
  /** The linked pull request whose branch this one merges into. */
  stackedOn: PullRequest | null;
  /** Linked pull requests that merge into this one's branch. */
  stackedAbove: PullRequest[];
}

/**
 * Base → top. A pull request is stacked on another linked one when its base
 * branch is that one's head branch in the same repository. The relationship
 * is read from GitHub's own branch names every time, so a retarget after a
 * merge is reflected on the next refresh. Unrelated pull requests keep the
 * order they were linked in.
 */
export function threadPullRequestStack(pullRequests: readonly PullRequest[]): ThreadPullRequestLayer[] {
  const below = pullRequests.map((pullRequest) => pullRequest.baseRefName
    ? pullRequests.findIndex((other) => other !== pullRequest && other.headRefName === pullRequest.baseRefName && sameRepository(other.repository, pullRequest.repository))
    : -1);
  const order: number[] = [];
  const visited = new Set<number>();
  const visit = (index: number) => {
    if (visited.has(index)) return;
    visited.add(index);
    order.push(index);
    below.forEach((parent, child) => { if (parent === index) visit(child); });
  };
  // A cycle has no root; its members are placed afterwards in link order.
  below.forEach((parent, index) => { if (parent < 0) visit(index); });
  pullRequests.forEach((_, index) => visit(index));
  return order.map((index, position) => ({
    pullRequest: pullRequests[index],
    position,
    stackedOn: below[index] >= 0 ? pullRequests[below[index]] : null,
    stackedAbove: below.flatMap((parent, child) => parent === index ? [pullRequests[child]] : []),
  }));
}

/** True when at least one linked pull request merges into another linked one. */
export const isPullRequestStack = (pullRequests: readonly PullRequest[]) =>
  threadPullRequestStack(pullRequests).some((layer) => layer.stackedOn);

/**
 * The one a compact chip names: the thread's first link while it is open,
 * otherwise the lowest open layer, otherwise the first link.
 */
export function primaryThreadPullRequest(pullRequests: readonly PullRequest[]): PullRequest | null {
  const first = pullRequests[0];
  if (!first) return null;
  if (first.state === "OPEN") return first;
  return threadPullRequestStack(pullRequests).find((layer) => layer.pullRequest.state === "OPEN")?.pullRequest ?? first;
}

export interface ThreadPullRequestSummary extends Pick<PullRequest, "repository" | "number" | "state" | "isDraft" | "title"> {
  /** How many more are linked besides the one named. */
  more: number;
  /** The most actionable state across every linked pull request. */
  tone: ThreadPullRequestTone;
  /** Which pull request needs attention and why, when one does. */
  attention: string | null;
}

const summaryCache = new WeakMap<readonly unknown[], ThreadPullRequestSummary | null>();
export function summarizeThreadPullRequests(pullRequests: readonly PullRequest[]): ThreadPullRequestSummary | null {
  const cached = summaryCache.get(pullRequests);
  if (cached !== undefined) return cached;
  const primary = primaryThreadPullRequest(pullRequests);
  let summary: ThreadPullRequestSummary | null = null;
  if (primary) {
    let tone: ThreadPullRequestTone = "closed";
    let attention: string | null = null;
    for (const pullRequest of pullRequests) {
      const next = pullRequestTone(pullRequest);
      if (TONE_RANK[next] < TONE_RANK[tone]) tone = next;
      if (!attention && next === "attention") attention = `#${pullRequest.number}: ${pullRequestAttention(pullRequest)}`;
    }
    summary = { repository: primary.repository, number: primary.number, state: primary.state, isDraft: primary.isDraft, title: primary.title, more: pullRequests.length - 1, tone, attention };
  }
  summaryCache.set(pullRequests, summary);
  return summary;
}

const linkSnapshots = new WeakMap<readonly ThreadPullRequestLink[], PullRequest[]>();
export function threadPullRequestSnapshots(links: readonly ThreadPullRequestLink[] | undefined): PullRequest[] {
  if (!links?.length) return [];
  const cached = linkSnapshots.get(links);
  if (cached) return cached;
  const snapshots = links.map((link) => link.snapshot);
  linkSnapshots.set(links, snapshots);
  return snapshots;
}

/** For an inbox card: stable per stored list, so memoised cards do not re-render. */
export const threadPullRequestCardSummary = (links: readonly ThreadPullRequestLink[] | undefined) =>
  links?.length ? summarizeThreadPullRequests(threadPullRequestSnapshots(links)) : null;

/** Other linked pull requests that are still open. */
export const otherOpenPullRequests = (target: PullRequestTarget, pullRequests: readonly PullRequest[]) =>
  pullRequests.filter((pullRequest) => pullRequest.state === "OPEN" && !samePullRequestTarget(pullRequest, target));

/** Archiving belongs to the end of the thread's work: nothing open, something merged. */
export function threadArchiveBlockedReason(pullRequests: readonly PullRequest[]): string | null {
  const open = pullRequests.filter((pullRequest) => pullRequest.state === "OPEN");
  if (open.length) return `${listNumbers(open)} ${open.length === 1 ? "is" : "are"} still open. Archive the thread once every linked pull request is merged or closed.`;
  if (!pullRequests.some((pullRequest) => pullRequest.state === "MERGED")) return "None of this thread's pull requests has been merged.";
  return null;
}

const listNumbers = (pullRequests: readonly PullRequest[]) => {
  const numbers = pullRequests.map((pullRequest) => `#${pullRequest.number}`);
  return numbers.length <= 2 ? numbers.join(" and ") : `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
};

/** What merging `target` does to the rest of the stack, said before the merge. */
export function stackMergeNotes(target: PullRequest, pullRequests: readonly PullRequest[]): string[] {
  const notes: string[] = [];
  const layers = threadPullRequestStack(pullRequests);
  const layer = layers.find((entry) => samePullRequestTarget(entry.pullRequest, target));
  if (!layer) return notes;
  const above = layer.stackedAbove.filter((pullRequest) => pullRequest.state === "OPEN");
  if (above.length) {
    notes.push(`${listNumbers(above)} ${above.length === 1 ? "is" : "are"} stacked on ${target.headRefName}. After this merges, GitHub may retarget ${above.length === 1 ? "it" : "them"} to ${target.baseRefName}, or close ${above.length === 1 ? "it" : "them"} if ${target.headRefName} is deleted. Check ${above.length === 1 ? "it" : "them"} afterwards.`);
  }
  if (layer.stackedOn && layer.stackedOn.state === "OPEN") {
    notes.push(`This is stacked on #${layer.stackedOn.number}, which is still open. Merging it now merges into ${target.baseRefName}, not into ${layer.stackedOn.baseRefName}.`);
  }
  return notes;
}

/** Branches a new pull request can stack on: open linked pull requests other than the current branch's own. */
export function stackBases(pullRequests: readonly PullRequest[], repository: string, branch: string): { number: number; branch: string }[] {
  return threadPullRequestStack(pullRequests)
    .map((layer) => layer.pullRequest)
    .filter((pullRequest) => pullRequest.state === "OPEN" && pullRequest.headRefName && pullRequest.headRefName !== branch && sameRepository(pullRequest.repository, repository))
    .map((pullRequest) => ({ number: pullRequest.number, branch: pullRequest.headRefName }));
}

/* ------------------------------------------------------------------ *
 * A small read API for other features
 * ------------------------------------------------------------------ */

export interface ThreadPullRequestInfo {
  repository: string;
  number: number;
  url: string;
  title: string;
  state: PullRequest["state"];
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  headOid: string;
  reviewDecision: string;
  mergeable: string;
  checks: ReturnType<typeof countChecks>;
  attention: string | null;
  /** Zero-based, base of the stack first. */
  stackPosition: number;
  /** The linked pull request this one merges into, when there is one. */
  stackedOn: number | null;
  primary: boolean;
  attachedAt: number;
  /** When GitHub last reported a change, as last read. */
  updatedAt: string;
}

/**
 * A thread's linked pull requests, base of the stack first, from the last
 * snapshot this device saved. It reads local storage only and never calls
 * GitHub; refresh through the thread's pull request panel for live status.
 */
export function listThreadPullRequests(threadId: string, source: unknown = loadStored<unknown>(THREAD_PULL_REQUESTS_KEY, {})): ThreadPullRequestInfo[] {
  const links = threadPullRequestLinks(record(source)?.[threadId]);
  const snapshots = threadPullRequestSnapshots(links);
  const primary = primaryThreadPullRequest(snapshots);
  return threadPullRequestStack(snapshots).map(({ pullRequest, position, stackedOn }) => ({
    repository: pullRequest.repository,
    number: pullRequest.number,
    url: pullRequest.url,
    title: pullRequest.title,
    state: pullRequest.state,
    isDraft: pullRequest.isDraft,
    headRefName: pullRequest.headRefName,
    baseRefName: pullRequest.baseRefName,
    headOid: pullRequest.headOid,
    reviewDecision: pullRequest.reviewDecision,
    mergeable: pullRequest.mergeable,
    checks: countChecks(pullRequest.checks),
    attention: pullRequestAttention(pullRequest),
    stackPosition: position,
    stackedOn: stackedOn?.number ?? null,
    primary: pullRequest === primary,
    attachedAt: links.find((link) => link.snapshot === pullRequest)?.attachedAt ?? 0,
    updatedAt: pullRequest.updatedAt,
  }));
}

/* ------------------------------------------------------------------ *
 * Thread-addressed access for features that act on a thread that may
 * not be the one on screen (the project control tools)
 * ------------------------------------------------------------------ */

/** One thread and its folders. The caller supplies them from its own state. */
export interface ThreadPullRequestScope {
  threadId: string;
  /** The thread's execution folder: its worktree when isolated. */
  cwd: string;
  projectPath: string;
  /** Used instead of the on-screen thread's checks before a Git or GitHub write. */
  checkMutationAllowed: (cwd: string) => string | null;
}

/**
 * The thread pull request panel's own paths, addressed by thread instead of
 * by the thread on screen: the same refresh, link and create (with its
 * branch and HEAD checks and its push), and the same stored links.
 */
export interface ThreadPullRequestAccess {
  /** The stored record, as `listThreadPullRequests` reads it. */
  stored: () => Record<string, unknown>;
  /** Fresh repository, branch and HEAD for the scope's folder. */
  context: (scope: ThreadPullRequestScope) => Promise<PullRequestContext>;
  /** The panel's forced refresh. Resolves with its error, or null. */
  refresh: (scope: ThreadPullRequestScope) => Promise<string | null>;
  /** Save a fresh snapshot of a pull request that is still linked. */
  remember: (threadId: string, pullRequest: PullRequest) => boolean;
  attach: (scope: ThreadPullRequestScope, target: PullRequestTarget) => Promise<{ pullRequest: PullRequest; alreadyLinked: boolean }>;
  create: (scope: ThreadPullRequestScope, repository: string, input: CreatePullRequestInput) => Promise<CreatePullRequestResult>;
}

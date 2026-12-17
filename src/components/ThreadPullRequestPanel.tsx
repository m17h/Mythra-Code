import { memo, useEffect, useId, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Archive,
  CircleAlert,
  CircleCheck,
  ChevronRight,
  CircleDot,
  Clock,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitBranchPlus,
  GitCommitHorizontal,
  GitFork,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Info,
  Layers,
  Link2,
  RefreshCw,
  Send,
  ShieldCheck,
  TriangleAlert,
  Unlink,
} from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import {
  parsePullRequestReference,
  type PullRequest,
  type PullRequestContext,
  type PullRequestMergeMethod,
  type PullRequestPanelProps,
  type PullRequestCreationDraft,
  type PullRequestTarget,
} from "../lib/pullRequests";
import { emptyPullRequestCreationDraft } from "../lib/pullRequestCreationDrafts";
import {
  FAILING_CHECK_STATES,
  PASSING_CHECK_STATES,
  RUNNING_CHECK_STATES,
  otherOpenPullRequests,
  primaryThreadPullRequest,
  pullRequestKey,
  stackBases,
  stackMergeNotes,
  threadArchiveBlockedReason,
  threadPullRequestStack,
  type ThreadPullRequestLayer,
} from "../lib/threadPullRequests";
import "./thread-pull-requests.css";

const MERGE_METHOD_LABELS: Record<PullRequestMergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

/**
 * The same three labels, said in words that assume nothing.
 *
 * GitHub's names describe the mechanism to people who already know it; these
 * describe the outcome — what ends up on the branch being merged into — to
 * people who do not. Each one names the target branch rather than saying "the
 * base", because that is a word with the same problem.
 */
const MERGE_METHOD_HELP: Record<PullRequestMergeMethod, (base: string) => string> = {
  squash: (base) => `Groups all of this pull request's commits into a single commit on ${base}.`,
  merge: (base) => `Keeps the individual commits as they are, and adds one extra merge commit on ${base} showing where the two branches joined.`,
  rebase: (base) => `Puts the individual commits onto ${base} one after another. They get new commit IDs, and no extra merge commit is added.`,
};

/** One sentence, carried by every bubble: whichever is opened first has to be
 *  the one that explains the word the other two also use. */
const COMMIT_GLOSS = "A commit is one saved change.";

/** Which inline card is expanded. Only one at a time: the dock is narrow, and
 *  two open editors in 265px is how people lose their place. Keeping merge and
 *  "mark ready" on separate keys is also what stops one confirmation from ever
 *  being mistaken for the other. */
type OpenCard = "none" | "create" | "merge" | "ready" | "branch";

/** How many list rows show before "Show all", and the ceiling once expanded. */
const LIST_PREVIEW = 6;
const LIST_CEILING = 200;

/* ------------------------------------------------------------------ *
 * Reading GitHub's vocabulary back out in plain words
 * ------------------------------------------------------------------ */

export function stateOf(pullRequest: Pick<PullRequest, "state" | "isDraft">) {
  if (pullRequest.state === "MERGED") return { key: "merged", label: "Merged", icon: GitMerge };
  if (pullRequest.state === "CLOSED") return { key: "closed", label: "Closed", icon: GitPullRequestClosed };
  if (pullRequest.isDraft) return { key: "draft", label: "Draft", icon: GitPullRequestDraft };
  return { key: "open", label: "Open", icon: GitPullRequest };
}

const FAILING_CHECKS = FAILING_CHECK_STATES;
const RUNNING_CHECKS = RUNNING_CHECK_STATES;
/**
 * Only these three mean "this check is not going to stop a merge". Anything
 * else — including an empty string, a state GitHub adds later, or one we
 * simply failed to read — is reported as unknown. A check whose result we do
 * not understand must never be painted green.
 */
const PASSING_CHECKS = PASSING_CHECK_STATES;

export function summarizeChecks(checks: PullRequest["checks"]) {
  let failing = 0;
  let running = 0;
  let unknown = 0;
  let passed = 0;
  for (const check of checks) {
    const state = (check.state || "").toUpperCase();
    if (FAILING_CHECKS.has(state)) failing += 1;
    else if (RUNNING_CHECKS.has(state)) running += 1;
    else if (PASSING_CHECKS.has(state)) passed += 1;
    else unknown += 1;
  }
  return { failing, running, unknown, passed, total: checks.length };
}

export function checksLine(checks: PullRequest["checks"]): { tone: string; text: string } {
  const { failing, running, unknown, passed, total } = summarizeChecks(checks);
  if (!total) return { tone: "quiet", text: "No checks reported" };
  if (failing) return { tone: "bad", text: `${failing} of ${total} check${total === 1 ? "" : "s"} failing` };
  if (running) return { tone: "wait", text: `${running} of ${total} check${total === 1 ? "" : "s"} still running` };
  if (unknown) return { tone: "wait", text: `${unknown} of ${total} check${total === 1 ? "" : "s"} did not report a result` };
  return { tone: "good", text: `${passed} check${passed === 1 ? "" : "s"} passed` };
}

export function reviewLine(decision: string): { tone: string; text: string } {
  switch ((decision || "").toUpperCase()) {
    case "APPROVED": return { tone: "good", text: "Approved" };
    case "CHANGES_REQUESTED": return { tone: "bad", text: "Changes requested" };
    case "REVIEW_REQUIRED": return { tone: "wait", text: "Review required" };
    default: return { tone: "quiet", text: "No review yet" };
  }
}

/** A branch name turned into a first-draft title the person can edit. */
export function titleFromBranch(branch: string): string {
  const tail = branch.split("/").pop() ?? branch;
  const words = tail.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/**
 * Two kinds of reason a merge cannot go ahead.
 *
 * `hard` means nothing done here will help: closed, conflicted, still a draft,
 * the thread may not change anything, or this GitHub account cannot merge in
 * that repository. Every merge control is disabled.
 *
 * `soft` means GitHub is simply not ready *yet* — checks running, a review
 * outstanding. Merging now is refused; asking GitHub to merge it later is not,
 * where the repository allows that.
 *
 * Note what is deliberately absent: the local checkout. A pull request stays
 * mergeable after its worktree is removed, so a missing local context is never
 * a reason to refuse.
 */
function mergeBlockers(pullRequest: PullRequest, mutationBlockedReason: string | null) {
  const hard: string[] = [];
  const soft: string[] = [];
  if (mutationBlockedReason) hard.push(mutationBlockedReason);
  if (pullRequest.state === "MERGED") hard.push("This pull request is already merged.");
  if (pullRequest.state === "CLOSED") hard.push("This pull request is closed. Reopen it on GitHub to merge it.");
  if (pullRequest.isDraft) hard.push("This pull request is still a draft. Mark it ready for review first.");
  if ((pullRequest.mergeable || "").toUpperCase() === "CONFLICTING") hard.push("This pull request has conflicts with its base branch. Resolve them first.");
  // Permission is read from the pull request's own repository. It is never
  // inferred from whatever repository this folder happens to point at.
  if (pullRequest.viewerCanMerge === false) hard.push(`Your GitHub account cannot merge pull requests in ${pullRequest.repository}.`);
  if (!pullRequest.mergeMethods.length) hard.push(`${pullRequest.repository} allows no merge method Mythra Code can use.`);

  if (!hard.length && !pullRequest.canMerge) {
    const checks = summarizeChecks(pullRequest.checks);
    if (checks.failing) soft.push(`${checks.failing} check${checks.failing === 1 ? " is" : "s are"} failing.`);
    else if (checks.running) soft.push(`${checks.running} check${checks.running === 1 ? " is" : "s are"} still running.`);
    else if (checks.unknown) soft.push(`${checks.unknown} check${checks.unknown === 1 ? " has" : "s have"} not reported a result.`);
    const decision = (pullRequest.reviewDecision || "").toUpperCase();
    if (decision === "CHANGES_REQUESTED") soft.push("A reviewer asked for changes.");
    else if (decision === "REVIEW_REQUIRED") soft.push("A review is still required.");
    if (!soft.length) soft.push("GitHub does not consider this pull request ready to merge yet.");
  }
  return { hard, soft };
}

/* ------------------------------------------------------------------ *
 * Snapshots
 *
 * Both editors pin what they were opened against, and submit that. If the
 * world moves underneath an open form, submission is refused until the
 * refreshed details have actually been looked at — so the revision shown is
 * always the revision sent.
 * ------------------------------------------------------------------ */

export interface CreateSnapshot { repository: string; branch: string; headOid: string }
export interface PullRequestSnapshot { repository: string; number: number; headOid: string }

export const createSnapshotOf = (context: PullRequestContext): CreateSnapshot =>
  ({ repository: context.repository, branch: context.branch, headOid: context.headOid });

export const pullRequestSnapshotOf = (pullRequest: PullRequest): PullRequestSnapshot =>
  ({ repository: pullRequest.repository, number: pullRequest.number, headOid: pullRequest.headOid });

/** What moved, said specifically enough to be worth reading. */
export function createDrift(snapshot: CreateSnapshot, context: PullRequestContext | null): string | null {
  if (!context) return "Mythra Code can no longer read this folder's Git repository.";
  if (context.repository !== snapshot.repository) return `This folder now points at ${context.repository}.`;
  if (context.branch !== snapshot.branch) return `This folder moved from ${snapshot.branch} to ${context.branch}.`;
  if (context.headOid !== snapshot.headOid) return `${context.branch} has new commits since you opened this form.`;
  return null;
}

export function pullRequestDrift(snapshot: PullRequestSnapshot, pullRequest: PullRequest | null, missing = "This pull request is no longer attached to the thread."): string | null {
  if (!pullRequest) return missing;
  if (pullRequest.repository !== snapshot.repository || pullRequest.number !== snapshot.number) {
    return `The attached pull request changed to ${pullRequest.repository} #${pullRequest.number}.`;
  }
  if (pullRequest.headOid !== snapshot.headOid) return "New commits were pushed to this pull request since you opened this.";
  return null;
}

/* ------------------------------------------------------------------ *
 * Checks, by name
 *
 * A count says something is wrong; a name and a log link say what. Failing
 * and unfinished checks are listed first and in full; passing ones fold into
 * a count that expands on request.
 * ------------------------------------------------------------------ */

const CHECK_ROW_LIMIT = 24;

function checkTone(state: string): "bad" | "wait" | "good" | "unknown" {
  const value = (state || "").toUpperCase();
  if (FAILING_CHECKS.has(value)) return "bad";
  if (RUNNING_CHECKS.has(value)) return "wait";
  if (PASSING_CHECKS.has(value)) return "good";
  return "unknown";
}

const CHECK_TONE_LABEL = { bad: "Failing", wait: "Pending", good: "Passed", unknown: "No result" } as const;
const CHECK_ORDER = { bad: 0, wait: 1, unknown: 2, good: 3 } as const;

export function PullRequestChecks({ checks, label = "Checks" }: { checks: PullRequest["checks"]; label?: string }) {
  const [showPassed, setShowPassed] = useState(false);
  const listId = useId();
  if (!checks.length) return null;
  const rows = checks
    .map((check, index) => ({ ...check, tone: checkTone(check.state), index }))
    .sort((left, right) => CHECK_ORDER[left.tone] - CHECK_ORDER[right.tone] || left.index - right.index);
  const attention = rows.filter((row) => row.tone !== "good");
  const passed = rows.length - attention.length;
  const shown = [
    ...attention.slice(0, CHECK_ROW_LIMIT),
    ...(showPassed ? rows.filter((row) => row.tone === "good").slice(0, CHECK_ROW_LIMIT) : []),
  ];
  const hidden = (showPassed ? rows.length : attention.length) - shown.length;
  return (
    <div className="thread-pr-checks">
      {shown.length > 0 && (
        <ul id={listId} aria-label={label}>
          {shown.map((check) => (
            <li key={`${check.index}-${check.name}`} className={check.tone}>
              {check.tone === "bad" ? <CircleAlert size={12} aria-hidden="true" /> : check.tone === "wait" ? <Clock size={12} aria-hidden="true" /> : check.tone === "good" ? <CircleCheck size={12} aria-hidden="true" /> : <CircleDot size={12} aria-hidden="true" />}
              <span className="thread-pr-check-name" title={check.name}>{check.name || "Unnamed check"}</span>
              <span className="thread-pr-check-state">{CHECK_TONE_LABEL[check.tone]}</span>
              {check.url && (
                <button type="button" className="thread-pr-inline-button" onClick={() => { void openUrl(check.url).catch(() => undefined); }} aria-label={`Open ${check.name || "check"} details on GitHub`}>
                  <ExternalLink size={12} aria-hidden="true" /> Log
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && <p className="thread-pr-fineprint">and {hidden} more on GitHub</p>}
      {passed > 0 && (
        <button type="button" className="thread-pr-inline-button" aria-expanded={showPassed} aria-controls={shown.length ? listId : undefined} onClick={() => setShowPassed(!showPassed)}>
          {showPassed ? "Hide passed checks" : `Show ${passed} passed check${passed === 1 ? "" : "s"}`}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Bringing a merged pull request back down to the folder
 *
 * Merging happens entirely on GitHub. Nothing about it changes a single file
 * on this machine, and the panel used to end there — which is exactly where
 * people concluded that "Merge" had also merged their local branch. These
 * props add the missing half as an explicit, guarded action rather than an
 * automatic pull: updating a checkout while an agent is writing in it is not
 * something to do behind anyone's back.
 *
 * Declared here rather than in `src/lib/pullRequests.ts` so the shared props
 * type stays owned by one place; the app passes the same object either way.
 */
export interface ThreadPullRequestPanelProps extends PullRequestPanelProps {
  /** Fast-forward a merged pull request's base branch from GitHub. Refused by
   *  the caller when the folder is dirty, diverged, busy, or checked out elsewhere. */
  onUpdateLocal?: (pullRequest: PullRequest) => Promise<void>;
  updateLocalBusy?: boolean;
  /** Why the update cannot run, or what the last one did. */
  updateLocalNotice?: string;
  /** Merge on GitHub now, then archive the thread. Immediate merges only:
   *  there is no "archive it whenever GitHub gets around to merging". Only
   *  offered for the thread's last open linked pull request. */
  onMergeAndArchive?: (method: PullRequestMergeMethod, target?: PullRequestTarget) => Promise<void>;
  /** Archive the thread on its own — the retry after a merge that landed on
   *  GitHub while the archive did not, and the way to finish a thread whose
   *  pull request was merged somewhere else. */
  onArchiveMergedThread?: () => Promise<void>;
  /** Why this thread cannot be archived right now. */
  archiveBlockedReason?: string | null;
}

/* ------------------------------------------------------------------ */

const NO_PULL_REQUESTS: PullRequest[] = [];
const sameRepository = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

function ThreadPullRequestPanelInner(props: ThreadPullRequestPanelProps) {
  const { context, pullRequest, linked, isolated, busy, loading } = props;
  // Hosts that predate linked lists pass one pull request; read it as a list of one.
  const linkedList = props.pullRequests ?? (linked && pullRequest ? [pullRequest] : NO_PULL_REQUESTS);
  const candidate = props.candidate !== undefined ? props.candidate : (!linked ? pullRequest : null);
  const stack = useMemo(() => threadPullRequestStack(linkedList), [linkedList]);
  const stacked = stack.some((layer) => layer.stackedOn);
  const multiple = linkedList.length > 1;
  const primary = primaryThreadPullRequest(linkedList);
  const [card, setCard] = useState<OpenCard>("none");
  /** Which linked pull request the open merge or ready confirmation is about. */
  const [cardTarget, setCardTarget] = useState("");
  const [attachOpen, setAttachOpen] = useState(false);
  const [updateTarget, setUpdateTarget] = useState("");
  const [reference, setReference] = useState("");
  const [branchName, setBranchName] = useState("");
  const [creationDraft, setCreationDraft] = useState(emptyPullRequestCreationDraft);
  const [creationScope, setCreationScope] = useState("");
  const { title, titleSource, body, base, draft, commitAll, commitMessage } = creationDraft;
  const [createSnapshot, setCreateSnapshot] = useState<CreateSnapshot | null>(null);
  const [actionSnapshot, setActionSnapshot] = useState<PullRequestSnapshot | null>(null);
  const [method, setMethod] = useState<PullRequestMergeMethod | null>(null);
  const [auto, setAuto] = useState(false);
  // Never remembered between openings. Archiving a thread is a decision about
  // this merge, made now, on purpose — not a preference that quietly persists.
  const [archive, setArchive] = useState(false);
  const [pending, setPending] = useState<OpenCard | "attach" | "none">("none");

  // Switching threads must not carry one thread's half-written pull request
  // into the next one.
  const threadId = props.threadId;
  useEffect(() => {
    setCard("none");
    setCardTarget("");
    setAttachOpen(false);
    setUpdateTarget("");
    setReference("");
    setCreationDraft(emptyPullRequestCreationDraft());
    setCreationScope("");
    setCreateSnapshot(null);
    setActionSnapshot(null);
    setAuto(false);
    setArchive(false);
  }, [threadId]);

  // And not between pull requests either. A tick made against #123 must not
  // survive into #456 being attached in its place — the drift notice refuses
  // the merge, but the choice itself has to go with the pull request it was
  // made about.
  const attachedKey = linkedList.map(pullRequestKey).join(",");
  useEffect(() => { setArchive(false); }, [attachedKey, cardTarget]);

  const actionTarget = linkedList.find((entry) => pullRequestKey(entry) === cardTarget) ?? null;
  // Merge methods come from the pull request's own repository. There is no
  // fallback to the local context's methods: a different repository's rules
  // are not this pull request's rules.
  const methods = actionTarget?.mergeMethods ?? [];
  const chosenMethod = method && methods.includes(method) ? method : (methods.includes("squash") ? "squash" : methods[0] ?? null);

  const onDefaultBranch = !!context && context.branch === context.defaultBranch;
  // The current branch already has its linked pull request: the next one in a
  // stack needs a branch of its own.
  const branchPullRequest = context
    ? linkedList.find((entry) => entry.state === "OPEN" && entry.headRefName === context.branch && sameRepository(entry.repository, context.repository)) ?? null
    : null;
  const blocked = props.mutationBlockedReason;
  // Attaching and detaching only write this thread's own metadata: no Git
  // write, no GitHub write. They stay available in read-only mode and while a
  // turn is running. Only a competing in-flight operation holds them back.
  const canAttach = !busy;
  const canChange = !blocked && !busy;
  const archiveReady = threadArchiveBlockedReason(linkedList) === null;
  // One "Archive thread" for the whole thread, on the top-most merged layer.
  const archiveSpot = archiveReady ? [...stack].reverse().find((layer) => layer.pullRequest.state === "MERGED") : undefined;
  const firstMerged = stack.find((layer) => layer.pullRequest.state === "MERGED");
  const noticeSpot = updateTarget && linkedList.some((entry) => pullRequestKey(entry) === updateTarget)
    ? updateTarget : firstMerged ? pullRequestKey(firstMerged.pullRequest) : "";

  const draftScopeOf = (current: PullRequestContext) => `${props.creationDraftScope ?? props.threadId ?? ""}\0${JSON.stringify([current.repository.toLowerCase(), current.branch, current.headOid])}`;
  function rememberCreationDraft(scope: string, value: PullRequestCreationDraft) {
    props.creationDraftStore?.write(scope, value);
    setCreationDraft(value);
    setCreationScope(scope);
  }
  function patchCreationDraft(patch: Partial<PullRequestCreationDraft>) {
    rememberCreationDraft(creationScope, { ...creationDraft, ...patch });
  }

  async function run(kind: OpenCard | "attach", action: () => Promise<void>) {
    const submittedDraft = kind === "create" ? props.creationDraftStore?.read(creationScope) : undefined;
    setPending(kind);
    try {
      await action();
      // Only a success closes the editor. A rejection leaves every field the
      // person typed exactly where it was, next to the error the hook reports.
      setCard("none");
      if (kind === "attach") { setReference(""); setAttachOpen(false); }
      // A later editor may have been mounted while this request was pending.
      // Clear only the submitted draft, never text typed after navigation.
      if (kind === "create") {
        if (submittedDraft && props.creationDraftStore?.read(creationScope) === submittedDraft) props.creationDraftStore.clear(creationScope);
        setCreationDraft(emptyPullRequestCreationDraft());
        setCreationScope("");
      }
    } catch {
      /* The parent hook owns error reporting; the card stays open. */
    } finally {
      setPending("none");
    }
  }

  function openCreate() {
    if (card === "create" || !context) { setCard("none"); return; }
    const scope = draftScopeOf(context);
    const saved = props.creationDraftStore?.read(scope)
      ?? (creationScope === scope ? creationDraft : emptyPullRequestCreationDraft());
    const next = { ...saved };
    const firstCommit = context.commits?.[0]?.trim();
    if (!next.title) {
      // Straight from the branch or the first commit subject the person wrote.
      // Nothing here is generated, and the form says which one it used.
      if (firstCommit) { next.title = firstCommit; next.titleSource = "commit"; }
      else { next.title = titleFromBranch(context.branch); next.titleSource = "branch"; }
    }
    if (!next.base) next.base = context.defaultBranch;
    rememberCreationDraft(scope, next);
    setCreateSnapshot(createSnapshotOf(context));
    setCard("create");
  }

  function openPullRequestCard(next: "merge" | "ready", target: PullRequest) {
    const key = pullRequestKey(target);
    if (card === next && cardTarget === key) { setCard("none"); return; }
    setActionSnapshot(pullRequestSnapshotOf(target));
    setCardTarget(key);
    // Archiving is re-chosen every time this opens; auto merge keeps whatever
    // it had, exactly as it did before archiving existed.
    if (next === "merge") setArchive(false);
    setCard(next);
  }

  const openOnGitHub = (url: string) => { void openUrl(url).catch(() => undefined); };

  /* ---------------- states where there is nothing to act on --------------- */

  if (!props.threadId) {
    return (
      <section className="thread-pr" aria-label="Pull request">
        <div className="thread-pr-empty">
          <GitPullRequest size={20} aria-hidden="true" />
          <strong>Start a thread to work on a pull request</strong>
          <span>Open or create a thread in this project, then attach an existing pull request or open a new one from here.</span>
        </div>
      </section>
    );
  }

  const headState = primary ? stateOf(primary) : null;
  const linkedLabel = multiple
    ? `${linkedList.length} pull requests linked${stacked ? " · stacked" : ""}`
    : "Attached to this thread";

  function renderLinked(layer: ThreadPullRequestLayer) {
    const linkedPullRequest = layer.pullRequest;
    const key = pullRequestKey(linkedPullRequest);
    const state = stateOf(linkedPullRequest);
    const checks = checksLine(linkedPullRequest.checks);
    const review = reviewLine(linkedPullRequest.reviewDecision);
    // With several links only one can match the folder's branch; the rest
    // would all repeat the same warning, so they get a tag instead.
    const headElsewhere = !multiple && !!(context && linkedPullRequest.headRefName !== context.branch);
    const onThisBranch = multiple && !!context && linkedPullRequest.headRefName === context.branch && sameRepository(linkedPullRequest.repository, context.repository);
    const canMarkReady = !!(props.onReady && linkedPullRequest.isDraft && linkedPullRequest.state === "OPEN");
    const otherOpen = otherOpenPullRequests(linkedPullRequest, linkedList);
    const archiveHere = !!props.onArchiveMergedThread && archiveSpot?.pullRequest === linkedPullRequest;
    const targeted = cardTarget === key;
    const lastOpenReason = otherOpen.length
      ? `Available when this is the thread's last open pull request. ${otherOpen.map((entry) => `#${entry.number}`).join(", ")} ${otherOpen.length === 1 ? "is" : "are"} still open.`
      : null;

    return (
      <article key={key} className={`thread-pr-card ${state.key}`} aria-label={`Pull request #${linkedPullRequest.number}`}>
        <div className="thread-pr-card-head">
          <span className={`thread-pr-state ${state.key}`}><state.icon size={12} aria-hidden="true" />{state.label}</span>
          <span className="thread-pr-number">#{linkedPullRequest.number}</span>
        </div>
        {(stacked || onThisBranch) && (
          <p className="thread-pr-layer">
            {stacked && <span><Layers size={12} aria-hidden="true" />Layer {layer.position + 1} of {stack.length}{layer.stackedOn ? ` · on #${layer.stackedOn.number}` : " · base"}</span>}
            {onThisBranch && <span className="thread-pr-fact quiet">This folder's branch</span>}
          </p>
        )}
        <h4 className="thread-pr-title" title={linkedPullRequest.title}>{linkedPullRequest.title || "Untitled pull request"}</h4>
        <p className="thread-pr-refs" title={`${linkedPullRequest.headRefName} into ${linkedPullRequest.baseRefName}`}>
          <GitBranch size={12} aria-hidden="true" />
          <span>{linkedPullRequest.headRefName}</span>
          <span aria-hidden="true">→</span>
          <span>{linkedPullRequest.baseRefName}</span>
        </p>
        <dl className="thread-pr-signals">
          <div className={`thread-pr-signal ${checks.tone}`}>
            {checks.tone === "good" ? <CircleCheck size={12} aria-hidden="true" /> : checks.tone === "bad" ? <CircleAlert size={12} aria-hidden="true" /> : checks.tone === "wait" ? <Clock size={12} aria-hidden="true" /> : <CircleDot size={12} aria-hidden="true" />}
            <dt>Checks</dt><dd>{checks.text}</dd>
          </div>
          <div className={`thread-pr-signal ${review.tone}`}>
            {review.tone === "good" ? <CircleCheck size={12} aria-hidden="true" /> : review.tone === "bad" ? <CircleAlert size={12} aria-hidden="true" /> : <CircleDot size={12} aria-hidden="true" />}
            <dt>Review</dt><dd>{review.text}</dd>
          </div>
        </dl>
        <PullRequestChecks checks={linkedPullRequest.checks} label={`Checks for #${linkedPullRequest.number}`} />

        {headElsewhere && (
          <div className="thread-pr-note" role="status">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>This pull request is on <strong>{linkedPullRequest.headRefName}</strong>, and this folder is on <strong>{context?.branch}</strong>. Everything below acts on the pull request, not on your current branch.</span>
          </div>
        )}

        {/* The merge happened on GitHub. Saying so, and saying what did not
            happen here, is the whole difference between a finished task and
            an hour spent wondering why the local branch looks unchanged. */}
        {linkedPullRequest.state === "MERGED" && (
          <div className="thread-pr-note" role="status">
            <GitMerge size={14} aria-hidden="true" />
            <span>
              Merged into <strong>{linkedPullRequest.baseRefName}</strong> on GitHub.
              {context
                ? <> Your files here have not changed — this folder is still on <strong>{context.branch}</strong>.</>
                : " Nothing in this folder was changed."}
              {props.onUpdateLocal ? " Bring the merged work down when you are ready." : ""}
            </span>
            {props.onUpdateLocal && (
              <button
                type="button"
                className="thread-pr-inline-button"
                onClick={() => { setUpdateTarget(key); void props.onUpdateLocal?.(linkedPullRequest).catch(() => undefined); }}
                disabled={busy || props.updateLocalBusy || !!blocked}
                aria-busy={props.updateLocalBusy && updateTarget === key}
                title={blocked ?? `Check out ${linkedPullRequest.baseRefName} and fast-forward it from GitHub. Refused if this folder has uncommitted changes or has moved on.`}
              >
                {props.updateLocalBusy && updateTarget === key
                  ? <><PixelWorkingMark size="sm" /> Updating…</>
                  : `Update local ${linkedPullRequest.baseRefName}`}
              </button>
            )}
            {/* The retry, and the ordinary finish. A merge that GitHub
                accepted is not undone by an archive that failed afterwards,
                so the thread is left merged and the archive is offered again
                here — which is also the only route for a pull request that
                was merged on the website. With several links it waits until
                none of them is still open. */}
            {archiveHere && (
              <button
                type="button"
                className="thread-pr-inline-button"
                onClick={() => { void props.onArchiveMergedThread?.().catch(() => undefined); }}
                disabled={busy || !!blocked || !!props.archiveBlockedReason}
                title={props.archiveBlockedReason ?? blocked ?? "Move this thread to Archived. You can restore it from there, and its folder is left exactly as it is."}
              >
                <Archive size={12} aria-hidden="true" /> Archive thread
              </button>
            )}
          </div>
        )}
        {archiveHere && props.archiveBlockedReason && (
          <p className="thread-pr-fineprint">{props.archiveBlockedReason}</p>
        )}
        {linkedPullRequest.state === "MERGED" && noticeSpot === key && props.updateLocalNotice && (
          <p className="thread-pr-fineprint">{props.updateLocalNotice}</p>
        )}

        <div className="thread-pr-actions">
          <button type="button" onClick={() => openOnGitHub(linkedPullRequest.url)} title={`Open ${linkedPullRequest.repository} #${linkedPullRequest.number} in your browser, including its review comments`}>
            <ExternalLink size={14} aria-hidden="true" /> Open on GitHub
          </button>
          {canMarkReady && (
            <button
              type="button"
              className="primary"
              onClick={() => openPullRequestCard("ready", linkedPullRequest)}
              aria-expanded={card === "ready" && targeted}
              disabled={busy}
            >
              <Send size={14} aria-hidden="true" /> Mark ready…
            </button>
          )}
          {linkedPullRequest.state === "OPEN" && (
            <button
              type="button"
              className={canMarkReady ? "" : "primary"}
              onClick={() => openPullRequestCard("merge", linkedPullRequest)}
              aria-expanded={card === "merge" && targeted}
              disabled={busy}
              title={`Merge #${linkedPullRequest.number} on GitHub. Your files here do not change.${props.onMergeAndArchive && !otherOpen.length ? " You can archive this thread in the same step." : ""}`}
            >
              {/* Named for where it happens. The worktree panel has a merge
                  of its own that changes local files, and one bare "Merge"
                  in each place is how the two got confused. */}
              <GitMerge size={14} aria-hidden="true" /> Merge on GitHub…
            </button>
          )}
          <button type="button" onClick={() => props.onDetach(linkedPullRequest)} disabled={!canAttach} title="Removes the link from this thread only. Nothing is closed or changed on GitHub.">
            <Unlink size={14} aria-hidden="true" /> Remove from thread
          </button>
        </div>

        {card === "ready" && targeted && actionSnapshot && (
          <ReadyConfirmation
            pullRequest={linkedPullRequest}
            drift={pullRequestDrift(actionSnapshot, linkedPullRequest)}
            busy={busy || pending === "ready"}
            mutationBlockedReason={blocked}
            onReview={() => setActionSnapshot(pullRequestSnapshotOf(linkedPullRequest))}
            onCancel={() => setCard("none")}
            onConfirm={() => { const ready = props.onReady; if (ready) void run("ready", () => ready(linkedPullRequest)); }}
          />
        )}

        {card === "merge" && targeted && actionSnapshot && (
          <MergeConfirmation
            pullRequest={linkedPullRequest}
            localBranch={context?.branch}
            methods={methods}
            method={chosenMethod}
            onMethod={setMethod}
            auto={auto}
            onAuto={(next) => { setAuto(next); if (next) setArchive(false); }}
            archiveOffered={!!props.onMergeAndArchive}
            archive={archive}
            onArchive={(next) => { setArchive(next); if (next) setAuto(false); }}
            archiveBlockedReason={props.archiveBlockedReason ?? lastOpenReason}
            stackNotes={stackMergeNotes(linkedPullRequest, linkedList)}
            drift={pullRequestDrift(actionSnapshot, linkedPullRequest)}
            busy={busy || pending === "merge"}
            loading={loading}
            mutationBlockedReason={blocked}
            onRefresh={props.onRefresh}
            // The pull request moved. Both add-ons go back to off: they were
            // chosen about a revision that is no longer the one on screen.
            onReview={() => { setActionSnapshot(pullRequestSnapshotOf(linkedPullRequest)); setAuto(false); setArchive(false); }}
            onCancel={() => setCard("none")}
            onConfirm={() => {
              if (!chosenMethod) return;
              const mergeAndArchive = props.onMergeAndArchive;
              if (archive && mergeAndArchive && !lastOpenReason) void run("merge", () => mergeAndArchive(chosenMethod, linkedPullRequest));
              else void run("merge", () => props.onMerge(chosenMethod, auto, linkedPullRequest));
            }}
          />
        )}
      </article>
    );
  }

  return (
    <section className="thread-pr" aria-label={multiple ? "Pull requests" : "Pull request"}>
      <header className="thread-pr-head">
        <span className="thread-pr-head-icon">{headState ? <headState.icon size={16} aria-hidden="true" /> : <GitPullRequest size={16} aria-hidden="true" />}</span>
        <div>
          <strong>{multiple ? "Pull requests" : "Pull request"}</strong>
          {/* The repository is already the first context chip below. It is
              only repeated here when there are no chips to carry it. */}
          <small>{linked && primary
            ? (context ? linkedLabel : `${linkedLabel} · ${primary.repository}`)
            : loading ? "Checking pull request status…" : context ? "No pull request yet" : "This thread has no pull request yet"}</small>
        </div>
        <button
          type="button"
          className="icon-button tiny"
          onClick={props.onRefresh}
          disabled={loading}
          aria-busy={loading}
          title="Check GitHub for the latest status"
          aria-label="Refresh pull request status"
        >
          {loading ? <PixelWorkingMark size="md" /> : <RefreshCw size={14} />}
        </button>
      </header>

      {/* Context first: which repository, which branch, and whether the files
          being changed are this thread's alone. */}
      {context ? (
        <div className="thread-pr-context">
          <span className="thread-pr-fact" title={context.repository}><GitFork size={12} aria-hidden="true" />{context.repository}</span>
          <span className="thread-pr-fact" title={`Current branch: ${context.branch}`}><GitBranch size={12} aria-hidden="true" />{context.branch}</span>
          <span className={`thread-pr-fact ${isolated ? "isolated" : "quiet"}`}>{isolated ? "Isolated worktree" : "Shared folder"}</span>
          {context.dirty && <span className="thread-pr-fact warn">Uncommitted changes</span>}
          {/* One fact, not two, and it names its baseline. Six equal pills in a
              265px dock wrapped to three rows of things that mostly were not
              warnings; the warnings above are what deserve that weight. */}
          {(context.ahead > 0 || context.behind > 0) && (
            <span className="thread-pr-fact quiet" title={`Last known, compared with ${context.defaultBranch}`}>
              {[
                context.ahead > 0 ? `${context.ahead} ahead` : null,
                context.behind > 0 ? `${context.behind} behind` : null,
              ].filter(Boolean).join(" · ")} of {context.defaultBranch}
            </span>
          )}
        </div>
      ) : loading ? (
        <div className="thread-pr-note" role="status">
          <PixelWorkingMark size="md" />
          <span>Checking this checkout and GitHub pull request status…</span>
        </div>
      ) : (
        <div className="thread-pr-note" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            Mythra Code cannot read this folder's Git repository. Creating a pull request or a branch needs it.
            {linked ? " An attached pull request still works — it lives on GitHub, not in this folder." : " Refresh once it is readable, or connect GitHub in Settings."}
          </span>
        </div>
      )}

      {props.error && (
        <div className="thread-pr-note bad" role="alert">
          <CircleAlert size={14} aria-hidden="true" />
          <span>{props.error}</span>
          <button type="button" className="thread-pr-inline-button" onClick={props.onRefresh} disabled={loading}>Try again</button>
        </div>
      )}
      {props.notice && !props.error && (
        <div className="thread-pr-note good" role="status" aria-live="polite">
          <CircleCheck size={14} aria-hidden="true" />
          <span>{props.notice}</span>
        </div>
      )}
      {blocked && (
        <div className="thread-pr-note" role="status">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>{blocked} Attaching and removing a pull request still work.</span>
        </div>
      )}

      {/* --------------------------- attached ---------------------------- */}

      {/* The order, said once, before the cards that follow it. */}
      {stacked && (
        <p className="thread-pr-stack-line" aria-label="Stack order, base first">
          <Layers size={12} aria-hidden="true" />
          <span>{stack[0].pullRequest.baseRefName}</span>
          {stack.map((layer) => (
            <span key={pullRequestKey(layer.pullRequest)}>
              {/* An unrelated pull request in between starts a new run, not a layer. */}
              <span aria-hidden="true">{layer.stackedOn || layer.position === 0 ? "→" : "·"}</span> #{layer.pullRequest.number}
            </span>
          ))}
        </p>
      )}

      {linked && stack.map(renderLinked)}

      {linked && !linkedList.length && (
        <div className="thread-pr-note bad" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span>This thread has a pull request attached, but its status could not be loaded.</span>
          <button type="button" className="thread-pr-inline-button" onClick={props.onRefresh} disabled={loading}>Refresh</button>
          <button type="button" className="thread-pr-inline-button" onClick={() => props.onDetach()} disabled={!canAttach}>Remove from thread</button>
        </div>
      )}

      {/* ------------------- found, attach and create -------------------- */}

      {candidate && (
        <article className="thread-pr-card candidate">
          <div className="thread-pr-card-head">
            <span className="thread-pr-state found"><GitPullRequest size={12} aria-hidden="true" /> Found on this branch</span>
            <span className="thread-pr-number">#{candidate.number}</span>
          </div>
          <h4 className="thread-pr-title" title={candidate.title}>{candidate.title || "Untitled pull request"}</h4>
          <p className="thread-pr-refs" title={candidate.repository}><GitFork size={12} aria-hidden="true" /><span>{candidate.repository}</span></p>
          <p className="thread-pr-refs"><GitBranch size={12} aria-hidden="true" /><span>{candidate.headRefName}</span><span aria-hidden="true">→</span><span>{candidate.baseRefName}</span></p>
          <p className="thread-pr-fineprint">Found for the current branch. Not attached until you attach it.</p>
          <div className="thread-pr-actions">
            <button
              type="button"
              className="primary"
              // The full URL, never a bare number: a candidate can live in
              // a different repository than this folder points at, and a
              // bare "#123" would be read against the wrong one.
              onClick={() => void run("attach", () => props.onAttach(candidate.url || String(candidate.number)))}
              disabled={!canAttach || pending === "attach"}
              aria-busy={pending === "attach"}
              title={`Attach ${candidate.repository} #${candidate.number} to this thread`}
            >
              {pending === "attach" ? <PixelWorkingMark size="md" /> : <Link2 size={14} aria-hidden="true" />} {linked ? "Link to this thread too" : "Attach to this thread"}
            </button>
            <button type="button" onClick={() => openOnGitHub(candidate.url)}><ExternalLink size={14} aria-hidden="true" /> Open on GitHub</button>
          </div>
        </article>
      )}

      {card !== "create" && (!linked || attachOpen) && <AttachByReference
        label={linked ? "Link another pull request" : "Attach an existing pull request"}
        repository={context?.repository ?? primary?.repository ?? candidate?.repository}
        value={reference}
        onChange={setReference}
        busy={pending === "attach"}
        disabled={!canAttach}
        onAttach={(value) => void run("attach", () => props.onAttach(value))}
        onCancel={linked ? () => { setAttachOpen(false); setReference(""); } : undefined}
      />}
      {card !== "create" && linked && !attachOpen && (
        <button type="button" className="thread-pr-wide-button" onClick={() => setAttachOpen(true)} disabled={!canAttach}>
          <Link2 size={14} aria-hidden="true" /> Link another pull request
        </button>
      )}

      {/* Creating a pull request needs a branch of its own. On the default
          branch, or on a branch whose pull request is already linked, we
          offer the way out instead of a form that cannot work. */}
      {context && (onDefaultBranch || branchPullRequest) ? (
        <div className="thread-pr-slot">
          <div className="thread-pr-slot-head">
            {branchPullRequest ? <Layers size={14} aria-hidden="true" /> : <GitBranchPlus size={14} aria-hidden="true" />}
            <div>
              <strong>{branchPullRequest ? `Stack on #${branchPullRequest.number}` : `This folder is on ${context.defaultBranch}`}</strong>
              <small>{branchPullRequest
                ? `${context.branch} already has #${branchPullRequest.number}. To stack another pull request on it, start a new branch from here, then create it with Stack on #${branchPullRequest.number}.`
                : "A pull request needs its own branch."}{" "}{isolated ? "This thread runs in an isolated worktree — pick or create one there." : "Create one here and this folder switches to it."}</small>
            </div>
          </div>
          {isolated ? (
            <button type="button" className="thread-pr-wide-button" onClick={props.onOpenWorktrees}>
              <GitFork size={14} aria-hidden="true" /> Open worktrees
            </button>
          ) : (
            <div className="thread-pr-row">
              <input
                value={branchName}
                onChange={(event) => setBranchName(event.target.value)}
                placeholder="feature/short-description"
                aria-label="New branch name"
                spellCheck={false}
              />
              <button
                type="button"
                className="thread-pr-wide-button"
                onClick={() => void run("branch", () => props.onCreateBranch(branchName.trim()))}
                disabled={!canChange || !branchName.trim() || pending === "branch"}
                aria-busy={pending === "branch"}
                title={blocked ?? "Create this branch and switch the folder to it"}
              >
                {pending === "branch" ? <PixelWorkingMark size="md" /> : <GitBranchPlus size={14} aria-hidden="true" />} Create branch
              </button>
            </div>
          )}
          {!isolated && <p className="thread-pr-fineprint">Every thread using this folder moves to the new branch too.</p>}
        </div>
      ) : context ? (
        <div className="thread-pr-slot">
          {/* Once the editor is open it is the heading. Leaving the button
              above it gave the form two titles and two apparent primary
              actions, one of which only closed it again. */}
          {card !== "create" && (
            <button
              type="button"
              // One primary per surface: a pull request already found for
              // this branch (or linked) keeps Attach as the main action.
              className={`thread-pr-wide-button${candidate || linked ? "" : " primary"}`}
              onClick={openCreate}
              aria-expanded={false}
              disabled={busy}
            >
              <GitPullRequest size={14} aria-hidden="true" /> {linked ? "Create another pull request" : "Create a pull request"}
            </button>
          )}

          {card === "create" && createSnapshot && (
            <CreateEditor
              context={context}
              snapshot={createSnapshot}
              drift={createDrift(createSnapshot, context)}
              isolated={isolated}
              title={title}
              titleSource={titleSource}
              onTitle={(value) => patchCreationDraft({ title: value, titleSource: null })}
              body={body} onBody={(value) => patchCreationDraft({ body: value })}
              base={base} onBase={(value) => patchCreationDraft({ base: value })}
              stackBases={stackBases(linkedList, createSnapshot.repository, createSnapshot.branch)}
              draft={draft} onDraft={(value) => patchCreationDraft({ draft: value })}
              commitAll={commitAll} onCommitAll={(value) => patchCreationDraft({ commitAll: value })}
              commitMessage={commitMessage} onCommitMessage={(value) => patchCreationDraft({ commitMessage: value })}
              busy={busy || pending === "create"}
              loading={loading}
              disabled={!canChange}
              disabledReason={blocked}
              onRefresh={props.onRefresh}
              onReview={() => {
                rememberCreationDraft(draftScopeOf(context), creationDraft);
                setCreateSnapshot(createSnapshotOf(context));
              }}
              onCancel={() => setCard("none")}
              onSubmit={() => void run("create", () => props.onCreate({
                // Head and expected revision come from the pinned
                // snapshot, not from whatever context says at this instant.
                head: createSnapshot.branch,
                base: base.trim(),
                title: title.trim(),
                body,
                draft,
                // Never inferred: the box is off unless the person ticked
                // it, and it cannot even be shown on a clean folder.
                commitAll: context.dirty && commitAll,
                commitMessage: context.dirty && commitAll ? (commitMessage.trim() || undefined) : undefined,
                expectedHeadOid: createSnapshot.headOid,
              }))}
            />
          )}
        </div>
      ) : null}

      {!context && !linked && (
        <div className="thread-pr-slot">
          <button type="button" className="thread-pr-wide-button" onClick={props.onOpenGitHubSettings}>
            <ShieldCheck size={14} aria-hidden="true" /> Open GitHub settings
          </button>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * A bounded, expandable list
 * ------------------------------------------------------------------ */

function BoundedList({ id, icon: Icon, label, items, count }: {
  id: string;
  icon: typeof FileDiff;
  label: string;
  items: string[];
  count: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items.slice(0, LIST_CEILING) : items.slice(0, LIST_PREVIEW);
  const hidden = count - shown.length;

  return (
    <div className="thread-pr-review-group">
      <p className="thread-pr-review-label" id={id}><Icon size={11} aria-hidden="true" /> {label} <b>{count}</b></p>
      {items.length > 0 && (
        <ul className="thread-pr-review-list" aria-labelledby={id}>
          {shown.map((item, index) => <li key={`${item}-${index}`} title={item}>{item}</li>)}
        </ul>
      )}
      {hidden > 0 && (
        expanded || items.length <= LIST_PREVIEW
          // Past the ceiling there is nothing useful left to render into a
          // 265px column, so the remainder is counted rather than listed.
          ? <p className="thread-pr-fineprint">and {hidden} more</p>
          : <button type="button" className="thread-pr-inline-button" onClick={() => setExpanded(true)}>Show all {count}</button>
      )}
    </div>
  );
}

/**
 * What a commit-and-push would actually sweep up.
 *
 * The counts are the part everyone needs, so they are always on screen; the
 * paths and commit subjects are detail for the people who want them, and
 * listing them is a lot of a 265px column to spend by default.
 */
function ChangeReview({ context }: { context: PullRequestContext }) {
  const [open, setOpen] = useState(false);
  const files = context.changedFiles ?? [];
  const fileCount = context.changedFileCount ?? files.length;
  const commits = context.commits ?? [];
  if (!fileCount && !commits.length) return null;

  const summary = [
    fileCount > 0 ? `${fileCount} uncommitted file${fileCount === 1 ? "" : "s"}` : null,
    commits.length > 0 ? `${commits.length} commit${commits.length === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="thread-pr-review">
      <button type="button" className="thread-pr-review-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight size={12} aria-hidden="true" />
        <span>{summary}</span>
      </button>
      {open && (
        <div className="thread-pr-review-body">
          {fileCount > 0 && <BoundedList id="thread-pr-files" icon={FileDiff} label="Uncommitted files" items={files} count={fileCount} />}
          {commits.length > 0 && <BoundedList id="thread-pr-commits" icon={GitCommitHorizontal} label="Commits on this branch" items={commits} count={commits.length} />}
        </div>
      )}
    </div>
  );
}

/** A form that was opened against a world that has since moved. */
function DriftNotice({ drift, onReview, onRefresh, loading, reviewLabel }: {
  drift: string;
  onReview: () => void;
  onRefresh?: () => void;
  loading?: boolean;
  reviewLabel: string;
}) {
  return (
    <div className="thread-pr-note bad" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{drift} Nothing was sent, and what you typed is kept.</span>
      {onRefresh && <button type="button" className="thread-pr-inline-button" onClick={onRefresh} disabled={loading}>Refresh</button>}
      <button type="button" className="thread-pr-inline-button" onClick={onReview}>{reviewLabel}</button>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Attach by number or link
 * ------------------------------------------------------------------ */

function AttachByReference({ label, repository, value, onChange, busy, disabled, onAttach, onCancel }: {
  label: string;
  repository?: string;
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  disabled: boolean;
  onAttach: (value: string) => void;
  /** Offered when this form was opened on purpose, beside links that already exist. */
  onCancel?: () => void;
}) {
  const trimmed = value.trim();
  const parsed = trimmed ? parsePullRequestReference(trimmed, repository) : null;
  const unreadable = trimmed.length > 0 && !parsed;

  return (
    <form
      className="thread-pr-slot"
      onSubmit={(event) => { event.preventDefault(); if (parsed) onAttach(trimmed); }}
    >
      <label className="thread-pr-field-label" htmlFor="thread-pr-reference">{label}</label>
      {/* The field and its button share one row: Attach is not a second
          full-width call to action under Create (06 A.9). */}
      <div className="thread-pr-attach-row">
        <input
          id="thread-pr-reference"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="#123 or a pull request link"
          aria-invalid={unreadable}
          spellCheck={false}
        />
        <button
          type="submit"
          className="thread-pr-attach-button"
          disabled={disabled || !parsed || busy}
          aria-busy={busy}
          title={!parsed ? "Enter a pull request number or link first" : "Link this pull request to the thread."}
        >
          {busy ? <PixelWorkingMark size="sm" /> : <Link2 size={14} aria-hidden="true" />} Attach
        </button>
      </div>
      {unreadable && <p className="thread-pr-fineprint bad" role="alert">Enter a pull request number like #123, or a full link to one.</p>}
      {parsed && <p className="thread-pr-fineprint">Attaches {parsed.repository} #{parsed.number} to this thread.</p>}
      {onCancel && <button type="button" className="thread-pr-inline-button" onClick={onCancel} disabled={busy}>Cancel</button>}
    </form>
  );
}

/* ------------------------------------------------------------------ *
 * Create
 * ------------------------------------------------------------------ */

export function CreateEditor(props: {
  context: PullRequestContext;
  snapshot: CreateSnapshot;
  drift: string | null;
  isolated: boolean;
  title: string; titleSource: "commit" | "branch" | null; onTitle: (value: string) => void;
  body: string; onBody: (value: string) => void;
  base: string; onBase: (value: string) => void;
  /** Open linked pull requests this one can stack on, base of the stack first. */
  stackBases?: { number: number; branch: string }[];
  draft: boolean; onDraft: (value: boolean) => void;
  commitAll: boolean; onCommitAll: (value: boolean) => void;
  commitMessage: string; onCommitMessage: (value: string) => void;
  busy: boolean;
  loading: boolean;
  disabled: boolean;
  disabledReason: string | null;
  onRefresh: () => void;
  onReview: () => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { context, snapshot, drift, isolated, commitAll, busy, disabled } = props;
  const willCommit = context.dirty && commitAll;
  const base = props.base.trim();
  // The backend validates for real; this only stops an obviously impossible
  // submission from making the round trip.
  const baseProblem = !base
    ? "Choose a branch to merge into."
    : base === snapshot.branch
      ? "A pull request cannot merge a branch into itself."
      : null;
  const ready = props.title.trim().length > 0 && !baseProblem && !drift;
  const stackOptions = props.stackBases ?? [];
  const stackedOn = stackOptions.find((option) => option.branch === base) ?? null;

  return (
    <form
      className="thread-pr-editor"
      onSubmit={(event) => { event.preventDefault(); if (ready && !disabled && !busy) props.onSubmit(); }}
    >
      {/* The form owns its heading now that the button above it is gone. */}
      <div className="thread-pr-editor-head">
        <GitPullRequest size={14} aria-hidden="true" />
        <strong>New pull request</strong>
      </div>

      {/* Source is shown, not chosen: the branch the form was opened against
          is the branch the pull request comes from. */}
      <p className="thread-pr-refs strong" title={`${snapshot.branch} into ${base || "?"}`}>
        <GitBranch size={12} aria-hidden="true" />
        <span>{snapshot.branch}</span>
        <span aria-hidden="true">→</span>
        <span>{base || "?"}</span>
      </p>

      {drift && <DriftNotice drift={drift} onReview={props.onReview} onRefresh={props.onRefresh} loading={props.loading} reviewLabel="Use the current details" />}

      <ChangeReview context={context} />

      <label className="thread-pr-field" htmlFor="thread-pr-base">
        <span>Merge into</span>
        <input id="thread-pr-base" value={props.base} onChange={(event) => props.onBase(event.target.value)} placeholder={context.defaultBranch} aria-invalid={!!baseProblem} spellCheck={false} />
      </label>
      {/* The ordinary target and every linked pull request this one could
          sit on. The field above stays editable for any other branch. */}
      {stackOptions.length > 0 && (
        <div className="thread-pr-base-options" role="group" aria-label="Quick targets">
          <button type="button" className="thread-pr-inline-button" aria-pressed={base === context.defaultBranch} onClick={() => props.onBase(context.defaultBranch)} title={`Merge into ${context.defaultBranch}`}>
            <GitBranch size={12} aria-hidden="true" /> {context.defaultBranch}
          </button>
          {stackOptions.map((option) => (
            <button key={option.number} type="button" className="thread-pr-inline-button" aria-pressed={base === option.branch} onClick={() => props.onBase(option.branch)} title={`Merge into ${option.branch}, the branch of #${option.number}`}>
              <Layers size={12} aria-hidden="true" /> Stack on #{option.number}
            </button>
          ))}
        </div>
      )}
      {stackedOn && !baseProblem && (
        <p className="thread-pr-fineprint">Stacked on #{stackedOn.number}: GitHub shows only the changes on top of {stackedOn.branch}. Merge #{stackedOn.number} first; GitHub may then retarget this one to the branch below.</p>
      )}
      {baseProblem && <p className="thread-pr-fineprint bad" role="alert">{baseProblem}</p>}

      <label className="thread-pr-field" htmlFor="thread-pr-title">
        <span>Title</span>
        <input id="thread-pr-title" value={props.title} onChange={(event) => props.onTitle(event.target.value)} placeholder="What this change does" />
      </label>
      {props.titleSource && (
        <p className="thread-pr-fineprint">From {props.titleSource === "commit" ? "your first commit" : "the branch name"}. Edit it freely.</p>
      )}
      <label className="thread-pr-field" htmlFor="thread-pr-body">
        <span>Description <em>Optional</em></span>
        <textarea id="thread-pr-body" rows={4} value={props.body} onChange={(event) => props.onBody(event.target.value)} placeholder="Why the change exists, and anything a reviewer should know." />
      </label>

      <label className="thread-pr-check">
        <input type="checkbox" checked={props.draft} onChange={(event) => props.onDraft(event.target.checked)} />
        <span><strong>Open as a draft</strong><small>Reviewers are not requested yet. You can mark it ready here later.</small></span>
      </label>

      {/* The commit-everything box exists only when there is something
          uncommitted to commit, and it is never ticked on your behalf. */}
      {context.dirty ? (
        <>
          <label className="thread-pr-check">
            <input type="checkbox" checked={commitAll} onChange={(event) => props.onCommitAll(event.target.checked)} />
            <span>
              <strong>Commit every change in this folder first</strong>
              <small>{isolated ? "This worktree belongs to the thread." : "These changes belong to the folder, not to this thread alone — other threads using it share them."}</small>
            </span>
          </label>
          {commitAll && (
            <label className="thread-pr-field" htmlFor="thread-pr-commit-message">
              <span>Commit message <em>Optional</em></span>
              <input id="thread-pr-commit-message" value={props.commitMessage} onChange={(event) => props.onCommitMessage(event.target.value)} placeholder="Update project files" />
            </label>
          )}
        </>
      ) : null}

      {context.dirty && !commitAll && (
        <p className="thread-pr-fineprint">Uncommitted changes stay out of the pull request unless you tick the box above.</p>
      )}

      {/* Say what the one button is about to do, in order, before it is used. */}
      <div className="thread-pr-plan" aria-label="What this will do">
        <strong>When you continue</strong>
        <ol>
          {willCommit && <li>Commit every change in this folder as “{props.commitMessage.trim() || "Update project files"}”.</li>}
          <li>Push <b>{snapshot.branch}</b> to {context.pushRemote || "the remote"}.</li>
          <li>Open a {props.draft ? "draft " : ""}pull request into <b>{base || context.defaultBranch}</b>{stackedOn ? `, stacked on #${stackedOn.number}` : ""}.</li>
        </ol>
      </div>

      <div className="thread-pr-actions end">
        <button type="button" onClick={props.onCancel} disabled={busy}>Cancel</button>
        <button
          type="submit"
          className="primary"
          disabled={disabled || !ready || busy}
          aria-busy={busy}
          title={props.disabledReason ?? (drift ? "Check the refreshed details first" : baseProblem ?? (props.title.trim() ? undefined : "Add a title first"))}
        >
          {busy ? <PixelWorkingMark size="md" /> : <GitPullRequest size={14} aria-hidden="true" />} {willCommit ? "Commit, push and create" : "Push and create"}
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ *
 * Mark ready for review
 * ------------------------------------------------------------------ */

export function ReadyConfirmation(props: {
  pullRequest: PullRequest;
  drift: string | null;
  busy: boolean;
  mutationBlockedReason: string | null;
  onReview: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { pullRequest, drift, busy } = props;
  const blocked = props.mutationBlockedReason;

  return (
    <div className={`thread-pr-editor confirm${blocked || drift ? " stopped" : ""}`} role="group" aria-label="Confirm mark ready for review">
      <p className="thread-pr-confirm-line">
        Mark <b>{pullRequest.repository} #{pullRequest.number}</b>
        {pullRequest.title ? <> — “{pullRequest.title}”</> : null} ready for review.
      </p>
      <p className="thread-pr-fineprint">It stops being a draft and becomes ready to review and merge. Nothing is merged now.</p>

      {drift && <DriftNotice drift={drift} onReview={props.onReview} reviewLabel="Use the current details" />}
      {blocked && (
        <ul className="thread-pr-blockers hard"><li><CircleAlert size={12} aria-hidden="true" />{blocked}</li></ul>
      )}

      <div className="thread-pr-actions end">
        <button type="button" onClick={props.onCancel} disabled={busy}>Cancel</button>
        <button
          type="button"
          className="primary"
          onClick={props.onConfirm}
          disabled={!!blocked || !!drift || busy}
          aria-busy={busy}
          title={blocked ?? (drift ? "Check the refreshed details first" : undefined)}
        >
          {busy ? <PixelWorkingMark size="md" /> : <Send size={14} aria-hidden="true" />} Mark ready for review
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Merge
 * ------------------------------------------------------------------ */

export function MergeConfirmation(props: {
  pullRequest: PullRequest;
  /** The branch this folder is on, when the app can read it. */
  localBranch?: string | null;
  methods: PullRequestMergeMethod[];
  method: PullRequestMergeMethod | null;
  onMethod: (method: PullRequestMergeMethod) => void;
  auto: boolean;
  onAuto: (auto: boolean) => void;
  /** Whether the app can archive threads at all. */
  archiveOffered: boolean;
  archive: boolean;
  onArchive: (archive: boolean) => void;
  archiveBlockedReason: string | null;
  /** What this merge does to the other layers of a stack. */
  stackNotes?: string[];
  drift: string | null;
  busy: boolean;
  loading: boolean;
  mutationBlockedReason: string | null;
  onRefresh: () => void;
  onReview: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { pullRequest, methods, method, auto, archive, busy, drift } = props;
  const { hard, soft } = mergeBlockers(pullRequest, props.mutationBlockedReason);
  const stopped = hard.length > 0;
  /**
   * Which merge method's explanation is showing, and whether it was clicked
   * open rather than hovered. One at a time: three open bubbles in a 265px
   * column is a wall of text where a question was asked. `pinned` is what
   * makes the help usable by touch and by anyone who wants to read it with
   * the pointer somewhere else.
   */
  const [help, setHelp] = useState<PullRequestMergeMethod | null>(null);
  const [helpPinned, setHelpPinned] = useState(false);
  // The thread and project panels can both have a merge open; their radio
  // groups must never join into one.
  const methodGroup = useId();
  const closeHelp = () => { setHelp(null); setHelpPinned(false); };

  // Dismissible without moving the pointer, which hover alone cannot offer.
  // Captured, and only while something is open, so the bubble — the innermost
  // transient thing on screen — takes that Escape and the confirmation card
  // keeps every other one.
  useEffect(() => {
    if (!help) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setHelp(null);
      setHelpPinned(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [help]);

  // Auto merge is offered only where the repository is known to allow it.
  // Anything else — refused, or simply not reported — is explained instead.
  const autoAllowed = pullRequest.autoMergeAllowed === true;
  const permissionUnknown = pullRequest.viewerCanMerge === undefined;
  /**
   * Archiving rides on a merge that happens *now*. An auto merge is a request
   * GitHub may satisfy hours later, and there is no promise to keep it company
   * until then — so the two are offered as alternatives, never together, and a
   * pull request GitHub is not ready to merge cannot be archived through here
   * at all.
   */
  const archiveUnavailable = props.archiveBlockedReason
    ?? (auto ? "Not available with auto merge: archiving happens straight after a merge that runs now." : null)
    ?? (soft.length ? "Available once GitHub is ready to merge this now. An auto merge cannot carry it." : null);
  const archiving = props.archiveOffered && archive;

  // Unconfirmed merge permission is not a licence to try: an unknown answer
  // is refused until a refresh turns it into a real one. And `auto` can still
  // be ticked from a moment when the repository allowed it, so it is checked
  // against what the repository allows *now*, not against what it allowed when
  // the box was clicked. The same goes for a ticked archive that has since
  // become impossible.
  const canConfirm = !stopped && !drift && !busy && !!method
    && !permissionUnknown
    && (!auto || autoAllowed)
    && (auto || soft.length === 0)
    && (!archiving || !archiveUnavailable);

  return (
    <div className={`thread-pr-editor confirm${stopped || drift ? " stopped" : ""}`} role="group" aria-label="Confirm merge">
      {/* Name the thing being merged in full. Nobody should have to scroll up
          to learn what a "Merge" button is about to act on. */}
      <p className="thread-pr-confirm-line">
        Merge <b>{pullRequest.repository} #{pullRequest.number}</b>
        {pullRequest.title ? <> — “{pullRequest.title}”</> : null}
      </p>
      <p className="thread-pr-refs strong"><GitBranch size={12} aria-hidden="true" /><span>{pullRequest.headRefName}</span><span aria-hidden="true">→</span><span>{pullRequest.baseRefName}</span></p>

      {drift && <DriftNotice drift={drift} onReview={props.onReview} onRefresh={props.onRefresh} loading={props.loading} reviewLabel="Review the updated pull request" />}

      {(hard.length > 0 || soft.length > 0) && (
        <ul className={`thread-pr-blockers ${stopped ? "hard" : "soft"}`}>
          {(stopped ? hard : soft).map((reason) => (
            <li key={reason}>{stopped ? <CircleAlert size={12} aria-hidden="true" /> : <Clock size={12} aria-hidden="true" />}{reason}</li>
          ))}
        </ul>
      )}

      {/* Said before the method is chosen: merging one layer of a stack
          changes what the others merge into. */}
      {!stopped && props.stackNotes && props.stackNotes.length > 0 && (
        <ul className="thread-pr-blockers soft stack" aria-label="Effect on stacked pull requests">
          {props.stackNotes.map((note) => <li key={note}><Layers size={12} aria-hidden="true" />{note}</li>)}
        </ul>
      )}

      {!stopped && permissionUnknown && (
        <div className="thread-pr-note" role="status">
          <CircleDot size={14} aria-hidden="true" />
          <span>Your permission to merge in {pullRequest.repository} has not been confirmed. Refresh to check.</span>
          <button type="button" className="thread-pr-inline-button" onClick={props.onRefresh} disabled={props.loading}>Refresh</button>
        </div>
      )}

      {!stopped && (
        <>
          <fieldset className="thread-pr-methods">
            <legend>How to merge</legend>
            {methods.map((option) => (
              <MergeMethodChoice
                key={option}
                option={option}
                group={methodGroup}
                baseRefName={pullRequest.baseRefName}
                checked={method === option}
                open={help === option}
                pinned={helpPinned}
                onChoose={() => props.onMethod(option)}
                // Hovering or tabbing onto a different option's button opens
                // that one unpinned, so it still follows the pointer away. A
                // pin only survives while the same option is the open one.
                onOpen={() => { setHelp(option); if (help !== option) setHelpPinned(false); }}
                onClose={() => setHelp((current) => (current === option ? null : current))}
                onToggle={() => {
                  if (help === option && helpPinned) { closeHelp(); return; }
                  setHelp(option);
                  setHelpPinned(true);
                }}
              />
            ))}
          </fieldset>

          {autoAllowed ? (
            <label className="thread-pr-check">
              <input
                type="checkbox"
                checked={auto}
                // The mirror of the archive box below: each one holds the other
                // back while it is on, and neither is ever cleared silently.
                disabled={busy || (!auto && archiving)}
                onChange={(event) => props.onAuto(event.target.checked)}
              />
              <span>
                <strong>Ask GitHub to merge it when it is ready</strong>
                <small>{!auto && archiving
                  ? "Not available while this thread is set to archive: archiving needs a merge that happens now."
                  : "Nothing merges now. GitHub merges it once its own requirements pass."}</small>
              </span>
            </label>
          ) : (
            <p className="thread-pr-fineprint">
              {pullRequest.autoMergeAllowed === false
                ? "Auto merge is not turned on for this repository."
                : "Auto merge support has not been confirmed yet. Refresh to check."}
            </p>
          )}

          {/* Finishing the thread, offered where the decision is already being
              made, and never taken on anyone's behalf: the box starts empty
              every time this confirmation opens. A box rather than a second
              button in the row above, because "Merge" and "Merge & archive"
              sitting side by side reads as two merges. */}
          {props.archiveOffered && (
            <label className="thread-pr-check">
              <input
                type="checkbox"
                checked={archive}
                // Always untickable, even once it has become unavailable —
                // otherwise a refresh could strand a ticked box behind a
                // disabled confirm button with no way back.
                disabled={busy || (!archive && !!archiveUnavailable)}
                onChange={(event) => props.onArchive(event.target.checked)}
              />
              <span>
                <strong>Archive this thread once it is merged</strong>
                <small>{archiveUnavailable ?? "It moves to Archived, where you can restore it. Its folder is left exactly as it is."}</small>
              </span>
            </label>
          )}

          {archiving && (
            <div className="thread-pr-plan" aria-label="What merging and archiving will do">
              <strong>When you continue</strong>
              <ol>
                <li>Merge <b>#{pullRequest.number}</b> into <b>{pullRequest.baseRefName}</b> on GitHub.</li>
                <li>Move this thread to <b>Archived</b>, where you can restore it.</li>
              </ol>
            </div>
          )}
        </>
      )}

      {/* The single most misread thing in this panel. A merge here is a change
          on GitHub and nothing else: no checkout moves, no file is rewritten,
          nothing is downloaded. Said before the button, not after it. */}
      {!stopped && (
        <p className="thread-pr-fineprint local-effect">
          <ShieldCheck size={12} aria-hidden="true" />
          <span>
            {auto ? "When GitHub merges it, nothing" : "Nothing"} in this local folder changes.
            {props.localBranch
              ? <> This folder stays on <b>{props.localBranch}</b>, and <b>{pullRequest.baseRefName}</b> here is not updated until you ask for it.</>
              : <> Your local <b>{pullRequest.baseRefName}</b> is not updated until you ask for it.</>}
            {archiving ? " Archiving puts the thread away; it does not move, change or delete its folder." : ""}
          </span>
        </p>
      )}

      <div className="thread-pr-actions end">
        <button type="button" onClick={props.onCancel} disabled={busy}>Cancel</button>
        <button
          type="button"
          className="primary"
          onClick={props.onConfirm}
          disabled={!canConfirm}
          aria-busy={busy}
          title={stopped ? hard[0]
            : drift ? "Review the updated pull request first"
            : archiving && archiveUnavailable ? archiveUnavailable
            : soft.length && !auto ? soft[0]
            : archiving ? `Merge #${pullRequest.number} on GitHub, then move this thread to Archived. Nothing in its folder changes.`
            : undefined}
        >
          {busy ? <PixelWorkingMark size="md" /> : auto ? <Clock size={14} aria-hidden="true" /> : archiving ? <Archive size={14} aria-hidden="true" /> : <GitMerge size={14} aria-hidden="true" />}
          {auto ? "Enable auto merge" : archiving ? `Merge #${pullRequest.number} and archive thread` : `Merge #${pullRequest.number} on GitHub`}
        </button>
      </div>
    </div>
  );
}

/**
 * One merge method, with a plain-words explanation folded in beside it.
 *
 * The help opens on hover and on keyboard focus, and closes only when the
 * pointer leaves the whole option — trigger and bubble together — so there is
 * no gap to fall through on the way to reading it, and nothing to outrun. A
 * click pins it, which is what makes it work on a touch screen and what lets
 * it be read with the pointer elsewhere; Escape dismisses it from anywhere.
 *
 * The bubble sits in normal flow under the row rather than floating over the
 * panel. The Git dock is a narrow scrolling column, and an absolutely
 * positioned tooltip inside one of those is a tooltip with its last line cut
 * off by the scroller — so the row expands instead.
 */
function MergeMethodChoice(props: {
  option: PullRequestMergeMethod;
  group: string;
  /** Named in the copy, because "the base branch" needs explaining too. */
  baseRefName: string;
  checked: boolean;
  open: boolean;
  pinned: boolean;
  onChoose: () => void;
  onOpen: () => void;
  onClose: () => void;
  onToggle: () => void;
}) {
  const { option, open, pinned } = props;
  const label = MERGE_METHOD_LABELS[option];
  const helpId = useId();

  return (
    <div
      className="thread-pr-method"
      onMouseLeave={(event) => { if (!pinned && !event.currentTarget.contains(document.activeElement)) props.onClose(); }}
      onBlur={(event) => {
        if (pinned) return;
        // Moving between the trigger and anything else inside this option is
        // not leaving it.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        props.onClose();
      }}
    >
      <div className="thread-pr-method-row">
        <label className="thread-pr-check">
          <input type="radio" name={props.group} value={option} checked={props.checked} onChange={props.onChoose} />
          <span><strong>{label}</strong></span>
        </label>
        {/* Deliberately a sibling of the label, not a child of it: a button
            inside a label is a button that also picks the radio, and asking
            what an option means must never be the same click as choosing it. */}
        <button
          type="button"
          className={`thread-pr-help-button${open ? " open" : ""}`}
          onClick={props.onToggle}
          onMouseEnter={props.onOpen}
          onFocus={props.onOpen}
          aria-expanded={open}
          aria-controls={open ? helpId : undefined}
          aria-describedby={open ? helpId : undefined}
          aria-label={`What “${label}” does`}
        >
          <Info size={12} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <p className="thread-pr-method-help" id={helpId}>
          {MERGE_METHOD_HELP[option](props.baseRefName)}
          <small>{COMMIT_GLOSS}</small>
        </p>
      )}
    </div>
  );
}

export const ThreadPullRequestPanel = memo(ThreadPullRequestPanelInner);

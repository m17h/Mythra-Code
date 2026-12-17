import { memo } from "react";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestCreate, GitPullRequestDraft } from "lucide-react";
import type { PullRequest } from "../lib/pullRequests";
import { countChecks, summarizeThreadPullRequests } from "../lib/threadPullRequests";
import "./thread-pull-request-chip.css";

export interface ThreadPullRequestChipProps {
  /** Repository this thread's folder points at, when the app knows one. */
  repository?: string | null;
  pullRequest: PullRequest | null;
  /** True once the thread actually holds the link. A pull request that is
   *  merely *discovered* for the current branch arrives with `linked: false`
   *  and must never look like it already belongs to the thread. */
  linked: boolean;
  /** Every linked pull request. The chip still names one, and counts the rest. */
  pullRequests?: PullRequest[];
  /** Without a pull request: true when the branch has commits to propose
   *  (the chip offers "Create PR"), false to hide the chip. Unknown keeps a
   *  plain "Pull request" affordance. */
  canPropose?: boolean;
  /** Tight header: drop the state word and keep icon, number and dot. */
  compact?: boolean;
  onClick: () => void;
}

type ChipState = "open" | "draft" | "merged" | "closed";
type ChecksTone = "running" | "failing" | "ready" | null;

/** Open / Draft / Merged / Closed, said the way GitHub says it. */
function stateOf(pullRequest: PullRequest): { key: ChipState; label: string; icon: typeof GitPullRequest } {
  if (pullRequest.state === "MERGED") return { key: "merged", label: "Merged", icon: GitMerge };
  if (pullRequest.state === "CLOSED") return { key: "closed", label: "Closed", icon: GitPullRequestClosed };
  if (pullRequest.isDraft) return { key: "draft", label: "Draft", icon: GitPullRequestDraft };
  return { key: "open", label: "Open", icon: GitPullRequest };
}

/** The dot after the number: checks running, failing, or all passed. */
function checksOf(pullRequest: PullRequest): { tone: ChecksTone; text: string } {
  if (pullRequest.state !== "OPEN" || !pullRequest.checks.length) return { tone: null, text: "" };
  const { failing, running, passed, total } = countChecks(pullRequest.checks);
  if (failing) return { tone: "failing", text: `${failing} of ${total} failing` };
  if (running) return { tone: "running", text: `${running} running` };
  if (passed === total) return { tone: "ready", text: "all passed" };
  return { tone: null, text: `${passed} of ${total} passed` };
}

function reviewOf(pullRequest: PullRequest): string {
  const decision = (pullRequest.reviewDecision || "").toUpperCase();
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes requested";
  if (decision === "REVIEW_REQUIRED") return "review required";
  return "";
}

/**
 * The thread's pull request at a glance: icon, number, and a dot for its
 * checks (running, failing, ready). Merged, closed and draft say so in a
 * word. The title, checks and review state live in the tooltip and in the
 * Pull request tool the chip opens.
 *
 *   linked + pull request  — this thread's pull request
 *   pull request only      — a candidate found on this branch, dashed outline
 *   neither                — "Create PR" when the branch has work to propose,
 *                            otherwise a plain "Pull request" affordance
 */
function ThreadPullRequestChipInner({ repository, pullRequest, linked, pullRequests, canPropose, compact = false, onClick }: ThreadPullRequestChipProps) {
  const repositoryLabel = (pullRequest?.repository || repository || "").trim();

  if (!pullRequest) {
    if (canPropose === false) return null;
    const create = canPropose === true;
    const description = create
      ? `Create a pull request${repositoryLabel ? ` on ${repositoryLabel}` : ""} for this branch`
      : repositoryLabel
        ? `Pull requests for ${repositoryLabel}. No pull request is linked to this thread yet.`
        : "Pull requests. No pull request is linked to this thread yet.";
    const Icon = create ? GitPullRequestCreate : GitPullRequest;
    return (
      <button type="button" className={`thread-pr-chip empty${compact ? " compact" : ""}`} onClick={onClick} title={description} aria-label={description}>
        <Icon size={14} aria-hidden="true" />
        <span className="thread-pr-chip-label">{create ? "Create PR" : "Pull request"}</span>
      </button>
    );
  }

  const { key: stateKey, label, icon: Icon } = stateOf(pullRequest);
  // Several links share one chip: it names one and takes the colour of
  // whichever most needs acting on, so a failing layer is never hidden.
  const summary = linked && pullRequests?.length ? summarizeThreadPullRequests(pullRequests) : null;
  const tone = summary?.tone ?? stateKey;
  const more = summary?.more ?? 0;
  const checks = checksOf(pullRequest);
  const review = reviewOf(pullRequest);
  const title = pullRequest.title.trim();
  const where = repositoryLabel ? `${repositoryLabel} ` : "";
  const facts = [checks.text && `Checks: ${checks.text}`, review && `Review: ${review}`].filter(Boolean).join(" · ");
  const others = `${more ? ` and ${more} more linked pull request${more === 1 ? "" : "s"}` : ""}${summary?.attention ? ` (${summary.attention})` : ""}`;
  const description = linked
    ? `${label} pull request ${where}#${pullRequest.number}${title ? `: ${title}` : ""}${others}.${facts ? ` ${facts}.` : ""} Open it in Tools.`
    : `${label} pull request ${where}#${pullRequest.number}${title ? `: ${title}` : ""} was found for this branch.${facts ? ` ${facts}.` : ""} Open it in Tools to attach it to this thread.`;
  // Open pull requests are told apart by their checks dot; the others by a word.
  const word = stateKey === "open" ? "" : label;

  return (
    <button
      type="button"
      className={`thread-pr-chip ${tone}${linked ? "" : " candidate"}${compact ? " compact" : ""}`}
      onClick={onClick}
      title={description}
      aria-label={description}
      data-linked={linked ? "true" : "false"}
      data-checks={checks.tone ?? undefined}
    >
      <Icon size={14} aria-hidden="true" />
      <span className="thread-pr-chip-number">#{pullRequest.number}</span>
      {checks.tone && <i className="thread-pr-chip-dot" aria-hidden="true" />}
      {word && <span className="thread-pr-chip-label">{word}</span>}
      {more > 0 && <b className="thread-pr-chip-more" aria-hidden="true">+{more}</b>}
      {!linked && <em aria-hidden="true">found</em>}
    </button>
  );
}

export const ThreadPullRequestChip = memo(ThreadPullRequestChipInner);

/**
 * The Pull request tab's dot: checks running, failing or all passed on the
 * thread's open pull request. Null when there is nothing to signal.
 */
export function pullRequestTabBadge(pullRequest: PullRequest | null | undefined): { dot: "warning" | "danger" | "success"; label: string } | null {
  if (!pullRequest) return null;
  const checks = checksOf(pullRequest);
  if (checks.tone === "failing") return { dot: "danger", label: `checks ${checks.text}` };
  if (checks.tone === "running") return { dot: "warning", label: `checks ${checks.text}` };
  if (checks.tone === "ready") return { dot: "success", label: "checks passed" };
  return null;
}

import { memo } from "react";
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { PullRequest } from "../lib/pullRequests";
import { summarizeThreadPullRequests } from "../lib/threadPullRequests";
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
  onClick: () => void;
}

/** Open / Draft / Merged / Closed, said the way GitHub says it. */
function stateOf(pullRequest: PullRequest): { key: string; label: string; icon: typeof GitPullRequest } {
  if (pullRequest.state === "MERGED") return { key: "merged", label: "Merged", icon: GitMerge };
  if (pullRequest.state === "CLOSED") return { key: "closed", label: "Closed", icon: GitPullRequestClosed };
  if (pullRequest.isDraft) return { key: "draft", label: "Draft", icon: GitPullRequestDraft };
  return { key: "open", label: "Open", icon: GitPullRequest };
}

/**
 * The thread header is already crowded, so this chip spends the minimum a
 * person needs to recognise state at a glance: one icon, one number. The
 * repository, title and status live in the hover/focus description and in the
 * panel the chip opens — never in the header itself, which has no room for
 * them.
 *
 * Three appearances, because three situations are genuinely different:
 *   linked + pull request  — this thread's pull request, accent-coloured
 *   pull request only      — a candidate found on this branch, dashed outline
 *   neither                — a plain "Pull requests" affordance that opens the panel
 *                            (folded into the thread "…" menu when the bar is tight)
 */
function ThreadPullRequestChipInner({ repository, pullRequest, linked, pullRequests, onClick }: ThreadPullRequestChipProps) {
  const repositoryLabel = (pullRequest?.repository || repository || "").trim();

  if (!pullRequest) {
    const description = repositoryLabel
      ? `Pull requests for ${repositoryLabel}. No pull request is linked to this thread yet.`
      : "Pull requests. No pull request is linked to this thread yet.";
    return (
      <button type="button" className="thread-pr-chip empty" onClick={onClick} title={description} aria-label={description}>
        <GitPullRequest size={13} aria-hidden="true" />
        <span>Pull requests</span>
      </button>
    );
  }

  const { key: stateKey, label, icon: Icon } = stateOf(pullRequest);
  // Several links share one chip: it names one and takes the colour of
  // whichever most needs acting on, so a failing layer is never hidden.
  const summary = linked && pullRequests?.length ? summarizeThreadPullRequests(pullRequests) : null;
  const key = summary?.tone ?? stateKey;
  const more = summary?.more ?? 0;
  const title = pullRequest.title.trim();
  const where = repositoryLabel ? `${repositoryLabel} ` : "";
  const others = `${more ? ` and ${more} more linked pull request${more === 1 ? "" : "s"}` : ""}${summary?.attention ? ` (${summary.attention})` : ""}`;
  const description = linked
    ? `${label} pull request ${where}#${pullRequest.number}${title ? `: ${title}` : ""}${others}. Open the pull request panel.`
    : `${label} pull request ${where}#${pullRequest.number}${title ? `: ${title}` : ""} was found for this branch. Open the panel to attach it to this thread.`;

  return (
    <button
      type="button"
      className={`thread-pr-chip ${key}${linked ? "" : " candidate"}`}
      onClick={onClick}
      title={description}
      aria-label={description}
      data-linked={linked ? "true" : "false"}
    >
      <Icon size={13} aria-hidden="true" />
      <span><span className="thread-pr-prefix">PR </span>#{pullRequest.number}</span>
      {more > 0 && <b className="thread-pr-chip-more" aria-hidden="true">+{more}</b>}
      {!linked && <em aria-hidden="true">found</em>}
    </button>
  );
}

export const ThreadPullRequestChip = memo(ThreadPullRequestChipInner);

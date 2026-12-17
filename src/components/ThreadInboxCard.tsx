import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, Pin } from "lucide-react";
import { create } from "zustand";
import { useTaskStore } from "../lib/taskStore";
import { workerStatusFromAgentRecord } from "../lib/subAgentActivity";
import type { PullRequest } from "../lib/pullRequests";
import type { ThreadPullRequestTone } from "../lib/threadPullRequests";
import type { Provider } from "../types";
import { ThreadTitle } from "./ThreadTitle";
import { ScheduledCountBadge } from "./ScheduledCountBadge";
import { PixelStatus, ProviderMark, type PixelState } from "./ui";
import { formatWorkingDuration, visibleWorkingDuration } from "../lib/sidebarAttention";
import { timeAgo } from "../lib/timeAgo";

/** Only what a card can show. Deliberately not the whole pull request: the
 *  inbox renders hundreds of these, and a card that accepted the full object
 *  would invite someone to put checks and review state on it. */
export type ThreadCardPullRequest = Pick<PullRequest, "number" | "repository" | "state" | "isDraft"> & {
  /** Further linked pull requests besides the one named. */
  more?: number;
  /** The most actionable state across all of them. */
  tone?: ThreadPullRequestTone;
  attention?: string | null;
};

export { formatWorkingDuration };

/**
 * One clock for every relative time on screen ("now", "12m", "2h"). It ticks
 * once a minute and only while at least one card shows a time, so a still
 * sidebar costs one timer, not one per row.
 */
const useMinuteClock = create<{ now: number; subscribers: number }>(() => ({ now: Date.now(), subscribers: 0 }));
let minuteTimer: number | undefined;
function useNow(): number {
  useEffect(() => {
    useMinuteClock.setState((state) => ({ subscribers: state.subscribers + 1 }));
    if (minuteTimer === undefined) minuteTimer = window.setInterval(() => { if (!document.hidden) useMinuteClock.setState({ now: Date.now() }); }, 60_000);
    return () => {
      const subscribers = useMinuteClock.getState().subscribers - 1;
      useMinuteClock.setState({ subscribers });
      if (subscribers <= 0 && minuteTimer !== undefined) { window.clearInterval(minuteTimer); minuteTimer = undefined; }
    };
  }, []);
  return useMinuteClock((state) => state.now);
}

function RelativeTime({ seconds }: { seconds: number }) {
  const now = useNow();
  const label = timeAgo(seconds, Math.max(now, Date.now() - 60_000));
  if (!label) return null;
  return <time className="thread-card-time ui-num" dateTime={new Date(seconds * 1000).toISOString()} title={new Date(seconds * 1000).toLocaleString()}>{label}</time>;
}

function WorkingDuration({ startedAt, active }: { startedAt: number; active: boolean }) {
  const [label, setLabel] = useState(() => visibleWorkingDuration(Date.now() - startedAt));
  const hostRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    let disposed = false;
    // Wait for real geometry when supported; hidden/offscreen rows need no clock.
    let onScreen = typeof IntersectionObserver !== "function";
    const sync = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (disposed || !onScreen || document.hidden) return;
      const elapsed = Date.now() - startedAt;
      setLabel(visibleWorkingDuration(elapsed));
      if (!Number.isFinite(elapsed)) return;
      // Below a minute the label shows seconds; afterwards it shows minutes,
      // including the hours/minutes form. Align to the next displayed boundary.
      const precision = elapsed < 60_000 ? 1_000 : 60_000;
      // A clock rollback can put the start in the future. Recheck promptly
      // so correcting the wall clock does not strand this label at zero.
      const delay = elapsed < 0 ? 1_000 : precision - elapsed % precision;
      timer = window.setTimeout(sync, Math.min(delay, 2_147_483_647));
    };
    const observer = typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          onScreen = entries[entries.length - 1]?.isIntersecting ?? false;
          sync();
        })
      : null;
    // Observe the context line, not this label: the label is hidden for the
    // first seconds, and a hidden element never reports itself on screen.
    const host = hostRef.current?.parentElement ?? hostRef.current;
    if (host) observer?.observe(host);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [active, startedAt]);
  return <span ref={hostRef} className="thread-card-duration ui-num" hidden={!label}>{label ? ` · ${label}` : ""}</span>;
}

/** What another machine reports for one thread. A card given this never reads
 * this machine's task store, where the same id could mean something else. */
export interface ThreadCardPresence { status: string; startedAt?: number; approvals: number; unread: boolean }

/** A card's run state, read once: the glyph, the word and the row tone all come from it. */
type CardState =
  | { kind: "approval"; word: string }
  | { kind: "unknown" }
  | { kind: "working"; starting: boolean; startedAt?: number }
  | { kind: "waiting" }
  | { kind: "input" }
  | { kind: "failed" }
  | { kind: "unread" }
  | { kind: "idle" };

function cardState(status: string, approvals: number, unread: boolean, parentPhase?: string, uncertainStart = false, startedAt?: number, questionApproval = false): CardState {
  if (approvals > 0) return { kind: "approval", word: questionApproval ? "Needs an answer" : "Needs approval" };
  if (uncertainStart) return { kind: "unknown" };
  if (status === "starting" || status === "running") return { kind: "working", starting: status === "starting", startedAt };
  if (parentPhase === "waiting") return { kind: "waiting" };
  if (parentPhase === "paused") return { kind: "input" };
  if (status === "error") return { kind: "failed" };
  if (unread) return { kind: "unread" };
  return { kind: "idle" };
}

/** A string snapshot, so streaming text deltas never re-render a card. */
function useStoredCardState(threadId: string, enabled: boolean): string {
  return useTaskStore((state) => {
    if (!enabled) return "";
    const task = state.tasks[threadId];
    const parent = state.parentRuns[threadId];
    const status = state.statuses[threadId] ?? "idle";
    const approval = task?.approvals[0];
    const question = Boolean(approval && (approval.method === "item/tool/requestUserInput" || approval.method === "cursor/ask_question"
      || approval.method === "mcpServer/elicitation/request" || (approval.method === "claude/can_use_tool" && approval.params?.tool_name === "AskUserQuestion")));
    return JSON.stringify([status, task?.approvals.length ?? 0, Boolean(task?.unread), parent?.phase ?? "",
      status === "starting" && parent?.phase === "paused" && parent?.pause?.reason === "start_uncertain", task?.workingStartedAt ?? null, question]);
  });
}

/** Row tone (custom themes and the signal edge key off it). */
const LIFECYCLE: Record<CardState["kind"], string> = {
  approval: "attention", unknown: "attention", input: "attention", working: "live", waiting: "waiting", failed: "faulted", unread: "settled", idle: "",
};

const GLYPH: Record<CardState["kind"], PixelState | null> = {
  approval: "needs-you", unknown: "unknown", input: "needs-you", working: "working", waiting: "queued", failed: "failed", unread: "done-unread", idle: null,
};

/**
 * The saved pull request, read the same way the dock panel reads it.
 * Repeated here on purpose: the panel ships its own stylesheet with the Git dock.
 */
export function threadCardPullRequestState(pullRequest: ThreadCardPullRequest) {
  if (pullRequest.state === "MERGED") return { key: "merged", label: "Merged", icon: GitMerge };
  if (pullRequest.state === "CLOSED") return { key: "closed", label: "Closed", icon: GitPullRequestClosed };
  if (pullRequest.isDraft) return { key: "draft", label: "Draft", icon: GitPullRequestDraft };
  return { key: "open", label: "Open", icon: GitPullRequest };
}

/** "#412" in the context line, tinted by state. A span: the whole card is one button. */
function ThreadCardPullRequestBadge({ pullRequest }: { pullRequest: ThreadCardPullRequest }) {
  const state = threadCardPullRequestState(pullRequest);
  const more = pullRequest.more ?? 0;
  const description = `${pullRequest.repository} #${pullRequest.number} · ${state.label}${more ? ` · ${more} more linked` : ""}${pullRequest.attention ? ` · ${pullRequest.attention}` : ""}`;
  return (
    <span className={`thread-card-pr ${pullRequest.tone ?? state.key}`} title={description}>
      <state.icon size={12} aria-hidden="true" />
      <span className="thread-card-pr-number ui-num">#{pullRequest.number}</span>
      {more > 0 && <span className="thread-card-pr-more">+{more}</span>}
    </span>
  );
}

/** Middle-truncates a branch: its unique part is usually the end ("ada/…sync-retry"). */
export function middleTruncateBranch(branch: string, max = 22): string {
  if (branch.length <= max) return branch;
  const slash = branch.indexOf("/");
  const head = slash > 0 && slash < 8 ? branch.slice(0, slash + 1) : branch.slice(0, 4);
  return `${head}…${branch.slice(-(max - head.length - 1))}`;
}

export interface ThreadTreeItem {
  level: number;
  /** Position among its siblings, for assistive tech in a flat tree. */
  posinset?: number;
  setsize?: number;
}

interface ThreadInboxCardProps {
  threadId: string;
  title: string;
  titlePending?: boolean;
  /** Renderer-owned first send, before the provider assigns a thread ID. */
  pendingStatus?: "starting" | "stopping";
  provider: Provider;
  providerName: string;
  pinned: boolean;
  /** Last activity, in seconds. The idle context line leads with it. */
  updatedAt?: number;
  /** The Git branch this thread works on. Shown only when it tells you
   * something: an isolated worktree, or a branch the project folder has left. */
  branch?: string | null;
  /** The branch belongs to the thread's own isolated worktree. */
  worktree?: boolean;
  /** Shared threads only: the project folder's current branch, given when it
   * differs from `branch` (the one this thread's last turn ended on). */
  folderBranch?: string;
  /** The pull request saved against this thread, when there is one. */
  pullRequest?: ThreadCardPullRequest | null;
  scheduledPromptCount?: number;
  /** Sub-agents only: who started this child, spoken after the title. */
  parentLabel?: string;
  /** Root cards only: this parent's descendants (spoken; the tree shows them below). */
  subAgentIds?: readonly string[];
  nativeAgents?: Readonly<Record<string, { status?: string }>>;
  /** Whether the sidebar is open and uncovered (the working clock pauses otherwise). */
  active?: boolean;
  /** Set for a thread on another machine. */
  presence?: ThreadCardPresence;
  /** The thread on screen; announced as the current page. */
  current?: boolean;
  /** The last open failed; the row stays (with its title) until dismissed. */
  unavailable?: boolean;
  /** Sub-agent rows under a parent: tighter, no provider mark. */
  compact?: boolean;
  /** Place in the sidebar tree (role="treeitem"); omitted elsewhere (Inbox). */
  tree?: ThreadTreeItem;
  /** Extra words after the context line (the Inbox names project and computer). */
  context?: ReactNode;
  onOpen: () => void;
}

/**
 * The inbox-style thread card (Morgan: always two lines, never one).
 *
 *   [status] Title of the thread                       [mark]
 *            Context: state or time · branch · #PR
 *
 * The 16px status slot holds a PixelStatus glyph (empty when idle), so the
 * title never moves when a run starts. The provider mark sits in a fixed 16px
 * cell; the row menu overlays that cell on hover, so the title never loses
 * width. A working card gets the 2px signal edge on its left.
 */
export const ThreadInboxCard = memo(function ThreadInboxCard({
  threadId,
  title,
  titlePending = false,
  pendingStatus,
  provider,
  providerName,
  pinned,
  updatedAt,
  branch,
  worktree = false,
  folderBranch,
  pullRequest = null,
  scheduledPromptCount = 0,
  parentLabel,
  subAgentIds,
  nativeAgents,
  active = true,
  presence,
  current = false,
  unavailable = false,
  compact = false,
  tree,
  context,
  onOpen,
}: ThreadInboxCardProps) {
  const contextId = useId();
  const workingSubAgents = useTaskStore((state) => {
    let count = 0;
    for (const id of subAgentIds ?? []) {
      const status = state.statuses[id];
      if (status === "starting" || status === "running") count++;
      else if (!status || status === "idle") {
        const nativeStatus = workerStatusFromAgentRecord(nativeAgents?.[id]?.status ?? "");
        if (nativeStatus === "starting" || nativeStatus === "working") count++;
      }
    }
    return count;
  });
  const stored = useStoredCardState(threadId, !presence && !pendingStatus);
  const state: CardState = pendingStatus
    ? { kind: "working", starting: pendingStatus === "starting" }
    : presence
      ? cardState(presence.status, presence.approvals, presence.unread, undefined, false, presence.startedAt)
      : (() => {
          const [status, approvals, unread, phase, uncertain, startedAt, question] = JSON.parse(stored) as [string, number, boolean, string, boolean, number | null, boolean];
          return cardState(status, approvals, unread, phase, uncertain, startedAt ?? undefined, question);
        })();
  const kind = unavailable && state.kind === "idle" ? "unavailable" : state.kind;
  const lifecycle = kind === "unavailable" ? "unavailable" : LIFECYCLE[state.kind];
  const glyph = kind === "unavailable" ? "unknown" : GLYPH[state.kind];

  // A thread at work is on the folder's branch right now; the difference is
  // worth pointing out only once it rests.
  const working = state.kind === "working";
  const drift = folderBranch && !working && branch ? `Last worked on ${branch}. The project folder is now on ${folderBranch}, so new messages run there.` : null;
  const shownBranch = worktree ? branch : drift ? branch : null;

  const stateWord: ReactNode = (() => {
    switch (kind) {
      case "approval": return <span className="thread-card-state attention">{state.kind === "approval" ? state.word : ""}</span>;
      case "input": return <span className="thread-card-state attention">Needs input</span>;
      case "unknown": return <span className="thread-card-state attention">Status unknown</span>;
      case "working": return <span className="thread-card-state working">
        {pendingStatus === "stopping" ? "Stopping" : state.kind === "working" && state.starting ? "Starting" : "Working"}
        {state.kind === "working" && !state.starting && state.startedAt !== undefined && <WorkingDuration startedAt={state.startedAt} active={active} />}
      </span>;
      case "waiting": return <span className="thread-card-state">Waiting for sub-agents</span>;
      case "failed": return <span className="thread-card-state failed">Failed</span>;
      case "unread": return <span className="thread-card-state done">New result</span>;
      case "unavailable": return <span className="thread-card-state attention" title="Couldn’t be opened last time. Open it to try again.">Unavailable</span>;
      default: return null;
    }
  })();
  const showTime = updatedAt !== undefined && (kind === "idle" || kind === "unread" || kind === "failed");
  const parts: ReactNode[] = [];
  if (stateWord) parts.push(stateWord);
  if (showTime) parts.push(<RelativeTime key="time" seconds={updatedAt} />);
  if (!compact && shownBranch && (kind === "idle" || kind === "unread")) parts.push(
    <span key="branch" className={`thread-card-workspace thread-card-branch${drift ? " thread-card-drift" : ""}`} title={drift ?? `${shownBranch} · isolated worktree`}>
      <GitBranch size={12} aria-hidden="true" /><span>{middleTruncateBranch(shownBranch)}</span>
    </span>,
  );
  if (!compact && pullRequest) parts.push(<ThreadCardPullRequestBadge key="pr" pullRequest={pullRequest} />);
  if (context) parts.push(<span key="extra" className="thread-card-extra">{context}</span>);

  // A labelled button hides its own contents from a screen reader, so the
  // state and context are part of the name.
  const accessibleTitle = titlePending ? "Generating title" : title;
  const subAgentLabel = subAgentIds?.length ? `${subAgentIds.length} sub-agent${subAgentIds.length === 1 ? "" : "s"}${workingSubAgents ? `, ${workingSubAgents} working` : ""}` : "";
  const label = [
    `${unavailable ? "Retry opening" : "Open"} ${accessibleTitle}`,
    parentLabel,
    `${providerName} thread`,
    pinned ? "Pinned" : "",
    subAgentLabel,
    pullRequest ? `Pull request #${pullRequest.number} in ${pullRequest.repository}, ${threadCardPullRequestState(pullRequest).label}` : "",
    scheduledPromptCount > 0 ? `${scheduledPromptCount} scheduled prompt${scheduledPromptCount === 1 ? "" : "s"}` : "",
    drift ?? "",
  ].filter(Boolean).join(" · ");

  return (
    <button
      type="button"
      className={["thread-card", lifecycle, `provider-${provider}`, compact ? "compact" : "", current ? "is-current" : ""].filter(Boolean).join(" ")}
      onClick={onOpen}
      aria-label={label}
      aria-describedby={parts.length ? contextId : undefined}
      aria-current={current ? "page" : undefined}
      role={tree ? "treeitem" : undefined}
      aria-level={tree?.level}
      aria-posinset={tree?.posinset}
      aria-setsize={tree?.setsize}
      aria-selected={tree ? current : undefined}
      data-tree-item={tree ? "thread" : undefined}
    >
      <span className="thread-card-status-slot" aria-hidden="true">
        {glyph && <PixelStatus state={glyph} size="md" live={state.kind === "working" && pendingStatus !== "stopping"} />}
      </span>
      <ThreadTitle className="thread-card-title" title={title} pending={titlePending} />
      {!compact && <span className="thread-card-mark" aria-hidden="true">
        <ProviderMark provider={provider} size={14} />
      </span>}
      <span className="thread-card-context" id={contextId}>
        {pinned && <Pin className="thread-card-pin" size={12} aria-hidden="true" />}
        {parts.map((part, index) => {
          // The branch and free text give way first; the state and the time never truncate.
          const key = typeof part === "object" && part && "key" in part ? String(part.key) : "";
          return <span key={index} className={key === "branch" || key === "extra" ? "thread-card-part is-flexible" : "thread-card-part"}>{part}</span>;
        })}
        <ScheduledCountBadge threadPrompts={scheduledPromptCount} label={`${scheduledPromptCount} scheduled prompt${scheduledPromptCount === 1 ? "" : "s"} in this thread`} />
      </span>
    </button>
  );
});

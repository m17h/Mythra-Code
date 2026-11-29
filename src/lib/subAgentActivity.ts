import { childAgentModel, childLifecycleForLink, childReviewPhase, providerDisplayName, type ChildAgentLink } from "./childAgents";
import { isOpenChildQuestion, pendingQuestionReplies, summarizeChildMailbox, type ChildMailbox, type ChildMailMessage } from "./childAgentMailbox";
import { classifyParentObligation } from "./parentRun";
import { nativeDescendantIds, type NativeAgentLink, type NativeAgentReadout } from "./nativeAgentLinks";
import type { TaskStatus } from "./taskStore";
import type { AgentRecord } from "../components/StudioDock";
import type { Activity, Provider } from "../types";
import { decodeHtmlEntities } from "./text";

/**
 * The live sub-agent picture the composer's command center renders.
 *
 * Two independent sources describe the same fleet and neither is complete on
 * its own: cross-provider children are owned by Mythra Code through
 * {@link ChildAgentLink} plus the task store, while a provider that delegates
 * natively only ever surfaces agent records on the root task. Everything here
 * is pure so the merge, the status mapping, and the ordering can be tested
 * without a runtime.
 */

export type SubAgentWorkerStatus = "unknown" | "idle" | "starting" | "working" | "completed" | "cancelled" | "failed";

export type SubAgentWorkerKind = "cross-provider" | "native";

/** Review state of a Mythra Code-managed child, independent of its run status. */
export type SubAgentReview = "awaiting" | "accepted";

/** Parent ↔ child mailbox counters for one worker row. */
export interface SubAgentMailState {
  /** Current child questions still needing a reply, excluding replies in flight. */
  openQuestions: number;
  /** Child questions/updates the parent has not read yet. */
  unread: number;
  /** Unread updates, separate from unanswered questions. */
  unreadUpdates: number;
  /** Retained guidance whose delivery failed or remains unconfirmed. */
  deliveryIssues: number;
  /** Parent guidance not yet delivered to the child. */
  queuedForChild: number;
  latestQuestion?: string;
  /** Newest entries, oldest first, for the details view. */
  recent: Array<Pick<ChildMailMessage, "id" | "direction" | "kind" | "text" | "state" | "reason" | "uncertain" | "via" | "replyTo" | "answeredAt" | "closedAt" | "textTruncated">>;
  /** Guidance currently awaiting a provider acknowledgement. */
  deliveringForChild: number;
  /** Older entries trimmed by the mailbox bound. */
  dropped: number;
  /** Retained settled messages omitted from this compact details view. */
  notShown: number;
}

export interface SubAgentWorker extends NativeAgentReadout {
  /** Child thread id for cross-provider work; the runtime agent id otherwise. */
  id: string;
  kind: SubAgentWorkerKind;
  nativeRuntime?: "codex" | "claude";
  status: SubAgentWorkerStatus;
  /** Short human title, usually the delegated prompt. */
  title: string;
  /** Approved destination this child was started on, when Mythra Code owns it. */
  targetId?: string;
  provider?: Provider;
  model?: string;
  /** Managed model identity was explicitly saved, rather than expanded from today's provider default. */
  identityRecorded?: boolean;
  /** One-line "who is doing this" summary, e.g. `Claude · claude-fable-5`. */
  detail: string;
  createdAt: number;
  finishedAt?: number;
  canOpen?: boolean;
  canStop?: boolean;
  /** Managed children only: awaiting the parent's sign-off, or accepted. */
  review?: SubAgentReview;
  /** Exact settled result shown when the user presses Accept. */
  reviewToken?: string;
  /** A current result the parent still needs to collect or sign off. */
  pendingResult?: true;
  /** Questions still needing a reply when mailbox details are not loaded (remote rows). */
  pendingQuestions?: number;
  acceptedBy?: "parent" | "user";
  resultRevision?: number;
  manualAttemptId?: string;
  acceptNote?: string;
  mail?: SubAgentMailState;
  /**
   * Settled work from before the current parent turn, kept only because it
   * still needs attention (a result, sign-off or reply). The composer leaves
   * it out of its list but still counts it; Tools → Sub-agents lists it.
   */
  earlierTurn?: true;
}

export interface SubAgentCounts {
  total: number;
  /** Active or unresolved work: unknown children retain the safety boundary. */
  active: number;
  starting: number;
  working: number;
  completed: number;
  cancelled: number;
  failed: number;
  /** Finished managed children still waiting for the parent's sign-off. */
  awaitingReview?: number;
  /** Completed turns specifically awaiting sign-off, excluding failed/stopped work. */
  completedAwaitingReview?: number;
  /** Managed assignments explicitly signed off by the parent or user. */
  accepted?: number;
  completedAccepted?: number;
  unknown?: number;
  /** Unanswered child questions across the crew. */
  questions?: number;
  /** Current results the parent still needs to handle. */
  pendingResults?: number;
  unreadUpdates?: number;
  deliveryIssues?: number;
  /** Earlier native assignments whose conversation now has another activation. */
  historical?: number;
}

const ACTIVE_STATUSES: SubAgentWorkerStatus[] = ["starting", "working", "unknown"];

/** Terminal workers settle to the bottom; live ones stay in view. */
const STATUS_ORDER: Record<SubAgentWorkerStatus, number> = {
  working: 0,
  starting: 1,
  failed: 2,
  cancelled: 3,
  completed: 4,
  idle: 5,
  unknown: 1,
};

export function isSubAgentWorkerActive(status: SubAgentWorkerStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/**
 * Settled before the current parent turn began: neither live (or unknown),
 * started during the turn, nor finished during it. A missing start time is
 * never treated as earlier.
 */
export function isEarlierTurnWorker(worker: Pick<SubAgentWorker, "status" | "createdAt" | "finishedAt">, runStartedAt: number | undefined): boolean {
  if (runStartedAt === undefined || isSubAgentWorkerActive(worker.status)) return false;
  if (!(worker.createdAt > 0) || worker.createdAt >= runStartedAt) return false;
  return !(worker.finishedAt !== undefined && worker.finishedAt >= runStartedAt);
}

/**
 * Map an Mythra Code child lifecycle word onto a worker status. The lifecycle
 * vocabulary is what models read over the bridge, so it is translated here
 * rather than widened.
 */
export function workerStatusFromLifecycle(lifecycle: string): SubAgentWorkerStatus {
  if (lifecycle === "running") return "working";
  if (lifecycle === "starting") return "starting";
  if (lifecycle === "unknown" || lifecycle === "completed" || lifecycle === "cancelled" || lifecycle === "failed") return lifecycle;
  return "idle";
}

/**
 * Native agent records carry whatever word their provider chose. Unknown
 * values remain unknown and hold the safety boundary until runtime evidence
 * proves the child settled.
 */
export function workerStatusFromAgentRecord(status: string): SubAgentWorkerStatus {
  const value = status.trim().toLowerCase();
  if (value === "starting" || value === "pending" || value === "queued" || value === "pendinginit") return "starting";
  if (value === "started" || value === "running" || value === "working" || value === "interacted" || value === "inprogress") return "working";
  if (value === "completed" || value === "complete" || value === "done" || value === "success" || value === "succeeded") {
    return "completed";
  }
  if (value === "interrupted" || value === "cancelled" || value === "canceled" || value === "aborted" || value === "stopped" || value === "shutdown") {
    return "cancelled";
  }
  if (value === "failed" || value === "failure" || value === "error" || value === "errored" || value === "notfound") return "failed";
  if (value === "idle") return "idle";
  return "unknown";
}

/**
 * Whether a provider-native agent record still counts as live work.
 *
 * Single source of truth on purpose: the run boundary, the concurrency budget,
 * and Stop all have to agree about which records are running, or a record can
 * survive a Stop that never reached it or hold a slot nothing will release.
 */
export function isActiveAgentRecord(status: string): boolean {
  return isSubAgentWorkerActive(workerStatusFromAgentRecord(status));
}

export function subAgentStatusLabel(status: SubAgentWorkerStatus): string {
  if (status === "unknown") return "Status unknown";
  if (status === "working") return "Working";
  if (status === "starting") return "Starting";
  if (status === "completed") return "Completed";
  if (status === "cancelled") return "Stopped";
  if (status === "failed") return "Failed";
  return "Idle";
}

/** Row label that separates "finished this turn" from "accepted". */
export function subAgentWorkerLabel(worker: Pick<SubAgentWorker, "status" | "review">): string {
  if (!isSubAgentWorkerActive(worker.status)) {
    if (worker.review === "accepted") return "Accepted";
    if (worker.review === "awaiting") return worker.status === "completed" ? "Awaiting review" : `${subAgentStatusLabel(worker.status)} · awaiting review`;
  }
  return subAgentStatusLabel(worker.status);
}

function sortWorkers(workers: SubAgentWorker[]): SubAgentWorker[] {
  return [...workers].sort((left, right) => (
    STATUS_ORDER[left.status] - STATUS_ORDER[right.status]
    || right.createdAt - left.createdAt
    || left.id.localeCompare(right.id)
  ));
}

export interface SubAgentWorkerInput {
  rootThreadId: string | null | undefined;
  links: Record<string, ChildAgentLink>;
  statuses: Record<string, TaskStatus>;
  /** Agent records the root task collected, including native delegation. */
  agents: AgentRecord[];
  /** Same-turn command evidence can identify legacy Claude task_* misclassification. */
  rootActivities?: readonly Activity[];
  /** Positive Agent evidence retained by the visible thread's migration index. */
  protectedNativeAgentIds?: ReadonlySet<string>;
  /** Hide durable children from earlier root turns without deleting their
   * ownership records or their separately browsable threads. */
  runStartedAt?: number;
  /** Durable ownership for provider-native children, which carries the task
   * title and spawn time their bare agent records do not. */
  nativeLinks?: Record<string, NativeAgentLink>;
  /** Fallback provider only; a parent's model is never child model evidence. */
  nativeProvider?: Provider;
  nativeModel?: string;
  /** Parent ↔ child mailboxes keyed by child thread id. */
  mailboxes?: Readonly<Record<string, ChildMailbox>>;
  reviewTokens?: Readonly<Record<string, string | undefined>>;
  /** Id of the parent run currently recorded for this root. Only its own
   * assignments can count as results the parent still has to handle. */
  parentRunId?: string;
}

const MAX_RECENT_MAIL = 6;

function mailState(mailbox: ChildMailbox | undefined, canAnswerQuestions: boolean): SubAgentMailState | undefined {
  if (!mailbox || !mailbox.messages.length && !mailbox.dropped) return undefined;
  const summary = summarizeChildMailbox(mailbox);
  const pendingReplies = new Set(pendingQuestionReplies(mailbox.messages));
  const questions = canAnswerQuestions ? mailbox.messages.filter((message) => isOpenChildQuestion(message) && !pendingReplies.has(message.id)) : [];
  const latestQuestion = questions[questions.length - 1];
  // A compact view must still expose every unresolved question and unread
  // update, even if newer settled messages pushed it outside the last six.
  const recentStart = Math.max(0, mailbox.messages.length - MAX_RECENT_MAIL);
  const visibleMessages = mailbox.messages.filter((message, index) => index >= recentStart
    || message.state === "unread" || message.state === "queued" || message.state === "delivering" || message.state === "failed" || message.uncertain
    || message.direction === "toParent" && message.kind === "question" && !message.answeredAt && !message.closedAt);
  return {
    openQuestions: questions.length,
    unread: summary.unreadQuestions + summary.unreadUpdates,
    unreadUpdates: summary.unreadUpdates,
    deliveryIssues: mailbox.messages.filter((message) => message.direction === "toChild" && (message.state === "failed" || message.uncertain)).length,
    queuedForChild: summary.queuedForChild,
    deliveringForChild: mailbox.messages.filter((message) => message.direction === "toChild" && message.state === "delivering").length,
    ...(latestQuestion ? { latestQuestion: latestQuestion.text } : {}),
    recent: visibleMessages.map(({ id, direction, kind, text, state, reason, uncertain, via, replyTo, answeredAt, closedAt, textTruncated }) => ({ id, direction, kind, text, state, reason, uncertain, via, replyTo, answeredAt, closedAt, textTruncated })),
    dropped: mailbox.dropped,
    notShown: mailbox.messages.length - visibleMessages.length,
  };
}

/** A filesystem-looking `agent.path`, which is not a provider/model summary. */
function isPathLike(value: string): boolean {
  return value.includes("/") || value.includes("\\");
}

function claudeCommandWorkerProof(rootThreadId: string, activities: readonly Activity[]) {
  const commandIds = new Set<string>();
  const agentIds = new Set<string>();
  const key = (turnId: string, id: string) => JSON.stringify([turnId, id]);
  for (const activity of activities) {
    if (activity.kind === "agent") {
      for (const id of activity.agent?.threadIds ?? []) agentIds.add(id);
    }
    if (activity.kind === "command" && activity.turnId) commandIds.add(key(activity.turnId, `claude-native:${rootThreadId}:${activity.id}`));
  }
  return (agent: Pick<AgentRecord, "id" | "runtime" | "rootTurnId">): boolean => {
    if (agent.runtime !== "claude" || !agent.rootTurnId) return false;
    const identity = key(agent.rootTurnId, agent.id);
    return commandIds.has(identity) && !agentIds.has(agent.id);
  };
}

/** Recognize only a positively identified legacy shell task.
 * Conflicting Agent evidence wins; this pure check never changes history. */
export function isClaudeCommandWorker(
  rootThreadId: string,
  agent: Pick<AgentRecord, "id" | "runtime" | "rootTurnId">,
  activities: readonly Activity[] = [],
): boolean {
  return claudeCommandWorkerProof(rootThreadId, activities)(agent);
}

type ClaudeCommandWorkerInput = Pick<SubAgentWorkerInput, "rootThreadId" | "agents" | "nativeLinks" | "rootActivities" | "protectedNativeAgentIds">;

function claudeCommandWorkerCandidates(input: ClaudeCommandWorkerInput): AgentRecord[] {
  const rootThreadId = input.rootThreadId;
  if (!rootThreadId || !input.rootActivities?.length) return [];
  const records = new Map(input.agents.map((agent) => [agent.id, agent]));
  for (const link of Object.values(input.nativeLinks ?? {})) {
    if (link.rootThreadId !== rootThreadId || records.has(link.childThreadId)) continue;
    records.set(link.childThreadId, { ...link, id: link.childThreadId, prompt: link.title, status: link.status ?? "unknown" });
  }
  return [...records.values()].filter((agent) => {
    if (input.protectedNativeAgentIds?.has(agent.id)) return false;
    const link = input.nativeLinks?.[agent.id];
    // A reported child execution model is positive agent evidence even if
    // its launch activity is outside the currently loaded history page.
    if (agent.modelSource === "execution" && agent.model?.trim()
      || link?.modelSource === "execution" && link.model?.trim()) return false;
    if (link && (link.rootThreadId !== rootThreadId
      || link.runtime !== undefined && link.runtime !== "claude"
      || agent.rootTurnId && link.rootTurnId && agent.rootTurnId !== link.rootTurnId)) return false;
    return (agent.runtime ?? link?.runtime) === "claude" && Boolean(agent.rootTurnId ?? link?.rootTurnId);
  });
}

/** Exact IDs eligible for removing obsolete synthetic ownership, never history. */
export function knownClaudeCommandWorkerIds(input: ClaudeCommandWorkerInput): string[] {
  const rootThreadId = input.rootThreadId;
  if (!rootThreadId || !input.rootActivities?.length) return [];
  const candidates = claudeCommandWorkerCandidates(input);
  if (!candidates.length) return [];
  const provenCommand = claudeCommandWorkerProof(rootThreadId, input.rootActivities);
  return candidates.filter((agent) => {
    const link = input.nativeLinks?.[agent.id];
    return provenCommand({
      id: agent.id,
      runtime: agent.runtime ?? link?.runtime,
      rootTurnId: agent.rootTurnId ?? link?.rootTurnId,
    });
  }).map((agent) => agent.id);
}

/** Active-view migration cache. History arrays are immutable: compare their
 * row references, then update proof only for changed command/Agent identities.
 * Detail/status revisions never rebuild the history-wide sets. Retain positive
 * Agent evidence for this view even if its page later leaves loaded history. */
export interface ClaudeCommandWorkerReconciler {
  (input: ClaudeCommandWorkerInput): string[];
  readonly protectedAgentIds: ReadonlySet<string>;
  /** Retain intermediate immutable pages until bounded command matching. */
  observeActivities(activities: readonly Activity[]): void;
  /** Observe queued identity proof before an immediate settings decision. */
  flushObservedActivities(): void;
}

export function createClaudeCommandWorkerReconciler(initialRootThreadId?: string | null): ClaudeCommandWorkerReconciler {
  let previous: readonly Activity[] = [];
  let rootId = initialRootThreadId;
  const commands = new Map<string, number>();
  const positiveAgents = new Set<string>();
  const pending: Array<readonly Activity[]> = [];
  const commandKey = (activity: Activity) => JSON.stringify([activity.turnId, activity.id]);
  const indexActivities = (activities: readonly Activity[]) => {
    if (previous !== activities) {
      for (let index = 0; index < Math.max(previous.length, activities.length); index++) {
        const before = previous[index];
        const after = activities[index];
        if (before === after) continue;
        const sameCommand = before?.kind === "command" && after?.kind === "command"
          && before.id === after.id && before.turnId === after.turnId;
        if (!sameCommand) {
          if (before?.kind === "command" && before.turnId) {
            const key = commandKey(before);
            const count = commands.get(key) ?? 0;
            if (count > 1) commands.set(key, count - 1);
            else commands.delete(key);
          }
          if (after?.kind === "command" && after.turnId) {
            const key = commandKey(after);
            commands.set(key, (commands.get(key) ?? 0) + 1);
          }
        }
        if (after?.kind === "agent") {
          for (const id of after.agent?.threadIds ?? []) positiveAgents.add(id);
        }
      }
      previous = activities;
    }
  };
  const flushPending = () => {
    for (const activities of pending) indexActivities(activities);
    pending.length = 0;
  };
  const observeActivities = (activities: readonly Activity[]) => {
    if (activities === previous || activities === pending[pending.length - 1]) return;
    pending.push(activities);
    // Bound retained array snapshots. Overflow only compares immutable row
    // references and updates changed proof; it never deletes worker records.
    if (pending.length >= 16) flushPending();
  };
  const reconcile = (input: ClaudeCommandWorkerInput): string[] => {
    if (!input.rootThreadId) return [];
    if (rootId !== input.rootThreadId) {
      rootId = input.rootThreadId;
      previous = [];
      commands.clear();
      positiveAgents.clear();
      pending.length = 0;
    }
    // An Agent page can arrive before its record, or while an execution model
    // vetoes cleanup. Capture every observed page before checking candidates,
    // including pages replaced before the coalesced subscriber wakes.
    flushPending();
    indexActivities(input.rootActivities ?? []);
    const candidates = claudeCommandWorkerCandidates(input).filter((agent) => !positiveAgents.has(agent.id));
    if (!candidates.length) return [];
    const prefix = `claude-native:${input.rootThreadId}:`;
    return candidates.filter((agent) => {
      if (positiveAgents.has(agent.id) || !agent.id.startsWith(prefix)) return false;
      const turnId = agent.rootTurnId ?? input.nativeLinks?.[agent.id]?.rootTurnId;
      return commands.has(JSON.stringify([turnId, agent.id.slice(prefix.length)]));
    }).map((agent) => agent.id);
  };
  return Object.assign(reconcile, { protectedAgentIds: positiveAgents, observeActivities, flushObservedActivities: flushPending });
}

/**
 * Every sub-agent belonging to one root thread, newest live work first.
 *
 * A cross-provider child is also mirrored onto the root's agent records, so
 * the link view wins for those ids and the remaining records are treated as
 * the provider's own native agents.
 */
export function collectSubAgentWorkers(input: SubAgentWorkerInput): SubAgentWorker[] {
  const rootThreadId = input.rootThreadId;
  if (!rootThreadId) return [];
  const workers: SubAgentWorker[] = [];
  const owned = new Set<string>();
  const commandWorkers = new Set(knownClaudeCommandWorkerIds(input));

  for (const link of Object.values(input.links)) {
    if (link.rootThreadId !== rootThreadId) continue;
    // A reversed or self-referential ownership record must never make the root
    // one of its own workers, where it would occupy a slot in its own budget.
    if (link.childThreadId === rootThreadId) continue;
    // Claim the mirrored agent id even when this durable link belongs to an
    // earlier run; otherwise a late terminal update can masquerade as a new
    // provider-native agent after the run boundary advances.
    owned.add(link.childThreadId);
    const lifecycle = childLifecycleForLink(link, input.statuses[link.childThreadId] ?? "idle");
    const phase = childReviewPhase(link, input.statuses[link.childThreadId] ?? "idle");
    const awaitingSignoff = link.signoff === "required" && !link.acceptedAt;
    const storedMailbox = input.mailboxes?.[link.childThreadId];
    const mailbox = storedMailbox?.rootThreadId === rootThreadId ? storedMailbox : undefined;
    const reviewToken = input.reviewTokens?.[link.childThreadId];
    // Only the parent run that follows this assignment owes its result, as in
    // the run's own obligations. A manual takeover clears reviewRunId, while
    // later parent guidance can claim that work again without starting a new
    // turn (and therefore without clearing manualAttemptId). Older or retired
    // runs collect nothing more; their results remain visible in the panel.
    const runOwned = Boolean(link.reviewRunId) && link.reviewRunId === input.parentRunId;
    const obligation = runOwned ? classifyParentObligation({
      childId: link.childThreadId,
      title: link.title,
      accepted: Boolean(link.acceptedAt),
      acceptedByUser: link.acceptedBy === "user",
      userStopped: link.stopOrigin === "user",
      working: phase === "running" || Boolean(mailbox?.messages.some((message) => message.direction === "toChild"
        && (message.state === "queued" || message.state === "delivering"))),
      lifecycle,
      reviewToken,
      collectedToken: link.collectedReviewToken,
      signoffRequired: link.signoff === "required",
      openQuestions: [],
      resultRevision: link.resultRevision ?? 0,
      followUps: link.followUps ?? 0,
    }) : "none";
    // A user sign-off leaves the parent only a routine wrap-up, so it is not
    // shown as a result still to review.
    const pendingResult = obligation === "needs_collect" || obligation === "needs_signoff";
    // Questions count while answering them is the parent's next step: the
    // child is live or awaiting review, or a completed result is still owed.
    // Answering a failed or cancelled child would restart it instead.
    const mail = mailState(mailbox, !link.acceptedAt && link.stopOrigin !== "user" && (!link.manualAttemptId || runOwned)
      && (phase === "running" || phase === "awaiting_review" || obligation === "needs_collect" && lifecycle === "completed"));
    // Work awaiting sign-off or a reply stays in view after the run boundary
    // advances; it is not settled yet even though its turn ended.
    const needsAttention = pendingResult || awaitingSignoff || lifecycle === "unknown"
      || Boolean(mailbox?.messages.some(isOpenChildQuestion) || mail?.queuedForChild || mail?.unread
      || !link.acceptedAt && mail?.deliveryIssues);
    // Work started in an earlier turn still belongs to this one when it is
    // live or finished during it. Otherwise only unresolved work is kept, and
    // marked so the composer can leave it to Tools → Sub-agents.
    const live = lifecycle === "running" || lifecycle === "starting" || lifecycle === "unknown";
    const earlier = !live && input.runStartedAt !== undefined && link.createdAt < input.runStartedAt
      && !(link.finishedAt !== undefined && link.finishedAt >= input.runStartedAt);
    if (earlier && !needsAttention) continue;
    const model = childAgentModel(link);
    workers.push({
      id: link.childThreadId,
      kind: "cross-provider",
      status: workerStatusFromLifecycle(lifecycle),
      title: decodeHtmlEntities(link.title || "Delegated task"),
      targetId: link.targetId,
      provider: link.provider,
      model,
      identityRecorded: Boolean(link.model.trim()),
      detail: `${providerDisplayName(link.provider)} · ${model || "provider default"}`,
      activationId: link.activationId,
      resultRevision: link.resultRevision,
      manualAttemptId: link.manualAttemptId,
      createdAt: link.createdAt,
      ...(link.finishedAt ? { finishedAt: link.finishedAt } : {}),
      ...(awaitingSignoff && phase !== "running" && phase !== "unknown" ? { review: "awaiting" as const } : {}),
      ...(reviewToken ? { reviewToken } : {}),
      ...(pendingResult ? { pendingResult: true as const } : {}),
      ...(link.acceptedAt && phase === "accepted" ? { review: "accepted" as const, acceptedBy: link.acceptedBy ?? "parent", ...(link.acceptNote ? { acceptNote: link.acceptNote } : {}) } : {}),
      ...(mail ? { mail } : {}),
      ...(earlier ? { earlierTurn: true as const } : {}),
    });
  }

  const nativeIds = nativeDescendantIds(input.nativeLinks ?? {}, rootThreadId);
  const records = new Map(input.agents.map((agent) => [agent.id, agent]));
  for (const id of nativeIds) {
    if (records.has(id)) continue;
    const link = input.nativeLinks![id];
    records.set(id, { ...link, id, prompt: link.title, status: link.status ?? "unknown" });
  }
  for (const agent of records.values()) {
    if (owned.has(agent.id) || agent.id === rootThreadId) continue;
    // A bare native record is only an id and a status word. The durable link
    // Mythra Code wrote when it discovered this child carries the actual task and
    // when it started, so a native row reads as informatively as an owned one.
    const nativeLink = input.nativeLinks?.[agent.id];
    if (commandWorkers.has(agent.id)) continue;
    const provider = agent.provider ?? nativeLink?.provider ?? input.nativeProvider;
    // Empty is an explicit new-activation clear, not missing metadata. Do not
    // resurrect an old execution model from the durable fallback during it.
    const model = agent.model !== undefined ? agent.model.trim() : nativeLink?.model?.trim();
    const providerLabel = provider
      ? `${providerDisplayName(provider)} · ${model || "provider managed"}`
      : "Same provider as this thread";
    // `agent.path` is a worktree location for a native child but a
    // provider/model summary for a mirrored cross-provider one. Only the
    // latter belongs on the identity line; a folder goes after it.
    const detail = agent.path && !isPathLike(agent.path)
      ? agent.path
      : agent.path
        ? `${providerLabel} · ${agent.path}`
        : providerLabel;
    const childStatus = input.statuses[agent.id];
    const status = childStatus && childStatus !== "idle"
      ? workerStatusFromLifecycle(childStatus === "error" ? "failed" : childStatus === "interrupted" ? "cancelled" : childStatus)
      : workerStatusFromAgentRecord(agent.status);
    if (input.runStartedAt !== undefined && nativeLink && nativeLink.createdAt < input.runStartedAt && !isSubAgentWorkerActive(status)
      && !(nativeLink.finishedAt !== undefined && nativeLink.finishedAt >= input.runStartedAt)) continue;
    const claudeNative = (agent.runtime ?? nativeLink?.runtime) === "claude";
    workers.push({
      id: agent.id,
      kind: "native",
      nativeRuntime: agent.runtime ?? nativeLink?.runtime,
      status,
      title: decodeHtmlEntities(nativeLink?.title || agent.prompt || "Delegated task"),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      task: agent.task ?? nativeLink?.task,
      requestedModel: agent.requestedModel ?? nativeLink?.requestedModel,
      modelSource: agent.model === "" ? undefined : agent.modelSource ?? nativeLink?.modelSource,
      progress: agent.progress ?? nativeLink?.progress,
      result: agent.result ?? nativeLink?.result,
      activationId: agent.activationId ?? nativeLink?.activationId,
      activationAliasId: agent.activationAliasId !== undefined ? agent.activationAliasId : nativeLink?.activationAliasId,
      detail,
      // Native records carry no timestamp of their own; the durable link does.
      createdAt: nativeLink?.createdAt ?? agent.createdAt ?? 0,
      ...(nativeLink?.finishedAt ? { finishedAt: nativeLink.finishedAt } : {}),
      canOpen: !claudeNative,
      canStop: !claudeNative,
    });
  }

  return sortWorkers(workers);
}

export function summarizeSubAgentWorkers(workers: SubAgentWorker[]): SubAgentCounts {
  const counts: SubAgentCounts = { total: workers.length, active: 0, starting: 0, working: 0, completed: 0, cancelled: 0, failed: 0 };
  for (const worker of workers) {
    if (worker.status !== "idle" && worker.status !== "unknown") counts[worker.status] += 1;
    if (worker.status === "unknown") counts.unknown = (counts.unknown ?? 0) + 1;
    if (isSubAgentWorkerActive(worker.status)) counts.active += 1;
    if (worker.review === "awaiting" && !isSubAgentWorkerActive(worker.status)) counts.awaitingReview = (counts.awaitingReview ?? 0) + 1;
    if (worker.review === "awaiting" && worker.status === "completed") counts.completedAwaitingReview = (counts.completedAwaitingReview ?? 0) + 1;
    if (worker.review === "accepted") counts.accepted = (counts.accepted ?? 0) + 1;
    if (worker.review === "accepted" && worker.status === "completed") counts.completedAccepted = (counts.completedAccepted ?? 0) + 1;
    const openQuestions = worker.mail ? worker.mail.openQuestions : worker.pendingQuestions ?? 0;
    if (openQuestions) counts.questions = (counts.questions ?? 0) + openQuestions;
    if (worker.pendingResult) counts.pendingResults = (counts.pendingResults ?? 0) + 1;
    if (worker.mail?.unreadUpdates) counts.unreadUpdates = (counts.unreadUpdates ?? 0) + worker.mail.unreadUpdates;
    if (worker.review !== "accepted" && worker.mail?.deliveryIssues) counts.deliveryIssues = (counts.deliveryIssues ?? 0) + worker.mail.deliveryIssues;
  }
  return counts;
}

/**
 * Pending totals reported by another device, whose worker list may be a
 * bounded page. `exact` totals cover every worker, shown or not. `unavailable`
 * means the host did not report usable totals (including older versions):
 * nothing about hidden or unflagged workers is known, so it must never read
 * as zero.
 */
export type SubAgentPendingSummary =
  | { kind: "exact"; questions: number; results: number; shown: number; total: number }
  | { kind: "unavailable"; shown: number; truncated: boolean };

/** Pending work for the composer badge and its expanded explanation. */
export function describePendingSubAgentWork(counts: Pick<SubAgentCounts, "questions" | "pendingResults">): string {
  const parts: string[] = [];
  if (counts.questions) parts.push(`${counts.questions} question${counts.questions === 1 ? "" : "s"}`);
  if (counts.pendingResults) parts.push(`${counts.pendingResults} result${counts.pendingResults === 1 ? "" : "s"} to review`);
  return parts.join(" · ");
}

/** Compact activity line, e.g. `2 working · 1 starting · 3 done`. */
export function describeSubAgentActivity(counts: SubAgentCounts): string {
  if (!counts.total) return "No sub-agents yet";
  const parts: string[] = [];
  if (counts.questions) parts.push(`${counts.questions} question${counts.questions === 1 ? "" : "s"}`);
  if (counts.unreadUpdates) parts.push(`${counts.unreadUpdates} unread update${counts.unreadUpdates === 1 ? "" : "s"}`);
  if (counts.deliveryIssues) parts.push(`${counts.deliveryIssues} delivery issue${counts.deliveryIssues === 1 ? "" : "s"}`);
  if (counts.working) parts.push(`${counts.working} working`);
  if (counts.starting) parts.push(`${counts.starting} starting`);
  if (counts.unknown) parts.push(`${counts.unknown} status unknown`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.cancelled) parts.push(`${counts.cancelled} cancelled`);
  if (counts.awaitingReview) parts.push(`${counts.awaitingReview} to review`);
  if (counts.accepted) parts.push(`${counts.accepted} accepted`);
  const done = counts.completed - Math.min(counts.completed, (counts.completedAwaitingReview ?? 0) + (counts.completedAccepted ?? 0));
  if (done) parts.push(`${done} done`);
  if (counts.historical) parts.push(`${counts.historical} earlier assignment${counts.historical === 1 ? "" : "s"}`);
  if (!parts.length) return `${counts.total} sub-agent${counts.total === 1 ? "" : "s"}`;
  return parts.join(" · ");
}

export interface SubAgentActivityWorker {
  id?: string;
  worker?: SubAgentWorker;
  status: SubAgentWorkerStatus;
  historical: boolean;
  unconfirmedAssignment: boolean;
  /** Unidentified members share one weighted entry, avoiding allocation by a
   * provider-supplied wave count. Named children always have a weight of one. */
  count: number;
}

/** Resolve children, not the spawn tool's own completion. Cards and wave
 * summaries share this identity rule so they cannot disagree about live work. */
export function resolveSubAgentActivityWorkers(activity: Activity, workers: readonly SubAgentWorker[]): SubAgentActivityWorker[] {
  const ids = [...new Set(activity.agent?.threadIds ?? [])];
  const managed = activity.id.startsWith("child-agent-");
  const fallback = managed ? workerStatusFromAgentRecord(activity.status ?? "") : "unknown";
  const resolved = ids.map((id): SubAgentActivityWorker => {
    const worker = workers.find((entry) => entry.id === id);
    // Codex uses the collaboration operation id as its activation identity.
    // Claude synthetic ids have different semantics and are not compared here.
    const codex = worker?.kind === "native" && worker.nativeRuntime === "codex";
    const observedActivation = activity.agent?.activationIds?.[id];
    const activityActivation = observedActivation ?? activity.id;
    const matches = Boolean(worker?.activationId && (worker.activationId === activityActivation || worker.activationAliasId === activityActivation));
    const historical = Boolean(codex && worker.activationId && observedActivation && !matches);
    // A legacy lifecycle event id is not an assignment id. Missing evidence
    // can withhold controls, but cannot prove a newer assignment exists.
    const unconfirmedAssignment = Boolean(codex && !matches && !historical);
    return { id, worker, status: historical ? "idle" : unconfirmedAssignment ? "unknown" : worker?.status ?? fallback,
      historical, unconfirmedAssignment, count: 1 };
  });
  const reportedCount = activity.agent?.count;
  const count = Math.max(1, ids.length, typeof reportedCount === "number" && Number.isSafeInteger(reportedCount) && reportedCount > 0 ? reportedCount : 0);
  if (resolved.length < count) resolved.push({ status: fallback, historical: false, unconfirmedAssignment: false, count: count - resolved.length });
  return resolved;
}

export function summarizeSubAgentActivities(activities: readonly Activity[], workers: readonly SubAgentWorker[]): SubAgentCounts {
  const counts: SubAgentCounts = { total: 0, active: 0, starting: 0, working: 0, completed: 0, cancelled: 0, failed: 0 };
  const named = new Map<string, SubAgentActivityWorker>();
  const unnamed: SubAgentActivityWorker[] = [];
  for (const activity of activities) {
    for (const entry of resolveSubAgentActivityWorkers(activity, workers)) {
      // A provider may publish multiple launch rows for one child identity.
      // The current assignment outranks an earlier row for that conversation.
      if (!entry.id) unnamed.push(entry);
      else {
        const previous = named.get(entry.id);
        const rank = (value: SubAgentActivityWorker) => value.historical ? 2 : value.unconfirmedAssignment ? 1 : 0;
        if (!previous || rank(entry) < rank(previous)) named.set(entry.id, entry);
      }
    }
  }
  for (const entry of [...named.values(), ...unnamed]) {
    counts.total += entry.count;
    if (entry.historical) { counts.historical = (counts.historical ?? 0) + entry.count; continue; }
    const worker = entry.worker;
    const status = entry.status;
    if (isSubAgentWorkerActive(status)) counts.active += entry.count;
    if (status !== "idle" && status !== "unknown") counts[status] += entry.count;
    if (status === "unknown") counts.unknown = (counts.unknown ?? 0) + entry.count;
    if (worker?.review === "awaiting" && !isSubAgentWorkerActive(status)) counts.awaitingReview = (counts.awaitingReview ?? 0) + 1;
    if (worker?.review === "awaiting" && status === "completed") counts.completedAwaitingReview = (counts.completedAwaitingReview ?? 0) + 1;
    if (worker?.review === "accepted") counts.accepted = (counts.accepted ?? 0) + 1;
    if (worker?.review === "accepted" && status === "completed") counts.completedAccepted = (counts.completedAccepted ?? 0) + 1;
    counts.questions = (counts.questions ?? 0) + (worker?.mail?.openQuestions ?? 0);
    counts.unreadUpdates = (counts.unreadUpdates ?? 0) + (worker?.mail?.unreadUpdates ?? 0);
    if (worker?.review !== "accepted") counts.deliveryIssues = (counts.deliveryIssues ?? 0) + (worker?.mail?.deliveryIssues ?? 0);
  }
  return counts;
}

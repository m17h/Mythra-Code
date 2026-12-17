import { AsyncAgentQuestions, LocalAsyncAgentQuestions } from "./AsyncAgentQuestions";
import { Children, createContext, Fragment, isValidElement, memo, useCallback, useContext, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { AlertTriangle, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleDot, Clipboard, Clock, CornerUpRight, Ellipsis, FileCode2, FoldVertical, GitFork, Maximize2, MessageSquarePlus, Pencil, RotateCcw, Sparkles, Square, TerminalSquare, UsersRound } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import Markdown, { type Options as MarkdownOptions } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import type { Element } from "hast";
import type { LocalSkill } from "../lib/skills";
import { remarkSkillMentions } from "../lib/skillMentionMarkdown";
import { splitMarkdownBlocks } from "../lib/markdownBlocks";
import { remarkAlerts } from "../lib/markdownAlerts";
import type { Activity, ChatMessage, PendingApproval, Provider, SkillReference } from "../types";
import type { JsonObject } from "../lib/codex";
import { InlineApprovalCard } from "./ApprovalCenter";
import { WORK_LOG_STEP_WINDOW, WorkLog, WorkLogRuns, useWorkLogRunSource, workDuration, workSummaryText } from "./WorkLog";
import { Button, IconButton, Menu, MenuItem, PixelStatus, ProviderMark, Tooltip, providerName } from "./ui";
import { SCROLL_TO_LATEST_EVENT } from "../lib/shortcuts";
import { TimelineRunReview } from "./TimelineRunReview";
import { clockDuration, effortLabel, modelLabel, turnTime, turnTimeFull } from "../lib/turnMeta";
import { HighlightedCode } from "./SyntaxCode";
import { SubAgentClock, SubAgentControls } from "./SubAgentControls";
import { CoordinationPresentation, CoordinationReceipt, CoordinationRoute, CoordinationState } from "./CoordinationRoute";
import { activityTurnSegments, compactActivityPresentation, hasTerminalTurnEvidence, runtimeTurnOutcome, settledRunPresentationState, type CompactWorkState } from "../lib/compactActivity";
import { describeLiveActivity, type LiveActivityDescriptor } from "./ActivityStatus";
import { ActivityDetailsModal, workEntrySearchText, type ActivityDetailsRun } from "./ActivityDetailsModal";
import { useFeedbackMessageSource } from "./FeedbackProvider";
import { useTaskStore } from "../lib/taskStore";
import { decodeHtmlEntities } from "../lib/text";
import { providerDisplayName } from "../lib/childAgents";
import { compactionState, compactionTitle } from "../lib/contextCompaction";
import { deliverClaudeSteerNow } from "../lib/claude";
import { describeSubAgentActivity, isActiveAgentRecord, isSubAgentWorkerActive, resolveSubAgentActivityWorkers, subAgentStatusLabel, subAgentWorkerLabel, summarizeSubAgentActivities, type SubAgentWorker } from "../lib/subAgentActivity";
import { coordinationRecord, presentManagedAgentActivities } from "../lib/managedAgentActivity";
import type { ThreadHistoryState } from "../lib/threadHistory";
import { createStreamingTextFade, type StreamingTextFade } from "../lib/streamingTextFade";
import "./ChatTimeline.compaction.css";
import "./ChatTimeline.skills.css";
import { SkillDependencyDetails } from "./SkillDependencyDetails";
import { usedSkillsForRun } from "../lib/skillUsage";
import { createStreamingTextPacer, STREAMING_TEXT_LEAD, type StreamingTextPacer } from "../lib/streamingTextPacer";
import { noteAssistantTextRendered } from "../lib/firstTokenTiming";
import { createLineStreamingTextPacer } from "../lib/lineStreamingTextPacer";
import { createCompletionReveal, type CompletionReveal } from "../lib/completionReveal";
import { MessageImagePreview, LocalMessageImagePreview } from "./MessageImagePreview";
import { MarkdownTable, MarkdownTd, MarkdownTh } from "./MarkdownTable";
import { MarkdownImage } from "./MarkdownImage";
import { markdownUrlTransform } from "../lib/markdownImageSource";
import { readLocalMarkdownImage } from "../lib/markdownImageReader";
import { ParentRunTurnLabel } from "./ParentRunLine";
import { withoutObsoleteCheckpointGitWarnings } from "../lib/checkpointGitNotice";
import { TimelineEnvironmentContext, TimelineSubAgentControls, TimelineSubAgentClock, TimelineParentTurnLabel, useTimelineEnvironment, useTimelineTask, type TimelineEnvironment, type MessageFeedbackOpener } from "./TimelineEnvironment";
import { getChildMailbox, subscribeChildMailbox } from "../lib/childAgentMailbox";
import { isMythraNoticeMessage } from "../lib/userMessageEcho";
import { inlinePathParts, type InlinePathParts } from "../lib/inlinePath";
import "./InlinePath.css";
import { clearSearchHighlights, paintSearchHighlights, searchHighlightSupported } from "../lib/searchHighlight";
import { HtmlRenderBlock, HtmlRenderSource, HtmlRenderStreaming, LOCAL_HTML_VIEWS, useHtmlRenderFence } from "./HtmlRenderBlock";

export type WorkItemEntry =
  | { kind: "message"; value: ChatMessage }
  | { kind: "activity"; value: Activity }
  | { kind: "commands"; value: Activity[] }
  | { kind: "files"; value: Activity[] }
  | { kind: "spawns"; value: Activity[] };

/** Routine work folded behind one quiet status line. `runKey` names the
 * logical run (user direction plus everything it caused) so its details
 * window survives row compaction, remounts and turn completion. */
export type WorkTimelineEntry = {
  kind: "work";
  value: WorkItemEntry[];
  state?: CompactWorkState;
  runKey?: string;
  /** Runtime turn the group belongs to, when the provider tagged one. */
  turnId?: string;
  /** Idle without terminal evidence for the current turn: neither live nor done. */
  unconfirmed?: boolean;
  /** Partially completed by recorded work, but its run never recorded an end. */
  completionUnconfirmed?: boolean;
  /** Metadata-only opener for a run with recorded skills but no folded work.
   * It represents no command or synthetic transcript step. */
  skillCount?: number;
  live?: LiveActivityDescriptor;
};

export type TimelineEntry =
  | WorkItemEntry
  | WorkTimelineEntry
  | { kind: "thinking"; label: string }
  | { kind: "approval"; value: PendingApproval };

function entryOrder(entry: TimelineEntry): number {
  if (entry.kind === "thinking" || entry.kind === "approval") return Number.MAX_SAFE_INTEGER;
  if (entry.kind === "commands" || entry.kind === "files" || entry.kind === "spawns") return entry.value[0]?.timelineOrder ?? Number.MAX_SAFE_INTEGER;
  if (entry.kind === "work") return entry.value[0] ? entryOrder(entry.value[0]) : Number.MAX_SAFE_INTEGER;
  return entry.value.timelineOrder ?? Number.MAX_SAFE_INTEGER;
}

function workItemId(entry: WorkItemEntry): string | undefined {
  if (entry.kind === "commands" || entry.kind === "files" || entry.kind === "spawns") return entry.value[0]?.id;
  return entry.value.id;
}

/**
 * Every delta flush rebuilds the timeline entry list, so the grouped arrays
 * handed to the disclosures are new objects on every streamed frame even when
 * nothing inside them changed. The underlying activity and message objects do
 * keep their identity, so comparing element-wise lets `memo` actually hold and
 * stops expanded panels from re-rendering (and re-parsing Markdown) at 60fps.
 */
function sameActivities(left: Activity[], right: Activity[]): boolean {
  return left.length === right.length && left.every((activity, index) => activity === right[index]);
}

function workItemTurnId(entry: WorkItemEntry): string | undefined {
  if (entry.kind === "commands" || entry.kind === "files" || entry.kind === "spawns") {
    const turnId = entry.value[0]?.turnId;
    return turnId && entry.value.every((activity) => activity.turnId === turnId) ? turnId : undefined;
  }
  return entry.value.turnId;
}

function workItemTurnStatus(entry: WorkItemEntry): ChatMessage["turnStatus"] {
  if (entry.kind === "commands" || entry.kind === "files" || entry.kind === "spawns") {
    return entry.value.find((activity) => activity.turnStatus)?.turnStatus;
  }
  return entry.value.turnStatus;
}

function groupToolRuns(entries: WorkItemEntry[]): WorkItemEntry[] {
  const grouped: WorkItemEntry[] = [];
  for (const entry of entries) {
    const isSpawn = entry.kind === "activity" && entry.value.kind === "agent" && entry.value.agent?.action === "spawn";
    if (isSpawn) {
      const previous = grouped.at(-1);
      const sameTurn = previous && Boolean(entry.value.turnId) && workItemTurnId(previous) === entry.value.turnId;
      if (sameTurn && previous.kind === "spawns") {
        previous.value.push(entry.value);
      } else if (sameTurn && previous.kind === "activity" && previous.value.kind === "agent" && previous.value.agent?.action === "spawn") {
        grouped[grouped.length - 1] = { kind: "spawns", value: [previous.value, entry.value] };
      } else {
        grouped.push(entry);
      }
      continue;
    }
    if (entry.kind !== "activity" || (entry.value.kind !== "command" && entry.value.kind !== "file")) {
      grouped.push(entry);
      continue;
    }
    const previous = grouped.at(-1);
    const sameTurn = previous && workItemTurnId(previous) === entry.value.turnId;
    if (entry.value.kind === "command") {
      if (sameTurn && previous.kind === "commands") previous.value.push(entry.value);
      else grouped.push({ kind: "commands", value: [entry.value] });
    } else if (sameTurn && previous.kind === "files") {
      previous.value.push(entry.value);
    } else {
      grouped.push({ kind: "files", value: [entry.value] });
    }
  }
  return grouped;
}

export function orderedTimelineEntries(messages: ChatMessage[], activities: Activity[]): WorkItemEntry[] {
  // Messages and activities each arrive in ascending timelineOrder, so a
  // linear two-pointer merge replaces an O(n log n) sort on every delta flush.
  // If either input turns out unsorted, fall back to a full sort.
  const entries: WorkItemEntry[] = [];
  let sorted = true;
  let messageIndex = 0;
  let activityIndex = 0;
  let previousOrder = Number.MIN_SAFE_INTEGER;
  while (messageIndex < messages.length || activityIndex < activities.length) {
    const messageOrder = messageIndex < messages.length ? messages[messageIndex].timelineOrder ?? Number.MAX_SAFE_INTEGER : Infinity;
    const activityOrder = activityIndex < activities.length ? activities[activityIndex].timelineOrder ?? Number.MAX_SAFE_INTEGER : Infinity;
    let next: WorkItemEntry;
    if (messageOrder <= activityOrder) {
      next = { kind: "message", value: messages[messageIndex] };
      messageIndex += 1;
    } else {
      next = { kind: "activity", value: activities[activityIndex] };
      activityIndex += 1;
    }
    const order = entryOrder(next);
    if (order < previousOrder) sorted = false;
    previousOrder = Math.max(previousOrder, order);
    entries.push(next);
  }
  return groupToolRuns(sorted ? entries : entries.sort((left, right) => entryOrder(left) - entryOrder(right)));
}

/** Where the provider folded its own history is a landmark, not a work step,
 * so it survives completed-turn compaction the way user direction does. */
function isCompactionMarker(entry: WorkItemEntry): boolean {
  return entry.kind === "activity" && entry.value.kind === "compaction";
}

/** A generated continuation carries no user direction worth keeping expanded. */
function isContinuationSegment(segment: WorkItemEntry[]): boolean {
  const first = segment[0];
  return first?.kind === "message" && isMythraNoticeMessage(first.value);
}

function compactTurnSegment(segment: WorkItemEntry[], compact: boolean): TimelineEntry[] {
  if (!compact) return segment;
  const users = segment.filter((entry) => entry.kind === "message" && entry.value.role === "user");
  const assistants = segment.filter((entry) => entry.kind === "message" && entry.value.role === "assistant" && !entry.value.streaming);
  // Incomplete turns stay chronological. Steered user messages remain visible,
  // with the work on either side compacted independently in place.
  if (!users.length || (!assistants.length && !isContinuationSegment(segment))) return segment;
  const finalAssistant = assistants.at(-1);
  const output: TimelineEntry[] = [];
  let work: WorkItemEntry[] = [];
  const flushWork = () => {
    if (work.length) output.push({ kind: "work", value: work });
    work = [];
  };
  for (const entry of segment) {
    const staysVisible = entry === finalAssistant
      || isCompactionMarker(entry)
      || (entry.kind === "message" && Boolean(entry.value.questions?.length))
      || (entry.kind === "message" && entry.value.role === "user");
    if (staysVisible) {
      flushWork();
      output.push(entry);
    } else {
      work.push(entry);
    }
  }
  flushWork();
  return output;
}

/**
 * Completed turns retain user direction and the final assistant answer while
 * compacting intervening work. Active, interrupted, and failed turns remain
 * fully chronological.
 */
export function compactCompletedTurns(entries: WorkItemEntry[], running: boolean): TimelineEntry[] {
  const segments: WorkItemEntry[][] = [];
  let segment: WorkItemEntry[] = [];
  let hasUser = false;
  let primaryTurnId: string | undefined;
  const flushSegment = () => {
    if (segment.length) segments.push(segment);
    segment = [];
    hasUser = false;
    primaryTurnId = undefined;
  };
  for (const entry of entries) {
    const turnId = workItemTurnId(entry);
    const isUser = entry.kind === "message" && entry.value.role === "user";
    if (isUser) {
      // User messages are the durable logical boundary. Provider turn ids are
      // normally identical within that boundary, but recovered local-provider
      // processes from older versions can write several ids into one visible
      // run. Splitting on every id leaves all of that completed work expanded.
      // A same-id user message is steering and remains inside the current run.
      const sameRuntimeTurn = hasUser && Boolean(turnId) && turnId === primaryTurnId;
      if (segment.length && (!hasUser || !sameRuntimeTurn)) flushSegment();
      hasUser = true;
      primaryTurnId = turnId;
      segment.push(entry);
      continue;
    }
    // The optimistic opening prompt can be saved just before the runtime turn
    // id returns. Adopt the first tagged work item as this logical run's id so
    // a later steering message still stays in the same segment.
    if (hasUser && !primaryTurnId && turnId) primaryTurnId = turnId;
    segment.push(entry);
  }
  flushSegment();

  return segments.flatMap((turnEntries, index) => {
    let finalAssistant: WorkItemEntry | undefined;
    for (let entryIndex = turnEntries.length - 1; entryIndex >= 0; entryIndex -= 1) {
      const entry = turnEntries[entryIndex];
      if (entry.kind === "message" && entry.value.role === "assistant" && !entry.value.streaming) {
        finalAssistant = entry;
        break;
      }
    }
    const finalStatus = finalAssistant ? workItemTurnStatus(finalAssistant) : undefined;
    const isLastRunningSegment = running && index === segments.length - 1;
    // Runtime-tagged turns compact only around a successful final assistant
    // message. Legacy transcripts retain the prior idle/older-turn fallback.
    // Looking at the final output rather than the first turn id also repairs a
    // saved transcript whose now-retired provider processes interleaved ids.
    // A failed continuation still collapses: it has no user request to read
    // around, and its status lines must not fill the conversation.
    const compact = !isLastRunningSegment && (isContinuationSegment(turnEntries) || Boolean(finalAssistant) && (
      finalStatus === "completed"
      || (!workItemTurnId(finalAssistant!) && !finalStatus)
    ));
    return compactTurnSegment(turnEntries, compact);
  });
}

function workItemIds(entry: WorkItemEntry): string[] {
  return entry.kind === "message" || entry.kind === "activity" ? [entry.value.id] : entry.value.map((activity) => activity.id);
}

export interface TimelineRun { key: string; entries: WorkItemEntry[] }
interface TimelineRuns { list: TimelineRun[]; byKey: Map<string, TimelineRun>; keyById: Map<string, string> }

/** Key for a running turn that has not produced a transcript entry yet. */
const LIVE_RUN_KEY = "live";

interface ActivitySelection {
  runKey: string;
  memberIds: string[];
  /** Actual runtime turn, so the run survives re-keyed or replaced entries. */
  turnId?: string;
  /** Opened from the live line; may adopt the current run until it resolves. */
  live: boolean;
  focusId?: string;
}

function selectionMembers(entries: WorkItemEntry[]): string[] {
  // A few member ids re-find the run if its first entry is re-keyed
  // (optimistic prompt ids) or older history is prepended. Read only those
  // witnesses: a live details window refreshes them on every streamed delta.
  const first: string[] = [];
  firstMembers: for (const entry of entries) {
    if (entry.kind === "message" || entry.kind === "activity") {
      first.push(entry.value.id);
      if (first.length > 8) break;
    } else for (const activity of entry.value) {
      first.push(activity.id);
      if (first.length > 8) break firstMembers;
    }
  }
  if (first.length <= 8) return first;
  const last: string[] = [];
  lastMembers: for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.kind === "message" || entry.kind === "activity") {
      last.push(entry.value.id);
      if (last.length === 4) break;
    } else for (let item = entry.value.length - 1; item >= 0; item -= 1) {
      last.push(entry.value[item].id);
      if (last.length === 4) break lastMembers;
    }
  }
  return [...first.slice(0, 4), ...last.reverse()];
}

function entryHasTurn(entry: WorkItemEntry, turnId: string): boolean {
  return entry.kind === "message" || entry.kind === "activity"
    ? entry.value.turnId === turnId
    : entry.value.some((activity) => activity.turnId === turnId);
}

function runForTurn(runs: TimelineRuns, turnId: string | undefined): TimelineRun | undefined {
  if (!turnId) return undefined;
  for (let index = runs.list.length - 1; index >= 0; index -= 1) {
    if (runs.list[index].entries.some((entry) => entryHasTurn(entry, turnId))) return runs.list[index];
  }
  return undefined;
}

function untagged(entry: WorkItemEntry): boolean {
  return entry.kind === "message" || entry.kind === "activity" ? !entry.value.turnId : entry.value.every((activity) => !activity.turnId);
}

/** Starting a new request can precede its optimistic prompt/runtime id. A
 * completed prior run must not become that new request's activity window. */
function canBeStartingRun(run: TimelineRun): boolean {
  const values = run.entries.flatMap((entry) => entry.kind === "message" || entry.kind === "activity" ? [entry.value] : entry.value);
  // Child work may outlive its parent and stale tool statuses can survive
  // hydration. Neither reopens an explicitly terminal parent turn.
  if (runtimeTurnOutcome(run.entries) !== "unknown") return false;
  if (values.some((value) => ("role" in value && value.streaming) || value.turnStatus === "inProgress"
    || ("kind" in value && ["inProgress", "running", "started", "starting", "pending"].includes(value.status ?? "")))) return true;
  return !values.some((value) => "role" in value && value.role === "assistant"
    && Boolean(value.text.trim() || value.attachments?.length || value.questions?.length));
}

/**
 * The run a live line belongs to. With a known turn, only that turn's run or
 * a still-untagged (optimistic) last run qualifies; a previous turn's
 * history is never relabeled as current work.
 */
function liveRunFor(runs: TimelineRuns, activeTurnId: string | undefined): TimelineRun | undefined {
  const last = runs.list.at(-1);
  const starting = last && canBeStartingRun(last) ? last : undefined;
  if (!activeTurnId) return starting;
  return runForTurn(runs, activeTurnId) ?? (starting?.entries.every(untagged) ? starting : undefined);
}

/** `navigate`: another surface (question, Settings, child thread) owns focus next. */
type ActivityCloseReason = "user" | "approval" | "navigate";

/**
 * Logical runs in original order, segmented exactly like the presentation
 * helper: user direction starts a run; same-turn steering stays inside it.
 * The details window reads these, so hidden work that crossed a visible
 * steer is shown back in its true chronology.
 */
export function timelineRuns(entries: WorkItemEntry[]): TimelineRuns {
  const list: TimelineRun[] = activityTurnSegments(entries).map((segment, index) => ({
    key: workItemId(segment[0]) ?? `run-${index}`, entries: segment,
  }));
  const byKey = new Map<string, TimelineRun>();
  const keyById = new Map<string, string>();
  for (const run of list) {
    byKey.set(run.key, run);
    for (const entry of run.entries) for (const id of workItemIds(entry)) keyById.set(id, run.key);
  }
  return { list, byKey, keyById };
}

/**
 * Chat presentation: user direction, answers and safety stay in chat while
 * each run's routine work folds behind one status line. The live line always
 * sits at the end of the conversation, even before the run has any output.
 */
function presentTimeline(
  ordered: WorkItemEntry[], runs: TimelineRuns, running: boolean, awaiting: "approval" | "input" | null, activeTurnId?: string,
): TimelineEntry[] {
  const output: TimelineEntry[] = [];
  let liveWork: WorkTimelineEntry | undefined;
  let liveWorkIndex = -1;
  for (const entry of compactActivityPresentation(ordered, { running, activeTurnId })) {
    if (entry.kind !== "work") {
      output.push(entry);
      continue;
    }
    const firstId = entry.value[0] ? workItemId(entry.value[0]) : entry.anchorId;
    const runKey = (firstId && runs.keyById.get(firstId)) || runForTurn(runs, entry.turnId)?.key || runs.list.at(-1)?.key || LIVE_RUN_KEY;
    // The helper keeps an idle-but-unfinished current turn as `unknown`
    // work tagged with the actual turn; older unknown history is untagged
    // by that identity and reads as plain settled activity.
    const unconfirmed = !running && entry.state === "unknown" && Boolean(activeTurnId) && entry.turnId === activeTurnId;
    const work: WorkTimelineEntry = { kind: "work", value: entry.value, state: entry.state, runKey, turnId: entry.turnId, unconfirmed,
      ...(entry.completionUnconfirmed ? { completionUnconfirmed: true } : {}) };
    if (entry.state === "running" && running) {
      liveWork = work;
      liveWorkIndex = output.length;
    } else output.push(work);
  }
  const run = liveWork?.runKey ? runs.byKey.get(liveWork.runKey) : liveRunFor(runs, activeTurnId);
  // Sealed output can arrive before the task's running flag settles. Its
  // terminal history row must not acquire a second, synthetic live opener.
  if (running && (liveWork || !activeTurnId || !run || !hasTerminalTurnEvidence(run.entries, activeTurnId))) {
    const live: WorkTimelineEntry = liveWork ?? { kind: "work", value: [], state: "running", runKey: run?.key ?? LIVE_RUN_KEY, turnId: activeTurnId };
    live.live = describeLiveActivity(run?.entries ?? [], { awaiting, activeTurnId });
    // A reply streaming into chat keeps the live line where the run's
    // settled history row will be (above it), so completion only settles
    // that row in place. Without folded work yet, the line follows the reply.
    const tail = output.at(-1);
    const answering = Boolean(liveWork) && tail?.kind === "message" && tail.value.role === "assistant" && !tail.value.questions?.length
      && Boolean(run?.entries.some((entry) => entry.kind === "message" && entry.value === tail.value))
      && (!activeTurnId || tail.value.turnId === activeTurnId);
    if (answering) output.splice(liveWorkIndex, 0, live);
    else output.push(live);
  }
  // Final-only answers have no hidden work, but their skill-load evidence
  // still needs a route into details. Existing work rows already provide it;
  // collect only for runs lacking an opener, rather than rescanning every run.
  const represented = new Set(output.filter((entry): entry is WorkTimelineEntry => entry.kind === "work")
    .map((entry) => entry.runKey));
  const before = new Map<string, WorkTimelineEntry>();
  const after = new Map<string, WorkTimelineEntry>();
  for (const run of runs.list) {
    if (represented.has(run.key)) continue;
    const skillCount = usedSkillsForRun(run.entries).length;
    if (!skillCount) continue;
    const turnId = run.entries.map(workItemTurnId).find(Boolean);
    const { state, completionUnconfirmed } = settledRunPresentationState(run.entries, activeTurnId);
    const row: WorkTimelineEntry = { kind: "work", value: [], runKey: run.key, turnId, state, skillCount,
      unconfirmed: state === "unknown" && Boolean(activeTurnId) && turnId === activeTurnId,
      ...(completionUnconfirmed ? { completionUnconfirmed } : {}) };
    const firstOutput = run.entries.find((entry) => entry.kind !== "message" || entry.value.role !== "user");
    const anchor = firstOutput ?? run.entries.at(-1);
    const id = anchor && workItemId(anchor);
    if (id) (firstOutput ? before : after).set(id, row);
  }
  return output.flatMap((entry) => {
    const id = entry.kind === "work" || entry.kind === "thinking" || entry.kind === "approval" ? undefined : workItemId(entry);
    return [...(id && before.has(id) ? [before.get(id)!] : []), entry,
      ...(id && after.has(id) ? [after.get(id)!] : [])];
  });
}

/** What one commit showed of the live (or unconfirmed) run. */
interface LiveSnapshot {
  hidden: ReadonlySet<string>;
  turns: ReadonlySet<string>;
  visible: ReadonlySet<string>;
  /** Identity witnesses: hydration/paging replaces history and message objects. */
  history?: ThreadHistoryState;
  sample?: ChatMessage;
  /** Ids seen in a replaced transcript during this run; never fresh. */
  settled: ReadonlySet<string>;
}
const NO_IDS: ReadonlySet<string> = new Set();
const NO_LIVE: LiveSnapshot = { hidden: NO_IDS, turns: NO_IDS, visible: NO_IDS, settled: NO_IDS };

/**
 * A completion only reseals the finished turn's own messages; the store's
 * hydrateTask/full-read fallback rebuilds every message object (and usually
 * the history state). Such a commit carries history, not a new answer.
 */
function replacedTranscript(messages: ChatMessage[], history: ThreadHistoryState | undefined, previous: LiveSnapshot): boolean {
  if (previous === NO_LIVE) return false;
  if (history !== previous.history) return true;
  const sample = previous.sample;
  return Boolean(sample && messages.find((message) => message.id === sample.id) !== sample);
}

function liveSnapshot(presented: TimelineEntry[], messages: ChatMessage[], history: ThreadHistoryState | undefined, previous: LiveSnapshot): LiveSnapshot {
  const live = presented.filter((entry): entry is WorkTimelineEntry => entry.kind === "work" && (entry.state === "running" || Boolean(entry.unconfirmed)));
  if (!live.length) return NO_LIVE;
  const hidden = new Set<string>();
  const turns = new Set<string>();
  for (const work of live) {
    if (work.turnId) turns.add(work.turnId);
    for (const item of work.value) if (item.kind === "message" && item.value.role === "assistant") hidden.add(item.value.id);
  }
  const visible = new Set<string>();
  for (const entry of presented) if (entry.kind === "message") visible.add(entry.value.id);
  // The oldest message outside the live turns is untouched by its completion.
  const sample = messages.find((message) => !message.turnId || !turns.has(message.turnId));
  const settled = replacedTranscript(messages, history, previous) ? new Set([...previous.settled, ...hidden]) : previous.settled;
  return { hidden, turns, visible, history, sample, settled };
}

/** Genuine completed-answer evidence; untagged legacy answers stay eligible. */
function completedFinalAnswer(message: ChatMessage): boolean {
  if (message.role !== "assistant" || message.streaming || (message.phase && message.phase !== "final")) return false;
  return message.turnStatus === "completed" || (message.turnStatus === undefined && message.turnId === undefined);
}

/**
 * Output that the previous commit kept inside the live run (or that arrives
 * sealed for a turn that was live) and is now shown in chat. Every arrival
 * pauses following; only completed final answers also get the reveal.
 * Replaced (hydrated or paged) history never animates. If it also delivers
 * the answer to the run the reader was watching, it still pauses following.
 */
interface Arrivals { arrived: ReadonlySet<string>; reveal: ReadonlySet<string> }
const NO_ARRIVALS: Arrivals = { arrived: NO_IDS, reveal: NO_IDS };

function liveArrivals(presented: TimelineEntry[], messages: ChatMessage[], history: ThreadHistoryState | undefined, previous: LiveSnapshot): Arrivals {
  if (previous === NO_LIVE) return NO_ARRIVALS;
  const replaced = replacedTranscript(messages, history, previous);
  const arrived = new Set<string>();
  const reveal = new Set<string>();
  for (const entry of presented) {
    if (entry.kind !== "message" || entry.value.role !== "assistant" || entry.value.streaming) continue;
    const { id, turnId } = entry.value;
    if (!previous.hidden.has(id) && !(turnId && previous.turns.has(turnId) && !previous.visible.has(id))) continue;
    arrived.add(id);
    if (!replaced && !previous.settled.has(id) && completedFinalAnswer(entry.value)) reveal.add(id);
  }
  return arrived.size ? { arrived, reveal } : NO_ARRIVALS;
}

const QUESTION_APPROVAL_METHODS = new Set(["item/tool/requestUserInput", "cursor/ask_question", "mcpServer/elicitation/request"]);

/** Whether this thread is blocked on the user, so status never implies progress. */
function awaitingUser(approvals: PendingApproval[] | undefined): "approval" | "input" | null {
  let input = false;
  for (const approval of approvals ?? []) {
    if (approval.method === "item/tool/requestUserInput" && approval.params.isBlocking === false) continue;
    const question = QUESTION_APPROVAL_METHODS.has(approval.method)
      || (approval.method === "claude/can_use_tool" && approval.params.tool_name === "AskUserQuestion");
    if (!question) return "approval";
    input = true;
  }
  return input ? "input" : null;
}

function textFromCodeNode(node: ReactNode): string {
  const child = Children.toArray(node)[0];
  if (!isValidElement<{ children?: ReactNode }>(child)) return String(node ?? "");
  return String(child.props.children ?? "").replace(/\n$/, "");
}

/**
 * "Copied" only appears once the clipboard write actually resolved — a failed
 * write shows nothing rather than a false confirmation. The reset timer is
 * cleared on unmount so it cannot fire into an unmounted row.
 */
function useCopyFeedback(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  const copy = useCallback((text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      if (!mountedRef.current) return;
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1200);
    }).catch(() => {});
  }, []);
  return [copied, copy];
}

/**
 * Markdown links must never navigate the webview itself away from the app.
 * http(s) destinations open in the system browser; anything else is inert.
 */
function MarkdownLink({ href, children, node }: { href?: string; children?: ReactNode; node?: Element }) {
  const skillNavigation = useContext(SkillNavigation);
  const environment = useTimelineEnvironment();
  const canOpen = environment.canOpenSkills;
  const path = node?.properties["data-skill-path"];
  const name = node?.properties["data-skill-name"];
  const disabled = node?.properties["data-skill-disabled"];
  const missing = node?.properties["data-skill-missing"];
  if (typeof path === "string" && typeof name === "string") {
    if (missing) return <span className="message-skill-mention unavailable" title={`@${name} is unavailable in the selected skills folder`}>{children}</span>;
    return <a href="#skills" className="message-skill-mention"
      title={`${environment.skillLinkTitle?.(name) ?? `Open @${name} in Settings · Skills`}${disabled ? " (disabled)" : ""}`}
      onClick={(event) => { event.preventDefault(); if (canOpen) skillNavigation?.onOpenSkill?.(path); }}
    ><InsideMarkdownLink.Provider value>{children}</InsideMarkdownLink.Provider></a>;
  }
  const external = Boolean(href && /^https?:\/\//i.test(href));
  // Content from another device can't open anything here, but it can be read.
  if (!environment.openExternalUrl || (href && environment.canOpenLink?.(href) === false)) {
    const label = typeof children === "string" ? children : Array.isArray(children) && children.length === 1 ? children[0] : null;
    return <span className="message-inert-link">{children}{href && href !== label ? ` (${href})` : null}</span>;
  }
  return (
    <a
      href={href}
      title={external ? href : undefined}
      onClick={(event) => {
        event.preventDefault();
        if (external && href) void environment.openExternalUrl?.(href);
      }}
    >
      <InsideMarkdownLink.Provider value>{children}</InsideMarkdownLink.Provider>
      {external && <ArrowUpRight className="md-external" size={12} aria-hidden="true" />}
    </a>
  );
}

const FlushStreamingDisplay = createContext<(() => void) | undefined>(undefined);
export type StreamingPresentation = "smooth" | "lines";
/**
 * Set only around the Work history window: its assistant messages reveal
 * complete lines. While a search is active they show everything received at
 * once, so matches always refer to text that is actually on screen.
 */
const WorkHistoryStreaming = createContext<{ presentation: StreamingPresentation; immediate: boolean } | undefined>(undefined);
const WORK_HISTORY_STREAMING = { presentation: "lines", immediate: false } as const;
const WORK_HISTORY_SEARCHING = { presentation: "lines", immediate: true } as const;
const SkillNavigation = createContext<{ skills: LocalSkill[]; onOpenSkill?: (path: string) => void } | undefined>(undefined);
const NO_SKILLS: LocalSkill[] = [];
const InsideCodeBlock = createContext(false);
const InsideMarkdownLink = createContext(false);

/** An image inside a link leaves the click to the link. */
function TimelineMarkdownImage(props: ComponentProps<typeof MarkdownImage>) {
  return <MarkdownImage {...props} linked={useContext(InsideMarkdownLink)} />;
}

/** Copying a table shows all received text first, as a code block's Copy does. */
function TimelineMarkdownTable(props: ComponentProps<typeof MarkdownTable>) {
  return <MarkdownTable {...props} flushDisplay={useContext(FlushStreamingDisplay)} />;
}

function MarkdownCode({ children, className }: { children?: ReactNode; className?: string }) {
  const block = useContext(InsideCodeBlock);
  const linked = useContext(InsideMarkdownLink);
  const text = typeof children === "string" ? children : "";
  const parts = !block && !className ? inlinePathParts(text) : null;
  // A fenced block with a language is coloured by the shared tokenizer (the
  // diff viewer's); its text content, which Copy reads, stays exactly the code.
  const fence = block && className ? /(?:^|\s)language-([^\s]+)/.exec(className)?.[1] : undefined;
  if (fence && typeof children === "string") return <code className={className}><HighlightedCode code={children} language={fence} /></code>;
  if (parts === null) return <code className={className}>{children}</code>;
  return <InlinePath text={text} parts={parts} linked={linked} />;
}

function InlinePath({ text, parts, linked }: { text: string; parts: InlinePathParts; linked: boolean }) {
  const [copied, copy] = useCopyFeedback();
  return <span className={`inline-path${linked ? " inline-path-linked" : ""}`} title={text}>
    <code aria-label={text}><span className="inline-path-directory"><span className="inline-path-prefix">{parts.prefix}</span><span className={`inline-path-middle${parts.middleLabel ? " inline-path-middle-abbreviated" : ""}`} data-label={parts.middleLabel}><span>{parts.middle}</span></span></span><span className="inline-path-destination">{parts.destination}</span></code>
    {!linked && <button type="button" className="inline-path-copy" aria-label={copied ? "Path copied" : "Copy full path"} title={copied ? "Copied" : "Copy full path"} onClick={() => copy(text)}>
      {copied ? <Check size={12} /> : <Clipboard size={12} />}
    </button>}
  </span>;
}

const CODE_LANGUAGE_LABELS: Record<string, string> = {
  bash: "Shell", sh: "Shell", shell: "Shell", zsh: "Shell", console: "Shell", ps1: "PowerShell", powershell: "PowerShell",
  js: "JavaScript", javascript: "JavaScript", jsx: "JSX", mjs: "JavaScript", cjs: "JavaScript",
  ts: "TypeScript", typescript: "TypeScript", tsx: "TSX",
  py: "Python", python: "Python", rb: "Ruby", ruby: "Ruby", rs: "Rust", rust: "Rust", go: "Go",
  json: "JSON", jsonc: "JSON", yaml: "YAML", yml: "YAML", toml: "TOML", md: "Markdown", markdown: "Markdown",
  html: "HTML", css: "CSS", scss: "SCSS", sql: "SQL", swift: "Swift", kotlin: "Kotlin", kt: "Kotlin",
  java: "Java", c: "C", cpp: "C++", "c++": "C++", cs: "C#", csharp: "C#", php: "PHP", diff: "Diff", patch: "Diff",
  xml: "XML", dockerfile: "Dockerfile", docker: "Dockerfile", text: "", plaintext: "", txt: "",
};

/** The fenced block's language ("```ts"), as a short readable label, or null. */
function codeLanguageLabel(children: ReactNode): string | null {
  const child = Array.isArray(children) ? children.find(isValidElement) : children;
  if (!isValidElement<{ className?: string }>(child)) return null;
  const match = /(?:^|\s)language-([^\s]+)/.exec(child.props.className ?? "");
  if (!match) return null;
  const raw = match[1].toLowerCase();
  if (raw in CODE_LANGUAGE_LABELS) return CODE_LANGUAGE_LABELS[raw] || null;
  return raw.length <= 24 ? raw : null;
}

function CodePre({ children }: { children?: ReactNode }) {
  const [copied, copy] = useCopyFeedback();
  const text = textFromCodeNode(children);
  const preRef = useRef<HTMLPreElement>(null);
  const flushDisplay = useContext(FlushStreamingDisplay);
  const language = codeLanguageLabel(children);
  // A one-line shell command (B.5 #78) is a compact command row with Copy
  // always at hand, not a full block with a header for `npm test`.
  const command = language === "Shell" && text.trim().length > 0 && text.trim().length <= 160 && !text.trim().includes("\n");
  const header = language && !command;
  return (
    <div className={`code-block${header ? " has-header" : ""}${command ? " is-command" : ""}`}>
      {header && <div className="code-block-header"><span className="code-block-language">{language}</span></div>}
      <button
        className="code-copy"
        onClick={() => {
          flushDisplay?.();
          // A completed response may still have a short presentation tail.
          // Copy all received code, not an artificially shortened snapshot.
          copy(preRef.current?.textContent?.replace(/\n$/, "") ?? text);
        }}
        title="Copy code"
      >
        {copied ? <Check size={12} /> : <Clipboard size={12} />}
        {copied ? "Copied" : "Copy"}
      </button>
      <InsideCodeBlock.Provider value><pre ref={preRef}>{children}</pre></InsideCodeBlock.Provider>
    </div>
  );
}

/** ```html-render in an assistant reply is a live view; every other fence is code. */
function MarkdownPre({ children, node }: { children?: ReactNode; node?: Element }) {
  const view = useHtmlRenderFence(children, node);
  if (!view) return <CodePre>{children}</CodePre>;
  return <HtmlRenderBlock code={view.code} complete={view.complete}
    source={<CodePre><MarkdownCode className="language-html">{view.code}</MarkdownCode></CodePre>} />;
}

const MARKDOWN_COMPONENTS = { pre: MarkdownPre, a: MarkdownLink, code: MarkdownCode, table: TimelineMarkdownTable, th: MarkdownTh, td: MarkdownTd, img: TimelineMarkdownImage };
const REASONING_MARKDOWN_COMPONENTS = { a: MarkdownLink, table: TimelineMarkdownTable, th: MarkdownTh, td: MarkdownTd, img: TimelineMarkdownImage };
const DEFAULT_MARKDOWN_PLUGINS = [remarkGfm, remarkAlerts];
// Model-authored soft newlines are intentional line breaks (for example, poetry).
const ASSISTANT_MARKDOWN_PLUGINS = [remarkGfm, remarkAlerts, remarkBreaks];

const MarkdownBlock = memo(function MarkdownBlock({ text, plugins }: { text: string; plugins: NonNullable<MarkdownOptions["remarkPlugins"]> }) {
  return <Markdown remarkPlugins={plugins} components={MARKDOWN_COMPONENTS} urlTransform={markdownUrlTransform}>{text}</Markdown>;
});

const MessageMarkdown = memo(function MessageMarkdown({ text, rootRef, assistant = false }: { text: string; rootRef?: Ref<HTMLDivElement>; assistant?: boolean }) {
  // A streaming reply grows at its end. Rendering it as independent top-level
  // blocks keeps finished blocks memoized, so each frame re-parses only the
  // block still arriving instead of the whole reply. The "\n" between blocks
  // is the text node a single parse places there, keeping the DOM identical.
  const blocks = useMemo(() => assistant ? splitMarkdownBlocks(text) : null, [assistant, text]);
  return (
    <div className="message-text rich-markdown" ref={rootRef}>
      {blocks
        ? blocks.map((block, index) => <Fragment key={index}>{index > 0 && "\n"}<HtmlRenderSource.Provider value={block}><MarkdownBlock text={block} plugins={ASSISTANT_MARKDOWN_PLUGINS} /></HtmlRenderSource.Provider></Fragment>)
        : <Markdown remarkPlugins={DEFAULT_MARKDOWN_PLUGINS} components={MARKDOWN_COMPONENTS} urlTransform={markdownUrlTransform}>{text}</Markdown>}
    </div>
  );
});

const UserMessageMarkdown = memo(function UserMessageMarkdown({ text, references }: { text: string; references?: SkillReference[] }) {
  const navigation = useContext(SkillNavigation);
  const plugins = useMemo<NonNullable<MarkdownOptions["remarkPlugins"]>>(() => navigation?.skills.length || references !== undefined
    ? [...DEFAULT_MARKDOWN_PLUGINS, [remarkSkillMentions, { text, skills: navigation?.skills ?? NO_SKILLS, references }]]
    : DEFAULT_MARKDOWN_PLUGINS, [text, navigation?.skills, references]);
  return <div className="message-text rich-markdown"><Markdown remarkPlugins={plugins} components={MARKDOWN_COMPONENTS} urlTransform={markdownUrlTransform}>{text}</Markdown></div>;
});

/**
 * Format assistant output while it is arriving. Deferring the accumulated
 * text lets React abandon obsolete intermediate parses when tokens arrive
 * faster than the Markdown tree can be built, while still presenting the
 * newest completed render instead of falling back to plain text until the
 * whole response finishes.
 *
 * `presentation` defaults to "smooth" except inside Work history ("lines").
 * `revealOnMount` (main chat only) plays the one-shot completion reveal when
 * this component first mounts with a freshly completed answer.
 * `revealImmediate` shows a running reveal in full at once (search, copy).
 */
export function AssistantMessageMarkdown({ text, streaming, presentation, revealOnMount = false, revealImmediate = false, timingRowId }: {
  text: string; streaming: boolean; presentation?: StreamingPresentation; revealOnMount?: boolean; revealImmediate?: boolean;
  /** The chat row's message id, for first-token diagnostics only. */
  timingRowId?: string;
}) {
  const workHistory = useContext(WorkHistoryStreaming);
  const mode = presentation ?? workHistory?.presentation ?? "smooth";
  const immediate = workHistory?.immediate ?? false;
  const receiving = streaming && !immediate;
  const [pacedText, setPacedText] = useState<string | null>(null);
  const [immediateText, setImmediateText] = useState<string | null>(null);
  const deferredText = useDeferredValue(pacedText ?? text);
  const presenting = !immediate && (streaming || pacedText !== null);
  const candidateText = immediate || immediateText === text ? text : presenting ? deferredText : text;
  // Leaving search hands display back to a new pacer whose deferred first
  // render can trail what search showed; never rewind already-shown text.
  const lastShown = useRef("");
  const shownText = (mode === "lines" || workHistory) && candidateText.length < lastShown.current.length
    && lastShown.current.startsWith(candidateText) && text.startsWith(lastShown.current) ? lastShown.current : candidateText;
  const rootRef = useRef<HTMLDivElement>(null);
  const pacerRef = useRef<StreamingTextPacer | null>(null);
  const fadeRef = useRef<StreamingTextFade | null>(null);
  const pacerMode = useRef<StreamingPresentation>(mode);
  const fadeMode = useRef<StreamingPresentation>(mode);
  const wasStreaming = useRef(false);
  const wasReceiving = useRef(false);
  // Latched at mount: later renders (and StrictMode's effect replay, which
  // keeps this state) can neither start nor replay a reveal.
  const [revealAtMount] = useState(() => revealOnMount && !streaming);
  const revealRef = useRef<CompletionReveal | null>(null);
  const revealText = useRef(text);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!revealAtMount || !root) return;
    const reveal = createCompletionReveal(root, () => root.closest("[data-flow-timeline]")?.getBoundingClientRect() ?? null);
    revealRef.current = reveal;
    return () => {
      reveal.dispose();
      if (revealRef.current === reveal) revealRef.current = null;
    };
  }, [revealAtMount]);
  // Search, copy or an authoritative correction must show the complete text
  // now. (Losing fresh eligibility on a later render does not end it.)
  useLayoutEffect(() => {
    if (revealImmediate || text !== revealText.current) revealRef.current?.finish();
  }, [revealImmediate, text]);
  const finishReveal = useCallback(() => revealRef.current?.finish(), []);
  useLayoutEffect(() => () => {
    pacerRef.current?.dispose();
    pacerRef.current = null;
    fadeRef.current?.dispose();
    fadeRef.current = null;
    wasStreaming.current = false;
    wasReceiving.current = false;
  }, []);
  useLayoutEffect(() => {
    if (receiving && rootRef.current) {
      if (!wasReceiving.current || pacerMode.current !== mode) {
        pacerRef.current?.dispose();
        setPacedText(text);
        pacerMode.current = mode;
        pacerRef.current = (mode === "lines" ? createLineStreamingTextPacer : createStreamingTextPacer)(rootRef.current, text, setPacedText, () => setPacedText(null));
      } else pacerRef.current?.update(text);
    } else if (wasReceiving.current && !immediate) {
      // The provider/task is already finished. Let only its bounded visual
      // tail drain, avoiding a final block-sized jump; stored/copy text is full.
      pacerRef.current?.update(text);
      pacerRef.current?.finish();
    } else {
      // Includes search starting mid-stream: drop the held tail, show all.
      pacerRef.current?.dispose();
      pacerRef.current = null;
      setPacedText(null);
    }
    wasReceiving.current = receiving;
  }, [text, streaming, receiving, immediate, mode]);
  useLayoutEffect(() => {
    lastShown.current = shownText;
    if (immediate) {
      // A search reveal is not an arrival; nothing fades during search.
      fadeRef.current?.dispose();
      fadeRef.current = null;
      wasStreaming.current = false;
      return;
    }
    if (presenting && (!wasStreaming.current || fadeMode.current !== mode) && rootRef.current) {
      fadeRef.current?.dispose();
      fadeMode.current = mode;
      fadeRef.current = createStreamingTextFade(rootRef.current, mode === "lines" ? { grouping: "lines" } : { lead: STREAMING_TEXT_LEAD });
    }
    wasStreaming.current = presenting;
    fadeRef.current?.update(shownText);
    if (!presenting) fadeRef.current?.finish();
  }, [shownText, presenting, immediate, mode]);
  // First-token diagnostics: the first assistant text committed to the DOM.
  useLayoutEffect(() => {
    if (shownText) noteAssistantTextRendered(rootRef.current, timingRowId);
  }, [shownText, timingRowId]);
  const flushForCopy = useCallback(() => {
    flushSync(() => {
      pacerRef.current?.flush();
      setPacedText(streaming ? text : null);
      setImmediateText(text);
    });
  }, [text, streaming]);
  // Keep the same Markdown DOM through the bounded completion tail. History
  // mounts create no controllers and show their complete text immediately.
  return <FlushStreamingDisplay.Provider value={presenting ? flushForCopy : finishReveal}>
    <HtmlRenderStreaming.Provider value={presenting}><MessageMarkdown text={shownText} rootRef={rootRef} assistant /></HtmlRenderStreaming.Provider>
  </FlushStreamingDisplay.Provider>;
}

/**
 * A Claude steer the CLI has queued but not read yet. Claude reads steering
 * between steps, so while its sub-agents run in the foreground the steer
 * can wait for them. "Send now" requests a targeted interruption of that
 * step; only the message lifecycle confirms that Claude read the steer.
 */
function QueuedSteerStatus({ message }: { message: ChatMessage }) {
  const environment = useTimelineEnvironment();
  const matchesMessage = (candidate: ChatMessage) => candidate.role === "user"
    && candidate.turnId === message.turnId && candidate.steerRuntimeId === message.steerRuntimeId
    && (candidate.id === message.id || candidate.clientMessageId === message.id
      || (Boolean(message.clientMessageId) && (candidate.id === message.clientMessageId || candidate.clientMessageId === message.clientMessageId)));
  // A history row must never acquire the selected conversation's current
  // turn merely because navigation or a new turn changed global selection.
  const threadId = useTimelineTask((state) => {
    const selected = state.activeThreadId;
    return selected && state.tasks[selected]?.messages.some(matchesMessage) ? selected : undefined;
  });
  const running = useTimelineTask((state) => Boolean(threadId && message.turnId
    && state.tasks[threadId]?.status === "running" && state.tasks[threadId]?.activeTurnId === message.turnId));
  const agentsWorking = useTimelineTask((state) => Boolean(threadId && state.tasks[threadId]?.agents?.some((agent) =>
    agent.runtime === "claude" && agent.rootTurnId === message.turnId && isActiveAgentRecord(agent.status))));
  const deliveringRef = useRef(false);
  const [delivering, setDelivering] = useState(false);
  const [requested, setRequested] = useState(false);
  const [failure, setFailure] = useState("");
  if (environment.QueuedSteer) return <environment.QueuedSteer message={message} />;
  if (environment.queuedSteerLabel) return <div className="message-steer-status queued" role="status"><Clock size={12} aria-hidden="true" />{environment.queuedSteerLabel}</div>;
  if (!running) {
    return (
      <div className="message-steer-status unconfirmed" role="status" title="Claude has not confirmed reading this message in its original turn. Inspect the conversation before sending it again.">
        <AlertTriangle size={12} aria-hidden="true" />
        Steer reading unconfirmed
      </div>
    );
  }
  const deliverNow = async () => {
    if (!environment.deliverSteerNow || !threadId || !message.turnId || !message.steerRuntimeId || deliveringRef.current || requested) return;
    const state = environment.tasks?.getState();
    if (!state) return;
    const task = state.tasks[threadId];
    if (state.activeThreadId !== threadId || task?.status !== "running" || task.activeTurnId !== message.turnId
      || !task.messages.some((candidate) => matchesMessage(candidate) && candidate.steerStatus === "queued")) return;
    deliveringRef.current = true;
    setDelivering(true);
    setFailure("");
    try {
      await environment.deliverSteerNow?.(threadId, message.turnId, message.steerRuntimeId);
      setRequested(true);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : String(reason));
    } finally {
      deliveringRef.current = false;
      setDelivering(false);
    }
  };
  return (
    <div className="message-steer-status queued" role="status" title={agentsWorking
      ? "Claude reads new messages between steps. Its sub-agents are still working."
      : "Claude reads new messages between steps. This message is queued for a later step."}>
      <Clock size={12} aria-hidden="true" />
      {delivering ? "Requesting delivery…" : requested ? "Delivery requested; waiting for Claude to read"
        : agentsWorking ? "Queued while Claude's sub-agents work" : "Waiting for Claude's next step"}
      {environment.deliverSteerNow && message.steerRuntimeId && !requested && (
        <button type="button" className="message-steer-now" disabled={delivering} aria-busy={delivering}
          title="Interrupt Claude's current step so it can read this message. Sub-agents may continue in the background."
          onClick={() => void deliverNow()}>
          {failure ? "Retry send now" : "Send now"}
        </button>
      )}
      {failure && <span className="message-steer-error" role="alert">Could not request delivery: {failure}</span>}
    </div>
  );
}

/** Where a row sits in its turn (P7/P11): header, prompt, and whether it ends the turn. Primitives only, so memoized rows hold. */
export interface TurnSlot {
  /** First assistant-side row of a turn: draws the turn header. */
  head?: boolean;
  /** Turn time (first reply, else the prompt), model and effort, when recorded. */
  at?: number;
  model?: string;
  effort?: string;
  /** The turn's prompt, for E (edit). */
  prompt?: string;
  /** The prompt row's id, for Retry (which resends its text and images). */
  promptId?: string;
  /** Guidance was steered into the turn while it ran: Retry can't replay it. */
  steered?: boolean;
  /** The last reply of its turn: carries the turn's actions. */
  last?: boolean;
  /** Part of the newest turn: actions stay visible. */
  latest?: boolean;
  changedFiles?: boolean;
  runKey?: string;
  turnId?: string;
}

const NO_SLOT: TurnSlot = {};

/** Guidance sent into a running turn: part of that turn, not a new one. */
function isSteerRow(entry: TimelineEntry): boolean {
  return entry.kind === "message" && entry.value.role === "user" && Boolean(entry.value.steerStatus);
}

function isUserTurnStart(entry: TimelineEntry): boolean {
  return entry.kind === "message" && entry.value.role === "user" && !isMythraNoticeMessage(entry.value) && !entry.value.steerStatus;
}

function entryChangesFiles(entry: TimelineEntry): boolean {
  if (entry.kind === "files") return true;
  if (entry.kind === "activity") return entry.value.kind === "file";
  if (entry.kind !== "work") return false;
  return entry.value.some((item) => item.kind === "files" || (item.kind === "activity" && item.value.kind === "file"));
}

/** One pass over the presented rows: turn boundaries, headers and the reply that ends each turn. */
export function turnSlots(entries: readonly TimelineEntry[]): TurnSlot[] {
  const slots: TurnSlot[] = entries.map(() => NO_SLOT);
  let start = 0;
  const close = (end: number, prompt: ChatMessage | undefined, latest: boolean) => {
    let head = -1;
    let last = -1;
    let at: number | undefined;
    let changedFiles = false;
    let runKey: string | undefined;
    let steered = false;
    for (let index = start; index < end; index += 1) {
      const entry = entries[index];
      if (isUserTurnStart(entry)) continue;
      if (isSteerRow(entry)) { steered = true; continue; }
      if (head < 0) head = index;
      if (entry.kind === "message" && entry.value.role === "assistant") {
        last = index;
        at ??= entry.value.createdAt;
      }
      if (entry.kind === "work") runKey ??= entry.runKey;
      changedFiles ||= entryChangesFiles(entry);
    }
    at ??= prompt?.createdAt;
    if (head >= 0) slots[head] = { head: true, at, model: prompt?.model, effort: prompt?.effort, latest };
    if (last >= 0) {
      slots[last] = {
        ...(last === head ? slots[head] : { latest }), last: true, prompt: prompt?.text, promptId: prompt?.id, steered, changedFiles, runKey,
        turnId: (entries[last] as { value: ChatMessage }).value.turnId,
      };
    }
  };
  let prompt: ChatMessage | undefined;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!isUserTurnStart(entry)) continue;
    close(index, prompt, false);
    start = index;
    prompt = (entry as { value: ChatMessage }).value;
  }
  close(entries.length, prompt, true);
  // The newest prompt and its rows read as current too.
  for (let index = start; index < entries.length; index += 1) {
    if (isUserTurnStart(entries[index]) || isSteerRow(entries[index])) slots[index] = { latest: true };
  }
  return slots;
}

const sameSlot = (left: TurnSlot, right: TurnSlot) => {
  const keys = Object.keys(left) as (keyof TurnSlot)[];
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
};

/** turnSlots with stable identities: an unchanged slot keeps its object, so
 * memoized reply rows of other turns skip re-rendering while one streams. */
function useStableTurnSlots(entries: readonly TimelineEntry[]): TurnSlot[] {
  const previous = useRef(new Map<string, TurnSlot>());
  return useMemo(() => {
    const byKey = new Map<string, TurnSlot>();
    const slots = turnSlots(entries).map((slot, index) => {
      if (slot === NO_SLOT) return slot;
      const key = timelineEntryKey(entries[index], index);
      const prior = previous.current.get(key);
      const kept = prior && sameSlot(prior, slot) ? prior : slot;
      byKey.set(key, kept);
      return kept;
    });
    previous.current = byKey;
    return slots;
  }, [entries]);
}

/** One header per assistant turn (P7): provider, model and effort, and when it ran. */
const TurnHeader = memo(function TurnHeader({ provider, at, model, effort }: { provider: Provider; at?: number; model?: string; effort?: string }) {
  const meta = [modelLabel(model), effortLabel(effort)].filter(Boolean).join(" · ");
  return <div className="turn-header">
    <span className="turn-header-mark"><ProviderMark provider={provider} size={20} /></span>
    <span className="turn-header-name">{providerName(provider)}</span>
    {meta && <span className="turn-header-meta">{meta}</span>}
    {at !== undefined && <Tooltip content={turnTimeFull(at)}>
      <time className="turn-header-time ui-num" dateTime={new Date(at).toISOString()}>{turnTime(at)}</time>
    </Tooltip>}
  </div>;
});

const USER_CLAMP_LINES = 12;

/** The prompt's bubble: images on top, text clamped past twelve lines. */
function UserBubble({ message, attachments, searching = false }: { message: ChatMessage; attachments: NonNullable<ChatMessage["attachments"]>; searching?: boolean }) {
  const textRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const long = message.text.length > 600 || message.text.split("\n").length > USER_CLAMP_LINES;
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!long || !element) { setOverflows(false); return; }
    const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 22;
    setOverflows(element.scrollHeight > lineHeight * USER_CLAMP_LINES + 4);
  }, [long, message.text]);
  // ⌘F opens every prompt, so a match past the twelfth line can be marked.
  const clamped = overflows && !expanded && !searching;
  const hasText = message.text.trim() !== "";
  return <div className={`message-body${attachments.length ? " has-attachments" : ""}${attachments.length && !hasText ? " is-media-only" : ""}`}>
    {attachments.length > 0 && <div className="message-image-previews" data-count={attachments.length} aria-label="Attached images">
      {attachments.map((attachment) => <MessageImagePreview key={attachment.path} path={attachment.path} name={attachment.name} />)}
    </div>}
    {hasText && <div ref={textRef} className={`message-bubble-text${clamped ? " is-clamped" : ""}`}>
      <UserMessageMarkdown text={message.text} references={message.skillReferences} />
    </div>}
    {overflows && <button type="button" className="message-bubble-more" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
      {expanded ? "Show less" : "Show more"}
    </button>}
  </div>;
}

/** The plain text a reader sees (Markdown syntax removed), from the rendered reply. */
function renderedText(root: HTMLElement | null, fallback: string): string {
  const text = root?.querySelector<HTMLElement>(".message-text")?.innerText;
  return text?.trim() ? text.replace(/\n{3,}/g, "\n\n").trim() : fallback;
}

interface AssistantActionsProps {
  message: ChatMessage;
  bodyRef: { current: HTMLDivElement | null };
  slot: TurnSlot;
  running: boolean;
  openFeedback: MessageFeedbackOpener;
  onCopied: () => void;
  onRetry?: (promptId: string) => void;
  onOpenRun?: (runKey: string, opener: HTMLElement | null) => void;
}

/** Copy, Retry, Feedback and more, under the reply (P11). Always shown on the newest turn. */
function AssistantActions({ message, bodyRef, slot, running, openFeedback, onCopied, onRetry, onOpenRun }: AssistantActionsProps) {
  const [copied, copy] = useCopyFeedback();
  const [confirming, setConfirming] = useState(false);
  const review = useContext(TimelineRunReview);
  const retry = onRetry && slot.promptId && !slot.steered ? () => { setConfirming(false); onRetry(slot.promptId!); } : undefined;
  const checkpoint = review?.fork && slot.turnId
    ? review.checkpoints.find((item) => item.threadId === review.threadId && item.turnId === slot.turnId && item.status !== "safety") : undefined;
  return <div className="message-actions" role="group" aria-label="Reply actions">
    <Button variant="ghost" size="sm" icon={copied ? Check : Clipboard} onClick={() => { onCopied(); copy(message.text); }} title="Copy this reply as Markdown">
      {copied ? "Copied" : "Copy"}
    </Button>
    {retry && <Button variant="ghost" size="sm" icon={RotateCcw} disabled={running} aria-expanded={slot.changedFiles ? confirming : undefined}
      title={running ? "Available when the current run ends" : "Send this turn’s prompt and images again"}
      onClick={() => slot.changedFiles ? setConfirming((value) => !value) : retry()}>Retry</Button>}
    {!retry && onRetry && slot.promptId && slot.steered && <Button variant="ghost" size="sm" icon={RotateCcw} disabled
      title="This turn was steered while it ran, and Retry can’t replay that. Edit the prompt instead.">Retry</Button>}
    {openFeedback && <Button variant="ghost" size="sm" icon={MessageSquarePlus}
      // Keep a selection inside this reply so the note cites just that part.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => openFeedback(event.currentTarget)}
      title="Add feedback on the selected text, or on this whole reply">Feedback</Button>}
    <Menu label="More reply actions" placement="bottom" align="start" trigger={(props) => <IconButton {...props} size="sm" icon={Ellipsis} label="More" />}>
      <MenuItem icon={Clipboard} onSelect={() => { onCopied(); copy(message.text); }}>Copy as Markdown</MenuItem>
      <MenuItem icon={Clipboard} onSelect={() => { onCopied(); copy(renderedText(bodyRef.current, message.text)); }}>Copy as plain text</MenuItem>
      {review?.fork && <MenuItem icon={GitFork} disabled={!checkpoint || running} reason={running ? "Available when the current run ends" : "No checkpoint was saved for this turn"}
        onSelect={() => checkpoint && review.fork?.(checkpoint)}>Fork thread from here</MenuItem>}
      {onOpenRun && slot.runKey && <MenuItem icon={Maximize2} onSelect={() => onOpenRun(slot.runKey!, null)}>Open full activity</MenuItem>}
    </Menu>
    {confirming && retry && <span className="message-retry-confirm" role="group" aria-label="Confirm retry">
      <span>Retry will run again on top of the current files. Continue?</span>
      <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
      <Button variant="secondary" size="sm" onClick={retry}>Retry</Button>
    </span>}
  </div>;
}

interface MessageRowProps {
  message: ChatMessage; provider: Provider; onEdit?: (text: string) => void; revealOnMount?: boolean; searching?: boolean;
  slot?: TurnSlot; running?: boolean; onRetry?: (promptId: string) => void; onOpenRun?: (runKey: string, opener: HTMLElement | null) => void;
}
export const MessageRow = memo(function MessageRow(props: MessageRowProps) {
  const Feedback = useTimelineEnvironment().Feedback;
  return Feedback ? <Feedback message={props.message}>{(openFeedback) => <MessageRowContent {...props} openFeedback={openFeedback} />}</Feedback>
    : <MessageRowContent {...props} openFeedback={null} />;
});

/** Single-key turn shortcuts (P11): C copies, E edits the prompt; never while typing. */
function turnKey(event: ReactKeyboardEvent<HTMLElement>, actions: { copy?: () => void; edit?: () => void }) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.defaultPrevented) return;
  const target = event.target as HTMLElement;
  if (target.closest("input, textarea, select, [contenteditable='true'], [role='menu']")) return;
  const run = event.key === "c" || event.key === "C" ? actions.copy : event.key === "e" || event.key === "E" ? actions.edit : undefined;
  if (!run) return;
  event.preventDefault();
  run();
}

const MessageRowContent = memo(function MessageRowContent({ message, provider, onEdit, revealOnMount = false, searching = false, openFeedback, slot = NO_SLOT, running = false, onRetry, onOpenRun }: MessageRowProps & { openFeedback: MessageFeedbackOpener }) {
  const environment = useTimelineEnvironment();
  const skillNavigation = useContext(SkillNavigation);
  const dependencies = message.role === "user" && <SkillDependencyDetails report={message.skillDependencies} skills={skillNavigation?.skills} onOpenSkill={environment.canOpenSkills ? skillNavigation?.onOpenSkill : undefined} mode="history" />;
  const [copied, copy] = useCopyFeedback();
  // Copying the whole reply also ends its completion reveal.
  const [copiedOnce, setCopiedOnce] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const MessageExtras = environment.MessageExtras;
  const attachments = message.role === "user" ? message.attachments ?? [] : [];
  const canEdit = environment.canEdit && onEdit;
  const claudeReadUnconfirmed = message.steerStatus === "unconfirmed" && Boolean(message.steerRuntimeId);
  const steerStatus = message.role === "user" && message.steerStatus && (
    message.steerStatus === "queued"
      ? <QueuedSteerStatus key={`${message.turnId}:${message.steerRuntimeId ?? message.id}`} message={message} />
      : <div className={`message-steer-status ${message.steerStatus}`} role="status" title={message.steerStatus === "unconfirmed"
        ? claudeReadUnconfirmed ? "Claude received this message but did not confirm reading it. Inspect the conversation before sending it again."
          : "Delivery wasn’t confirmed. This guidance may still have reached the active turn."
        : message.steerStatus === "accepted" ? "Message delivered to the running task."
          : message.steerStatus === "read" ? "Claude confirmed reading this message." : undefined}>
        {message.steerStatus === "unconfirmed" ? <AlertTriangle size={12} aria-hidden="true" />
          : message.steerStatus === "accepted" || message.steerStatus === "read" ? <Check size={12} aria-hidden="true" /> : <CornerUpRight size={12} aria-hidden="true" />}
        {message.steerStatus === "unconfirmed" ? claudeReadUnconfirmed ? "Claude reading unconfirmed" : "Steer delivery unconfirmed"
          : message.steerStatus === "accepted" ? "Steer delivered to runtime input"
            : message.steerStatus === "read" ? "Read by Claude" : "Sending steer…"}
      </div>
  );
  if (isMythraNoticeMessage(message)) {
    return <div className="message-notice" role="note"><CornerUpRight size={12} aria-hidden="true" />Mythra Code continued the parent</div>;
  }
  if (message.role === "user") {
    const at = message.createdAt;
    return (
      <article className={`message user${slot.latest ? " is-latest-turn" : ""}`} aria-label="You"
        onKeyDown={(event) => turnKey(event, { copy: () => copy(message.text), edit: canEdit ? () => onEdit(message.text) : undefined })}>
        <div className="message-stack">
          <UserBubble message={message} attachments={attachments} searching={searching} />
          {steerStatus}
          {dependencies}
          {MessageExtras && <MessageExtras message={message} />}
          {!message.streaming && <div className="message-meta" role="group" aria-label="Prompt actions">
            {at !== undefined && <Tooltip content={turnTimeFull(at)}><time className="ui-num" dateTime={new Date(at).toISOString()}>{turnTime(at)}</time></Tooltip>}
            {canEdit && <Button variant="ghost" size="sm" icon={Pencil} onClick={() => onEdit(message.text)} title="Copy into the message box to edit and send again">Edit</Button>}
            <Button variant="ghost" size="sm" icon={copied ? Check : Clipboard} onClick={() => copy(message.text)} title="Copy prompt">{copied ? "Copied" : "Copy"}</Button>
          </div>}
        </div>
      </article>
    );
  }
  const name = providerName(provider);
  return (
    <article className={`message assistant${message.streaming ? " is-streaming" : ""}${slot.latest ? " is-latest-turn" : ""}${slot.last ? " is-turn-end" : ""}`}
      aria-label={slot.head && slot.at !== undefined ? `${name}, ${turnTime(slot.at)}` : `${name} assistant`}
      onKeyDown={(event) => turnKey(event, { copy: () => { setCopiedOnce(true); copy(message.text); }, edit: canEdit && slot.prompt ? () => onEdit(slot.prompt!) : undefined })}>
      <div className="message-body" ref={bodyRef}>
        {/* One stable wrapper keeps the Markdown DOM (and its completion tail)
            intact when a finished reply becomes a feedback source. */}
        <div className="message-feedback-source" data-feedback-message={openFeedback ? message.id : undefined}>
          <AssistantMessageMarkdown text={message.text} streaming={Boolean(message.streaming)} revealOnMount={revealOnMount} revealImmediate={searching || copiedOnce} timingRowId={message.id} />
        </div>
        {message.questions?.length ? <AsyncAgentQuestions message={message} /> : null}
        {MessageExtras && <MessageExtras message={message} />}
      </div>
      {/* A reply's actions follow its last line, where reading ends. */}
      {!message.streaming && <AssistantActions message={message} bodyRef={bodyRef} slot={slot} running={running} openFeedback={openFeedback}
        onCopied={() => setCopiedOnce(true)} onRetry={slot.last ? onRetry : undefined} onOpenRun={onOpenRun} />}
    </article>
  );
});

/**
 * Provider-native context compaction, drawn as a fold in the transcript. The
 * seam only marks where the provider summarised its own history; nothing the
 * reader has already seen is removed or rewritten.
 */
export const ContextCompactionMarker = memo(function ContextCompactionMarker({ activity }: { activity: Activity }) {
  // The heading is recomputed rather than read from the stored title: a turn
  // that ends before its compaction reports completion has the status settled
  // underneath us, and a stale "Compacting context" would keep implying work.
  const state = compactionState(activity.status);
  const heading = compactionTitle(activity.status);
  return (
    <div
      className={`context-compaction ${state}`}
      role={state === "active" ? "status" : "group"}
    >
      <span className="context-compaction-seam" aria-hidden="true" />
      <span className="context-compaction-pill">
        <span className="context-compaction-glyph" aria-hidden="true">
          {state === "active" ? <PixelStatus state="working" size="sm" tone="current" /> : <FoldVertical size={12} />}
        </span>
        <strong>{state === "active" ? `${heading}…` : heading}</strong>
        {activity.detail && <small>{activity.detail}</small>}
      </span>
      <span className="context-compaction-seam" aria-hidden="true" />
    </div>
  );
});

/** A step shown on its own in the conversation (warnings, coordination), drawn like a work-log step. */
export const ActivityRow = memo(function ActivityRow({ activity: source }: { activity: Activity }) {
  const activity = presentManagedAgentActivities([source])[0] ?? source;
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  if (activity.kind === "compaction") {
    return <ContextCompactionMarker activity={activity} />;
  }
  if (activity.kind === "reasoning") {
    return <ReasoningDisclosure detail={activity.detail ?? ""} inProgress={activity.status === "inProgress"} />;
  }
  if (activity.kind === "agent" && activity.agent?.action === "spawn") {
    const receipt = coordinationRecord(activity)?.receiptDetail;
    return <><SubAgentRelayCard activity={activity} />{receipt && <CoordinationReceipt detail={receipt} />}</>;
  }

  const coordination = coordinationRecord(activity);
  // A relabeled bridge call keeps its full JSON answer folded, like a command.
  const expandable = Boolean(activity.detail) && (activity.kind === "command" || coordination?.source === "bridge");
  const displayTitle = activity.kind === "agent" ? decodeHtmlEntities(activity.title) : activity.title;
  const displayDetail = activity.kind === "agent" && coordination?.source !== "bridge" && activity.detail ? decodeHtmlEntities(activity.detail) : activity.detail;
  const warning = activity.kind === "warning";
  const Icon = warning ? AlertTriangle : activity.kind === "command" ? TerminalSquare : activity.kind === "file" ? FileCode2 : activity.kind === "agent" ? UsersRound : CircleDot;
  const status = coordination
    ? <CoordinationState fallback={activity.status && <small>{activity.status}</small>} render={(state) => <small>{state.label}</small>} />
    : activity.status && !warning && <small>{activity.status}</small>;
  const head = <>
    <span className="activity-row-icon" aria-hidden="true"><Icon size={14} /></span>
    <span className={`activity-row-title${activity.kind === "command" ? " code" : ""}`}>{displayTitle}</span>
    {status}
    {expandable && <ChevronRight className="activity-row-chevron" size={12} aria-hidden="true" />}
  </>;
  const row = (
    <div className={`activity-row kind-${activity.kind}${coordination ? " coordination-activity" : ""}${expanded ? " is-open" : ""}`}>
      {expandable
        ? <button type="button" className="activity-row-head" aria-expanded={expanded} aria-controls={detailId} onClick={() => setExpanded((value) => !value)}>{head}</button>
        : <div className="activity-row-head">{head}</div>}
      {coordination && <div className="activity-row-detail"><CoordinationRoute /></div>}
      {displayDetail && (!expandable || expanded) && <div className="activity-row-detail" id={detailId}>
        {warning ? <p>{displayDetail}</p> : <pre>{coordination ? displayDetail : displayDetail.slice(-1200)}</pre>}
      </div>}
      {coordination?.receiptDetail && <div className="activity-row-detail"><CoordinationReceipt detail={coordination.receiptDetail} /></div>}
    </div>
  );
  return coordination ? <CoordinationPresentation activity={activity} record={coordination}>{row}</CoordinationPresentation> : row;
});

/** A sub-agent's card (P9): its task, model and one status line; Open, Stop and Accept. */
export const SubAgentRelayCard = memo(function SubAgentRelayCard({ activity }: { activity: Activity }) {
  const metadata = activity.agent;
  const controls = useContext(TimelineSubAgentControls);
  const now = useContext(TimelineSubAgentClock);
  const readouts = controls?.historyWorkers ?? controls?.workers ?? [];
  const represented = resolveSubAgentActivityWorkers(activity, readouts);
  const count = represented.reduce((total, entry) => total + entry.count, 0);
  const single = count === 1 ? represented[0] : undefined;
  const childId = single?.id;
  const worker = single?.worker;
  const historical = single?.historical ?? false;
  const unconfirmedAssignment = single?.unconfirmedAssignment ?? false;
  const failure = useTimelineTask((state) => childId ? state.tasks[childId]?.error : undefined);
  const [action, setAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const active = !historical && !unconfirmedAssignment && worker ? isSubAgentWorkerActive(worker.status) : false;
  const elapsed = !historical && !unconfirmedAssignment && worker && worker.createdAt > 0 && (active || worker.finishedAt)
    ? Math.max(0, (worker.finishedAt ?? now) - worker.createdAt) : null;
  const awaitingReview = !historical && !unconfirmedAssignment && worker?.review === "awaiting" && !active;
  const runAction = async (kind: "open" | "stop" | "accept") => {
    if (!worker || !controls || action) return;
    if (kind === "open" && worker.canOpen === false || kind === "stop" && (worker.canStop === false || !active)) return;
    if (kind === "accept" && (!awaitingReview || !controls.onAccept)) return;
    setAction(kind);
    setActionError(null);
    try { await (kind === "open" ? controls.onOpen(worker) : kind === "stop" ? controls.onStop(worker) : controls.onAccept!(worker)); }
    catch (error) { setActionError(error instanceof Error ? error.message : String(error)); }
    finally { setAction(null); }
  };
  const provider = metadata?.provider;
  const status = single?.status ?? (["working", "starting", "unknown", "failed", "cancelled", "completed", "idle"] as const)
    .find((value) => represented.some((entry) => entry.status === value)) ?? "unknown";
  const question = !historical && !unconfirmedAssignment && worker?.mail?.openQuestions ? worker.mail.latestQuestion : undefined;
  const questions = question ? worker!.mail!.openQuestions : 0;
  // Settled history never says "Status unknown": it either finished or left no record.
  const settledUnknown = status === "unknown" && !active;
  const statusLabel = historical ? "Earlier assignment" : unconfirmedAssignment ? "Assignment unconfirmed" : count > 1
    ? describeSubAgentActivity(summarizeSubAgentActivities([activity], readouts))
    : awaitingReview ? "Needs review"
      : status === "completed" ? elapsed !== null ? `Done in ${clockDuration(elapsed)}` : "Done"
        : status === "working" || status === "starting" ? `${status === "starting" ? "Starting" : "Working"}${elapsed !== null ? ` ${clockDuration(elapsed)}` : ""}`
          : status === "failed" && failure ? failure.split("\n")[0]
            : settledUnknown ? activity.status === "completed" ? "Finished" : "No status recorded"
              : worker ? subAgentWorkerLabel(worker) : subAgentStatusLabel(status);
  const tone = historical || unconfirmedAssignment || settledUnknown ? "quiet" : awaitingReview || questions ? "attention"
    : status === "failed" ? "bad" : status === "completed" ? "done" : active ? "live" : "quiet";
  const providerLabel = provider ? providerDisplayName(provider) : "Mythra Code";
  const task = decodeHtmlEntities(metadata?.task?.trim() || activity.title || "Delegated task");
  // The card names the model; its raw id is only in the tooltip.
  const modelId = decodeHtmlEntities(metadata?.model?.trim() || "");
  const model = modelLabel(modelId) ?? "";

  return (
    <article
      className={`subagent-card status-${status} tone-${tone}${active ? " is-active" : ""}`}
      aria-label={`${providerLabel} sub-agent, ${statusLabel}: ${task}`}
    >
      <span className="subagent-card-mark" aria-hidden="true">
        {provider ? <ProviderMark provider={provider} size={20} /> : <UsersRound size={16} />}
      </span>
      <div className="subagent-card-main">
        <div className="subagent-card-line">
          <strong className="subagent-card-task" title={task}>{task}{count > 1 ? ` · ${count} agents` : ""}</strong>
          {model && <span className="subagent-card-model" title={modelId}>{model}</span>}
        </div>
        <div className="subagent-card-status">
          <span className="subagent-card-glyph" aria-hidden="true">
            {active ? <PixelStatus state="working" size="sm" tone="current" />
              : tone === "done" ? <Check size={12} />
                : tone === "bad" ? <AlertTriangle size={12} />
                  : tone === "attention" ? <CircleDot size={12} /> : null}
          </span>
          <span className="subagent-card-status-text" title={statusLabel}>{questions ? `${questions} ${questions === 1 ? "question" : "questions"}` : statusLabel}</span>
        </div>
        {historical && <small>This conversation has a newer assignment. Open it to see its current work.</small>}
        {unconfirmedAssignment && <small>This saved activity does not identify its assignment. Open the conversation to inspect its current work.</small>}
        {question && <small className="subagent-card-question" role="status">{question.length > 240 ? `${question.slice(0, 240)}…` : question}</small>}
        {actionError && <small className="subagent-card-error" role="alert">{actionError}</small>}
        {/* The status line shows the error's first line; the rest stays one click away. */}
        {status === "failed" && failure && failure.trim().includes("\n") && <details className="subagent-card-failure">
          <summary>Full error</summary>
          <pre>{failure.trim()}</pre>
        </details>}
      </div>
      {worker && (worker.canOpen !== false || active && worker.canStop !== false || awaitingReview && controls?.onAccept) && <div className="subagent-card-actions">
        {awaitingReview && controls?.onAccept && <Button variant="secondary" size="sm" title="Sign off this work, cancel queued guidance and close unanswered questions" disabled={Boolean(action)} onClick={() => void runAction("accept")}>Accept</Button>}
        {worker.canOpen !== false && <Button variant="ghost" size="sm" iconAfter={ArrowUpRight} disabled={Boolean(action)} onClick={() => void runAction("open")} aria-label="Open sub-agent">Open</Button>}
        {active && worker.canStop !== false && <Button variant="ghost" size="sm" icon={Square} disabled={Boolean(action)} onClick={() => void runAction("stop")} aria-label="Stop sub-agent">Stop</Button>}
      </div>}
    </article>
  );
});

const WAVE_VISIBLE = 4;

export const SubAgentRelayManifest = memo(function SubAgentRelayManifest({ activities }: { activities: Activity[] }) {
  const controls = useContext(TimelineSubAgentControls);
  const counts = summarizeSubAgentActivities(activities, controls?.historyWorkers ?? controls?.workers ?? []);
  const [all, setAll] = useState(false);
  const providers = [...new Set(activities.map((activity) => activity.agent?.provider).filter((value): value is Provider => Boolean(value)))].slice(0, 4);
  // Past the first four, cards that are running, failed or waiting on you
  // still show; only settled, quiet ones fold into "+N more".
  const readouts = controls?.historyWorkers ?? controls?.workers ?? [];
  const needsEye = (activity: Activity) => resolveSubAgentActivityWorkers(activity, readouts).some((entry) => !entry.historical
    && (entry.status === "starting" || entry.status === "working" || entry.status === "failed"
      || entry.worker?.review === "awaiting" || Boolean(entry.worker?.mail?.openQuestions)));
  const shown = all || activities.length <= WAVE_VISIBLE + 1 ? activities
    : activities.filter((activity, index) => index < WAVE_VISIBLE || needsEye(activity));
  const summary = describeSubAgentActivity(counts);
  return (
    <section className={`subagent-wave${counts.starting + counts.working > 0 ? " is-live" : ""}`} aria-label={`Sub-agent wave: ${summary}`}>
      <header className="subagent-wave-head">
        {providers.length > 0 && <span className="subagent-wave-marks" aria-hidden="true">{providers.map((provider) => <ProviderMark key={provider} provider={provider} size={14} />)}</span>}
        <strong>{counts.total} sub-agents</strong>
        <span>{summary}</span>
      </header>
      <div className="subagent-wave-list">
        {shown.map((activity) => <SubAgentRelayCard activity={activity} key={activity.id} />)}
      </div>
      {shown.length < activities.length && <Button variant="ghost" size="sm" className="subagent-wave-more" onClick={() => setAll(true)}>+{activities.length - shown.length} more</Button>}
    </section>
  );
}, (previous, next) => sameActivities(previous.activities, next.activities));

export const ReasoningDisclosure = memo(function ReasoningDisclosure({
  detail,
  inProgress,
  label,
}: {
  detail: string;
  inProgress: boolean;
  label?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  return (
    <div className={`reasoning-disclosure${expanded ? " is-open" : ""}${inProgress ? " is-live" : ""}`}>
      <button
        type="button"
        className="reasoning-toggle"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        aria-label={`${expanded ? "Hide" : "Show"} thinking`}
      >
        <span className="reasoning-icon" aria-hidden="true">{inProgress ? <PixelStatus state="working" size="sm" tone="current" /> : <Sparkles size={14} />}</span>
        <span>{label || (inProgress ? "Thinking" : "Thought")}</span>
        <ChevronRight className="reasoning-chevron" size={12} aria-hidden="true" />
      </button>
      {/* Materialized only when open: reasoning deltas stream constantly, and
          parsing Markdown per frame for a collapsed panel is the single largest
          hidden CPU cost during a turn. Live text renders plain; Markdown
          renders once the item completes. */}
      {expanded && (
        <div className="reasoning-text rich-markdown" id={detailId}>
          {inProgress
            ? <div className="plain-stream">{detail || "Waiting for the model’s thoughts…"}</div>
            : <Markdown remarkPlugins={[remarkGfm]} components={REASONING_MARKDOWN_COMPONENTS} urlTransform={markdownUrlTransform}>{detail || "Waiting for the model’s thoughts…"}</Markdown>}
        </div>
      )}
    </div>
  );
});

/** Details-window renderers: chat-quality Markdown (including working skill
 * mentions) and sub-agent relay cards with their Open/Stop controls. */
function renderActivityMessage(message: ChatMessage): ReactNode {
  return message.role === "user"
    ? <UserMessageMarkdown text={message.text} references={message.skillReferences} />
    : <><AssistantMessageMarkdown text={message.text} streaming={Boolean(message.streaming)} />
      {Boolean(message.questions?.length) && <div className="message-text rich-markdown" aria-label="Recorded questions">
        {message.questions!.map((question, index) => <div key={question.id ?? index}>
          <p>{question.title}</p>
          {Boolean(question.options?.length) && <ul>{question.options!.map((option, optionIndex) => <li key={optionIndex}>{option}</li>)}</ul>}
        </div>)}
      </div>}
    </>;
}

function renderActivitySubAgents(activities: Activity[]): ReactNode {
  return activities.length === 1 ? <SubAgentRelayCard activity={activities[0]} /> : <SubAgentRelayManifest activities={activities} />;
}

export const TIMELINE_FOLLOW_REARM_THRESHOLD_PX = 40;
export const TIMELINE_MOUNT_ROWS = 40;

export function shouldCancelTimelineFollowForWheel(deltaY: number, contentOverflows: boolean): boolean {
  return deltaY < 0 && contentOverflows;
}

function TimelineFooter() {
  return <div className="timeline-bottom-space" aria-hidden="true" />;
}

/** The top inset keeps the first message clear of the window edge. */
function TimelineHeader() {
  return <div className="timeline-top-space" aria-hidden="true" />;
}

const NO_SEARCH_MATCHES: number[] = [];

/** A request to mount, scroll to and focus one exact row (by entry key). */
interface TimelineReveal { key: string; token: number }

/** Timeline-scoped details selection, threaded to the virtualized rows. */
interface ActivityRowControls {
  openRunKey: string | null;
  onOpen: (entry: WorkTimelineEntry, opener: HTMLElement | null, focusId?: string) => void;
  /** The newest work row: the only one that shows the task's error and Retry. */
  latestWorkKey: string | null;
  onRetry?: (promptId: string) => void;
  /** Opens the Activity window on a run by key (reply menu). */
  onOpenRun: (runKey: string, opener: HTMLElement | null) => void;
  running: boolean;
}

function TimelineEntryContent({
  activeEntryIndex,
  activity,
  entry,
  revealIds,
  index,
  onApprovalRespond,
  onEditMessage,
  provider,
  searchQuery,
  slot = NO_SLOT,
}: {
  activeEntryIndex: number;
  activity: ActivityRowControls;
  entry: TimelineEntry;
  slot?: TurnSlot;
  /** Completed answers that arrived in this commit (see ChatTimeline). */
  revealIds: ReadonlySet<string>;
  index: number;
  onApprovalRespond?: (approval: PendingApproval, result: JsonObject) => void | Promise<void>;
  onEditMessage?: (text: string) => void;
  provider: Provider;
  searchQuery?: string;
}) {
  const environment = useTimelineEnvironment();
  const hitClass = `${index === activeEntryIndex ? " search-hit" : ""}${slot.head ? " turn-head" : ""}`;
  const head = slot.head && <TurnHeader provider={provider} at={slot.at} model={slot.model} effort={slot.effort} />;
  const row = (className: string, content: ReactNode) => <div className={className}>{head}{content}</div>;
  if (entry.kind === "message") {
    const user = entry.value.role === "user";
    return row(`timeline-entry timeline-entry-message ${user ? "is-user" : "is-assistant"}${hitClass}`, <MessageRow message={entry.value} provider={provider} onEdit={onEditMessage}
      revealOnMount={revealIds.has(entry.value.id) && !searchQuery?.trim()} searching={Boolean(searchQuery?.trim())}
      slot={slot} running={!user && slot.latest ? activity.running : false} onRetry={activity.onRetry} onOpenRun={activity.onOpenRun} />);
  }
  if (entry.kind === "activity") {
    return row(`timeline-entry timeline-entry-activity${hitClass}`, <ActivityRow activity={entry.value} />);
  }
  if (entry.kind === "commands" || entry.kind === "files") {
    // Not produced by the chat presentation (it folds tools into work rows); kept for completeness.
    return row(`timeline-entry timeline-entry-status${hitClass}`, <WorkLog entry={{ kind: "work", value: [entry], state: "completed" }} dialogOpen={false}
      latest={false} providerLabel={providerDisplayName(provider)} onOpenActivity={activity.onOpen} renderMessage={renderActivityMessage} renderSubAgents={renderActivitySubAgents} />);
  }
  if (entry.kind === "spawns") {
    return row(`timeline-entry timeline-entry-activity${hitClass}`, <SubAgentRelayManifest activities={entry.value} />);
  }
  if (entry.kind === "work") {
    const query = index === activeEntryIndex ? searchQuery?.trim() : "";
    return row(`timeline-entry timeline-entry-status${hitClass}`, <WorkLog
      entry={entry}
      dialogOpen={Boolean(entry.runKey) && activity.openRunKey === entry.runKey}
      searchQuery={query || undefined}
      latest={Boolean(entry.runKey) && activity.latestWorkKey === entry.runKey}
      providerLabel={providerDisplayName(provider)}
      onOpenActivity={activity.onOpen}
      onRetry={activity.onRetry}
      renderMessage={renderActivityMessage}
      renderSubAgents={renderActivitySubAgents}
    />);
  }
  if (entry.kind === "approval") {
    return row(
      "timeline-entry timeline-entry-approval",
      environment.canApprove && onApprovalRespond ? <InlineApprovalCard approval={entry.value} onRespond={(result) => onApprovalRespond(entry.value, result)} /> : <div role="status">Continue on the host device to answer this request.</div>,
    );
  }
  return row("timeline-entry timeline-entry-disclosure", <ReasoningDisclosure detail="" inProgress label={entry.label} />);
}

export function timelineEntryKey(entry: TimelineEntry, index: number): string {
  if (entry.kind === "thinking") return "thinking";
  // One live line keeps its DOM through every status change of the run.
  if (entry.kind === "work" && entry.state === "running") return "work-live";
  if (entry.kind === "work" && entry.skillCount !== undefined) return `work-metadata-${entry.runKey ?? index}`;
  if (entry.kind === "work") return `work-${(entry.value[0] && workItemId(entry.value[0])) ?? index}`;
  if (entry.kind === "commands" || entry.kind === "files" || entry.kind === "spawns") return `${entry.kind}-${entry.value[0]?.id ?? index}`;
  return `${entry.kind}-${entry.value.id}`;
}

type PrependAnchor =
  | { kind: "local"; scrollHeight: number; scrollTop: number; element: HTMLElement | null; elementTop: number | null; expectHiddenPrefix: number }
  | { kind: "server"; scrollHeight: number; scrollTop: number; element: HTMLElement | null; elementTop: number | null; previousFirstKey: string | null; sawLoading: boolean };

/**
 * Rows stay in ordinary document flow because absolute virtualization can
 * retain stale heights in WKWebView while streaming. Only a bounded suffix is
 * mounted initially; readers can reveal older in-memory rows in anchored
 * chunks, preserving normal layout without paying to parse the whole DOM.
 */
function FlowTimeline({
  activeEntryIndex,
  activity,
  entries,
  arrivals,
  liveSubAgentSummary,
  history,
  onLoadEarlier,
  onApprovalRespond,
  onEditMessage,
  provider,
  reveal,
  searchQuery,
  searchActiveMatch,
  submittedPromptId,
}: {
  activeEntryIndex: number;
  activity: ActivityRowControls;
  entries: TimelineEntry[];
  /** Output that just left the live run in this commit (see ChatTimeline). */
  arrivals: Arrivals;
  reveal?: TimelineReveal | null;
  liveSubAgentSummary: string;
  history?: ThreadHistoryState;
  onLoadEarlier?: () => void;
  onApprovalRespond?: (approval: PendingApproval, result: JsonObject) => void | Promise<void>;
  onEditMessage?: (text: string) => void;
  provider: Provider;
  searchQuery?: string;
  searchActiveMatch?: number;
  submittedPromptId?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const slots = useStableTurnSlots(entries);
  const revealPendingRef = useRef<string | null>(null);
  const revealFocusRef = useRef<(() => void) | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingEndRef = useRef(true);
  const searchWasActiveRef = useRef(false);
  const submittedSearchRef = useRef<{ query: string; match: number } | null>(null);
  const smoothScrollPendingRef = useRef(false);
  const pointerNavigationPendingRef = useRef(false);
  const prependAnchorRef = useRef<PrependAnchor | null>(null);
  const restoringPrependScrollRef = useRef(false);
  const restoredPrependScrollPendingRef = useRef(false);
  const restoredPrependScrollTopRef = useRef<number | null>(null);
  const restoredPrependScrollUserIntentRef = useRef(false);
  const [showScrollToLatest, setShowScrollToLatest] = useState(false);
  const [hiddenPrefixOverride, setHiddenPrefixOverride] = useState<number | null>(null);
  const [anchoring, setAnchoring] = useState(false);
  const [windowAnnouncement, setWindowAnnouncement] = useState("");
  // A completed answer arrives below a reader who may be following the live
  // status. Completion pauses following exactly where they are ("pinned"):
  // nothing they can see moves. Their next send, navigation or Latest resumes
  // following; background queued turns never force them away from reading.
  const handledArrivalsRef = useRef(arrivals);
  const committedHiddenPrefixRef = useRef<number | null>(null);
  const completionPinnedRef = useRef(false);
  const completing = arrivals.arrived.size > 0 && arrivals !== handledArrivalsRef.current;
  const automaticHiddenPrefix = Math.max(0, entries.length - TIMELINE_MOUNT_ROWS);
  const naturalHiddenPrefix = hiddenPrefixOverride === null
    ? automaticHiddenPrefix
    : Math.min(Math.max(0, hiddenPrefixOverride), automaticHiddenPrefix);
  // The commit that adds a completed answer must not also unmount the oldest
  // row, which would shift everything the reader can see.
  const hiddenPrefixCount = completing && hiddenPrefixOverride === null && committedHiddenPrefixRef.current !== null
    ? Math.min(naturalHiddenPrefix, committedHiddenPrefixRef.current)
    : naturalHiddenPrefix;
  const suffixEntries = entries.slice(hiddenPrefixCount);
  const searching = Boolean(searchQuery?.trim()) && activeEntryIndex >= 0;
  const searchWindowStart = searching && activeEntryIndex < hiddenPrefixCount
    ? Math.max(0, activeEntryIndex - Math.floor(TIMELINE_MOUNT_ROWS / 2))
    : null;
  const searchWindowEnd = searchWindowStart === null
    ? null
    : Math.min(hiddenPrefixCount, searchWindowStart + TIMELINE_MOUNT_ROWS);
  const hiddenSearchGap = searchWindowEnd === null ? 0 : hiddenPrefixCount - searchWindowEnd;
  const firstEntryKey = entries[0] ? timelineEntryKey(entries[0], 0) : null;

  const scrollToLatest = useCallback((behavior: ScrollBehavior = "auto") => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    followingEndRef.current = true;
    setShowScrollToLatest(false);
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior });
    } else {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }, []);

  const releaseCompletion = useCallback(() => {
    completionPinnedRef.current = false;
  }, []);

  const stopFollowing = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) return;
    releaseCompletion();
    followingEndRef.current = false;
    setHiddenPrefixOverride((current) => current ?? hiddenPrefixCount);
    setShowScrollToLatest(true);
  }, [hiddenPrefixCount, releaseCompletion]);

  useLayoutEffect(() => {
    committedHiddenPrefixRef.current = hiddenPrefixCount;
  });

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const anchor = prependAnchorRef.current;
    if (anchor?.kind === "server" && history?.loading) anchor.sawLoading = true;
    const localReady = anchor?.kind === "local" && hiddenPrefixCount <= anchor.expectHiddenPrefix;
    const serverReady = anchor?.kind === "server"
      && !history?.loading
      && (anchor.sawLoading || anchor.previousFirstKey !== firstEntryKey);
    if (anchor && scroller && (localReady || serverReady)) {
      const serverPrepended = anchor.kind !== "server" || anchor.previousFirstKey !== firstEntryKey;
      if (serverPrepended) {
        const nextTop = anchor.element?.isConnected ? anchor.element.getBoundingClientRect().top : null;
        const visualDelta = nextTop !== null && anchor.elementTop !== null ? nextTop - anchor.elementTop : null;
        // WebKit may dispatch the scroll event caused by this restoration after
        // the next animation frame. Keep it from looking like manual navigation
        // until a new user gesture actually moves the scroll position.
        restoredPrependScrollPendingRef.current = true;
        restoredPrependScrollTopRef.current = null;
        restoredPrependScrollUserIntentRef.current = false;
        // The measured rectangle already includes any native/focus scroll
        // correction. Applying its remaining delta to the old scrollTop would
        // undo that correction and jump by the height of the inserted rows.
        scroller.scrollTop = visualDelta === null
          ? anchor.scrollTop + (scroller.scrollHeight - anchor.scrollHeight)
          : scroller.scrollTop + visualDelta;
        restoredPrependScrollTopRef.current = scroller.scrollTop;
      }
      if (scroller.scrollHeight <= scroller.clientHeight + 1) {
        followingEndRef.current = true;
        setShowScrollToLatest(false);
      }
      prependAnchorRef.current = null;
      setAnchoring(false);
      if (restoringPrependScrollRef.current) {
        requestAnimationFrame(() => { restoringPrependScrollRef.current = false; });
      }
      return;
    }
    if (anchor) return;
    if (completing) {
      handledArrivalsRef.current = arrivals;
      if (scroller && followingEndRef.current && !smoothScrollPendingRef.current) {
        // The rows above are unchanged in this commit (the mount window is
        // held), so leaving scrollTop alone keeps every visible row in place,
        // however short or long the answer and whatever is queued after it.
        completionPinnedRef.current = true;
        followingEndRef.current = false;
        setHiddenPrefixOverride((current) => current ?? hiddenPrefixCount);
        setShowScrollToLatest(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1);
        return;
      }
    }
    if (followingEndRef.current && !smoothScrollPendingRef.current) scrollToLatest();
  }, [arrivals, completing, entries, firstEntryKey, hiddenPrefixCount, history?.loading, scrollToLatest]);

  const revealedSubmissionRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!submittedPromptId || revealedSubmissionRef.current === submittedPromptId) return;
    revealedSubmissionRef.current = submittedPromptId;
    // Explicit Send is a new reading destination, even if the previous answer
    // paused following or an older-history request is still settling.
    prependAnchorRef.current = null;
    restoringPrependScrollRef.current = false;
    restoredPrependScrollPendingRef.current = false;
    restoredPrependScrollTopRef.current = null;
    restoredPrependScrollUserIntentRef.current = false;
    revealPendingRef.current = null;
    revealFocusRef.current?.();
    // Keep the current search highlighted, but its older destination must not
    // reclaim the viewport as the new run changes row indices. The next
    // explicit query or result navigation can reveal it again.
    submittedSearchRef.current = { query: searchQuery?.trim() ?? "", match: searchActiveMatch ?? 0 };
    smoothScrollPendingRef.current = false;
    releaseCompletion();
    setAnchoring(false);
    setHiddenPrefixOverride(null);
    scrollToLatest();
  }, [submittedPromptId, releaseCompletion, scrollToLatest, searchActiveMatch, searchQuery]);

  const revealEarlier = useCallback(() => {
    const scroller = scrollerRef.current;
    const nextHiddenPrefix = Math.max(0, hiddenPrefixCount - TIMELINE_MOUNT_ROWS);
    restoringPrependScrollRef.current = true;
    if (scroller) {
      const element = contentRef.current?.querySelector<HTMLElement>(`[data-entry-index="${hiddenPrefixCount}"]`) ?? null;
      prependAnchorRef.current = {
        kind: "local",
        scrollHeight: scroller.scrollHeight,
        scrollTop: scroller.scrollTop,
        element,
        elementTop: element?.getBoundingClientRect().top ?? null,
        expectHiddenPrefix: nextHiddenPrefix,
      };
    }
    releaseCompletion();
    followingEndRef.current = false;
    setShowScrollToLatest(true);
    setAnchoring(true);
    setHiddenPrefixOverride(nextHiddenPrefix);
    setWindowAnnouncement(`Showing ${entries.length - nextHiddenPrefix} of ${entries.length} loaded timeline entries.`);
  }, [entries.length, hiddenPrefixCount, releaseCompletion]);

  const loadEarlierFromServer = useCallback(() => {
    const scroller = scrollerRef.current;
    if (scroller) {
      const anchor = prependAnchorRef.current;
      if (!anchor) {
        const element = contentRef.current?.querySelector<HTMLElement>('[data-entry-index="0"]') ?? null;
        prependAnchorRef.current = {
          kind: "server",
          scrollHeight: scroller.scrollHeight,
          scrollTop: scroller.scrollTop,
          element,
          elementTop: element?.getBoundingClientRect().top ?? null,
          previousFirstKey: firstEntryKey,
          sawLoading: Boolean(history?.loading),
        };
      }
    }
    releaseCompletion();
    followingEndRef.current = false;
    setHiddenPrefixOverride(0);
    setShowScrollToLatest(true);
    onLoadEarlier?.();
  }, [firstEntryKey, history?.loading, onLoadEarlier, releaseCompletion]);

  const activateHistoryControl = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    if (hiddenPrefixCount > 0) {
      // WebKit can deliver a deferred focus reveal after keyboard activation.
      // Move focus to the scroll region so it cannot reset scrollTop after the
      // local prepend anchor has been restored. Server pagination keeps the
      // loading control focused while its request is in flight.
      if (event.detail === 0) scrollerRef.current?.focus({ preventScroll: true });
      revealEarlier();
      return;
    }
    loadEarlierFromServer();
  }, [hiddenPrefixCount, loadEarlierFromServer, revealEarlier]);

  // Mount the requested row if it lies above the bounded suffix, without
  // letting live follow pull the reader away from it.
  useLayoutEffect(() => {
    if (!reveal) return;
    const index = entries.findIndex((entry, position) => timelineEntryKey(entry, position) === reveal.key);
    if (index < 0) return;
    revealPendingRef.current = reveal.key;
    releaseCompletion();
    followingEndRef.current = false;
    setShowScrollToLatest(true);
    if (index < hiddenPrefixCount) setHiddenPrefixOverride(index);
    else setHiddenPrefixOverride((current) => current ?? hiddenPrefixCount);
    // Only a new request reveals; later entry changes must not re-scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);
  useLayoutEffect(() => {
    const key = revealPendingRef.current;
    if (!key) return;
    const row = Array.from(contentRef.current?.querySelectorAll<HTMLElement>("[data-entry-key]") ?? [])
      .find((element) => element.dataset.entryKey === key);
    if (!row) return;
    revealPendingRef.current = null;
    revealFocusRef.current?.();
    row.scrollIntoView?.({ block: "center" });
    const findField = () => row.querySelector<HTMLElement>(".agent-question-form input, .agent-question-form textarea, .agent-question-form button");
    const field = findField();
    if (field) {
      field.focus({ preventScroll: true });
      return;
    }
    // A freshly mounted question loads its form lazily. Hold focus on the
    // timeline (never an unrelated control) and hand it over on arrival,
    // unless the user has moved focus meanwhile.
    const scroller = scrollerRef.current;
    scroller?.focus({ preventScroll: true });
    const observer = new MutationObserver(() => {
      const next = findField();
      if (!next) return;
      stop();
      if (document.activeElement === scroller || document.activeElement === document.body) next.focus({ preventScroll: true });
    });
    const timer = window.setTimeout(() => stop(), 5_000);
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      revealFocusRef.current = null;
    };
    revealFocusRef.current = stop;
    observer.observe(row, { childList: true, subtree: true });
  });
  useEffect(() => () => revealFocusRef.current?.(), []);

  const jumpToLatest = useCallback(() => {
    restoredPrependScrollPendingRef.current = false;
    restoredPrependScrollTopRef.current = null;
    restoredPrependScrollUserIntentRef.current = false;
    releaseCompletion();
    followingEndRef.current = true;
    smoothScrollPendingRef.current = true;
    setHiddenPrefixOverride(null);
    setShowScrollToLatest(false);
    requestAnimationFrame(() => {
      scrollToLatest("smooth");
      smoothScrollPendingRef.current = false;
    });
  }, [releaseCompletion, scrollToLatest]);
  // ⌘↓ from anywhere in the window (the app keyboard layer sends it).
  useEffect(() => {
    const onScrollToLatest = () => { if (scrollerRef.current?.isConnected) jumpToLatest(); };
    window.addEventListener(SCROLL_TO_LATEST_EVENT, onScrollToLatest);
    return () => window.removeEventListener(SCROLL_TO_LATEST_EVENT, onScrollToLatest);
  }, [jumpToLatest]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followingEndRef.current && !smoothScrollPendingRef.current) scrollToLatest();
      else if (completionPinnedRef.current) {
        // Growth below a completion pause (late reflow, a queued next turn)
        // never moves the reader; it only offers the way down.
        const scroller = scrollerRef.current;
        if (scroller) setShowScrollToLatest(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1);
      }
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToLatest]);

  useEffect(() => {
    const clearPointerNavigation = () => {
      pointerNavigationPendingRef.current = false;
    };
    document.addEventListener("pointerup", clearPointerNavigation);
    document.addEventListener("pointercancel", clearPointerNavigation);
    document.addEventListener("touchend", clearPointerNavigation);
    document.addEventListener("touchcancel", clearPointerNavigation);
    return () => {
      document.removeEventListener("pointerup", clearPointerNavigation);
      document.removeEventListener("pointercancel", clearPointerNavigation);
      document.removeEventListener("touchend", clearPointerNavigation);
      document.removeEventListener("touchcancel", clearPointerNavigation);
    };
  }, []);

  useEffect(() => {
    const submittedSearch = submittedSearchRef.current;
    if (submittedSearch && submittedSearch.query === (searchQuery?.trim() ?? "")
      && submittedSearch.match === (searchActiveMatch ?? 0)) return;
    submittedSearchRef.current = null;
    if (activeEntryIndex >= 0) {
      searchWasActiveRef.current = true;
      releaseCompletion();
      followingEndRef.current = false;
      setShowScrollToLatest(true);
      contentRef.current
        ?.querySelector<HTMLElement>(`[data-entry-index="${activeEntryIndex}"]`)
        ?.scrollIntoView?.({ block: "center" });
      return;
    }
    if (!searchWasActiveRef.current) return;
    searchWasActiveRef.current = false;
    const scroller = scrollerRef.current;
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX) {
      followingEndRef.current = true;
      setHiddenPrefixOverride(null);
      setShowScrollToLatest(false);
    }
  }, [activeEntryIndex, releaseCompletion, searchActiveMatch, searchQuery]);

  // P17: mark the matched words, not whole rows. Repaints follow DOM changes
  // (streaming text, a work log opening at its match) once per frame, and
  // only while a query is active, so ordinary streaming pays nothing.
  const paintedTargetRef = useRef("");
  useEffect(() => {
    const content = contentRef.current;
    const query = searchQuery?.trim() ?? "";
    if (!content || !query || !searchHighlightSupported()) {
      clearSearchHighlights();
      paintedTargetRef.current = "";
      return;
    }
    let frame = 0;
    const paint = () => {
      frame = 0;
      const current = activeEntryIndex >= 0 ? content.querySelector<HTMLElement>(`[data-entry-index="${activeEntryIndex}"]`) : null;
      const range = paintSearchHighlights(content, query, current);
      const target = `${query}\u0000${activeEntryIndex}\u0000${searchActiveMatch ?? 0}`;
      const scroller = scrollerRef.current;
      if (!range || !scroller || paintedTargetRef.current === target) return;
      paintedTargetRef.current = target;
      // A long entry is centred as a whole; bring the word itself into view.
      const box = range.getBoundingClientRect();
      const view = scroller.getBoundingClientRect();
      if (box.top < view.top + 48 || box.bottom > view.bottom - 96) {
        scroller.scrollTop += box.top - (view.top + view.height / 2);
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    schedule();
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    observer?.observe(content, { childList: true, subtree: true, characterData: true });
    return () => {
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [activeEntryIndex, searchActiveMatch, searchQuery]);
  useEffect(() => () => clearSearchHighlights(), []);

  // P18: the way down names what is below when it is more than older text.
  const lastEntryKey = entries.length ? timelineEntryKey(entries[entries.length - 1], entries.length - 1) : "";
  const [leftAtKey, setLeftAtKey] = useState<string | null>(null);
  useEffect(() => {
    setLeftAtKey(showScrollToLatest ? lastEntryKey : null);
    // Only the moment the reader leaves the end is recorded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showScrollToLatest]);
  const latestLabel = activity.running
    ? "Working…"
    : leftAtKey !== null && leftAtKey !== lastEntryKey ? "New messages" : "";

  return (
    <div className="timeline-shell" data-search-paint={searchQuery?.trim() && !searchHighlightSupported() ? "tint" : undefined} data-scroll-mode={followingEndRef.current ? "following-end" : "free-scrolling"}>
      <span className="sr-only" role="status">{[liveSubAgentSummary, windowAnnouncement].filter(Boolean).join(" ")}</span>
      <div
        ref={scrollerRef}
        className="timeline flow-timeline"
        role="region"
        aria-label="Conversation timeline"
        data-flow-timeline="true"
        data-testid="timeline-scroller"
        tabIndex={0}
        onFocusCapture={(event) => {
          if (event.target.closest(".timeline-history-control")) {
            // Focusing the history control scrolls it into view. Stop live
            // following before ResizeObserver can pull keyboard readers back
            // to the newest message.
            stopFollowing();
            return;
          }
          if (!event.target.closest(".agent-question-form")) return;
          // Keep the question in place while the user answers, even as new
          // output grows below it or the transcript window advances.
          releaseCompletion();
          followingEndRef.current = false;
          setHiddenPrefixOverride((current) => current ?? hiddenPrefixCount);
          setShowScrollToLatest(true);
        }}
        onScroll={(event) => {
          // Revealing older rows adjusts scrollTop to preserve the reader's
          // position. That programmatic scroll must not re-arm live following
          // and immediately discard the newly revealed window.
          if (anchoring || prependAnchorRef.current || restoringPrependScrollRef.current) return;
          const scroller = event.currentTarget;
          // Only the reader's own navigation ends a completion pause, so the
          // programmatic scroll that showed the answer's start cannot re-arm
          // following and carry them to its end.
          if (completionPinnedRef.current) {
            setShowScrollToLatest(true);
            return;
          }
          if (restoredPrependScrollPendingRef.current) {
            const restoredTop = restoredPrependScrollTopRef.current;
            const movedAfterIntent = restoredPrependScrollUserIntentRef.current
              && restoredTop !== null
              && Math.abs(scroller.scrollTop - restoredTop) > 0.5;
            if (!movedAfterIntent) return;
            restoredPrependScrollPendingRef.current = false;
            restoredPrependScrollTopRef.current = null;
            restoredPrependScrollUserIntentRef.current = false;
          }
          const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX;
          const answeringQuestion = scroller.contains(document.activeElement) && document.activeElement?.closest(".agent-question-form");
          if (atEnd && !answeringQuestion) {
            followingEndRef.current = true;
            setHiddenPrefixOverride(null);
            setShowScrollToLatest(false);
          } else if (pointerNavigationPendingRef.current) {
            stopFollowing();
          } else if (!followingEndRef.current) {
            setShowScrollToLatest(true);
          }
        }}
        onWheel={(event) => {
          restoredPrependScrollUserIntentRef.current = true;
          completionPinnedRef.current = false;
          if (shouldCancelTimelineFollowForWheel(event.deltaY, event.currentTarget.scrollHeight > event.currentTarget.clientHeight + 1)) stopFollowing();
        }}
        onTouchMove={() => {
          restoredPrependScrollUserIntentRef.current = true;
          stopFollowing();
        }}
        onPointerDown={(event) => {
          // Child pointer input (copy buttons, links, selection) is not a new
          // scroll gesture and must not expose a delayed restoration event.
          if (event.target === event.currentTarget) {
            restoredPrependScrollUserIntentRef.current = true;
            completionPinnedRef.current = false;
          }
          if (event.button === 0 && event.currentTarget.scrollHeight > event.currentTarget.clientHeight + 1) {
            pointerNavigationPendingRef.current = true;
          }
        }}
        onKeyDown={(event) => {
          const targetIsControl = event.target instanceof Element
            && Boolean(event.target.closest("button, input, select, textarea, [role=button]"));
          if (
            event.key === "PageUp"
            || event.key === "PageDown"
            || event.key === "Home"
            || event.key === "End"
            || event.key === "ArrowUp"
            || event.key === "ArrowDown"
            || event.key === "Tab"
            || ((event.key === " " || event.key === "Spacebar") && !targetIsControl)
          ) {
            restoredPrependScrollUserIntentRef.current = true;
            completionPinnedRef.current = false;
          }
          if (
            event.key === "PageUp"
            || event.key === "Home"
            || event.key === "ArrowUp"
            || (event.shiftKey && (event.key === " " || event.key === "Spacebar"))
          ) {
            stopFollowing();
          }
        }}
      >
        {(hiddenPrefixCount > 0 || (history?.paginated && history.hasMore)) && !searching && (
          <div className="timeline-history-control">
            <button
              type="button"
              data-testid={hiddenPrefixCount > 0 ? "reveal-earlier" : "load-earlier"}
              disabled={anchoring || (hiddenPrefixCount === 0 && (history?.loading || !onLoadEarlier))}
              aria-busy={anchoring || (hiddenPrefixCount === 0 && history?.loading)}
              onClick={activateHistoryControl}
            >
              {hiddenPrefixCount > 0
                ? `Show ${Math.min(TIMELINE_MOUNT_ROWS, hiddenPrefixCount)} earlier messages`
                : history?.loading
                  ? "Loading earlier messages…"
                  : "Load earlier messages"}
            </button>
          </div>
        )}
        <TimelineHeader />
        <div ref={contentRef} className="flow-timeline-list">
          {searchWindowStart !== null && searchWindowEnd !== null && entries.slice(searchWindowStart, searchWindowEnd).map((entry, offset) => {
            const index = searchWindowStart + offset;
            return <div data-entry-index={index} data-entry-kind={entry.kind} data-entry-key={timelineEntryKey(entry, index)} key={timelineEntryKey(entry, index)}>
              <TimelineEntryContent
                activeEntryIndex={activeEntryIndex}
                activity={activity}
                entry={entry}
                revealIds={NO_IDS}
                index={index}
                slot={slots[index]}
                onApprovalRespond={onApprovalRespond}
                onEditMessage={onEditMessage}
                provider={provider}
                searchQuery={searchQuery}
              />
            </div>;
          })}
          {searchWindowEnd !== null && hiddenSearchGap > 0 && (
            <div className="timeline-window-gap" role="note">{hiddenSearchGap} entries between this result and the latest conversation</div>
          )}
          {suffixEntries.map((entry, offset) => {
            const index = hiddenPrefixCount + offset;
            return <div data-entry-index={index} data-entry-kind={entry.kind} data-entry-key={timelineEntryKey(entry, index)} key={timelineEntryKey(entry, index)}>
              <TimelineEntryContent
                activeEntryIndex={activeEntryIndex}
                activity={activity}
                entry={entry}
                revealIds={arrivals.reveal}
                index={index}
                slot={slots[index]}
                onApprovalRespond={onApprovalRespond}
                onEditMessage={onEditMessage}
                provider={provider}
                searchQuery={searchQuery}
              />
            </div>;
          })}
        </div>
        <TimelineFooter />
      </div>
      {showScrollToLatest && (
        <button
          type="button"
          className={`timeline-scroll-latest${latestLabel ? " has-label" : ""}`}
          onClick={jumpToLatest}
          aria-label={latestLabel ? `${latestLabel.replace("…", "")}: scroll to latest` : "Scroll to latest message"}
          title={latestLabel ? undefined : "Scroll to latest"}
        >
          {activity.running ? <PixelStatus state="working" size="xs" tone="current" /> : <ChevronDown size={16} aria-hidden="true" />}
          {latestLabel && <span>{latestLabel}</span>}
        </button>
      )}
    </div>
  );
}

export interface ChatTimelineProps {
  messages: ChatMessage[];
  activities: Activity[];
  running: boolean;
  /** The task store's actual current turn; idle notifications may precede its end. */
  activeTurnId?: string;
  /** Retained for callers; the live status line now names concrete activity. */
  thinkingLabel: string;
  /** Read-only environments can report awaiting state without raw approval params. */
  awaitingState?: "approval" | "input" | null;
  approval?: PendingApproval | null;
  provider?: Provider;
  searchQuery?: string;
  searchActiveMatch?: number;
  onSearchMatches?: (count: number) => void;
  history?: ThreadHistoryState;
  onLoadEarlier?: () => void;
  onEditMessage?: (text: string) => void;
  /** Sends a turn's prompt again (failed turns and the reply's Retry action). Local only. */
  /** Resend a prompt row (by id) with its images, as a new turn. */
  onRetryMessage?: (promptId: string) => void;
  onApprovalRespond?: (approval: PendingApproval, result: JsonObject) => void | Promise<void>;
  skills?: LocalSkill[];
  onOpenSkill?: (path: string) => void;
  /** A foreground send, never a restored history row or queued delivery. */
  submittedPromptId?: string;
}

function LocalMessageFeedback({ message, children }: { message: ChatMessage; children: (open: MessageFeedbackOpener) => ReactNode }) {
  return <>{children(useFeedbackMessageSource(message))}</>;
}
const LOCAL_TIMELINE_ENVIRONMENT: TimelineEnvironment = {
  tasks: useTaskStore,
  openExternalUrl: openUrl,
  mailbox: { get: getChildMailbox, subscribe: subscribeChildMailbox },
  deliverSteerNow: deliverClaudeSteerNow,
  Questions: LocalAsyncAgentQuestions,
  Feedback: LocalMessageFeedback,
  Image: LocalMessageImagePreview,
  readImageFile: readLocalMarkdownImage,
  htmlViews: LOCAL_HTML_VIEWS,
  canEdit: true, canApprove: true, canOpenSkills: true,
};

/** Explicit local boundary, also available to standalone history/detail callers. */
export function LocalTimelineEnvironment({ children }: { children: ReactNode }) {
  const controls = useContext(SubAgentControls);
  const clock = useContext(SubAgentClock);
  const parentTurn = useContext(ParentRunTurnLabel);
  return <TimelineEnvironmentContext.Provider value={LOCAL_TIMELINE_ENVIRONMENT}>
    <TimelineSubAgentControls.Provider value={controls}><TimelineSubAgentClock.Provider value={clock}>
      <TimelineParentTurnLabel.Provider value={parentTurn}>{children}</TimelineParentTurnLabel.Provider>
    </TimelineSubAgentClock.Provider></TimelineSubAgentControls.Provider>
  </TimelineEnvironmentContext.Provider>;
}

export function ChatTimeline(props: ChatTimelineProps) {
  return <LocalTimelineEnvironment><TimelineContent {...props} /></LocalTimelineEnvironment>;
}

/** Remote callers must supply their environment; inherited local scopes are shadowed. */
export function TimelinePresentation({ environment, ...props }: ChatTimelineProps & { environment: TimelineEnvironment }) {
  return <TimelineEnvironmentContext.Provider value={environment}>
    <TimelineSubAgentControls.Provider value={null}><TimelineSubAgentClock.Provider value={0}>
      <TimelineParentTurnLabel.Provider value={null}><TimelineContent {...props} /></TimelineParentTurnLabel.Provider>
    </TimelineSubAgentClock.Provider></TimelineSubAgentControls.Provider>
  </TimelineEnvironmentContext.Provider>;
}

const TimelineContent = memo(function TimelineContent({
  messages, activities, running, activeTurnId, approval, provider = "openai", searchQuery,
  searchActiveMatch, onSearchMatches, history, onLoadEarlier, onEditMessage, onRetryMessage, onApprovalRespond,
  skills = NO_SKILLS, onOpenSkill, submittedPromptId, awaitingState,
}: ChatTimelineProps) {
  const environment = useTimelineEnvironment();
  const skillNavigation = useMemo(() => ({ skills, onOpenSkill }), [skills, onOpenSkill]);
  const storeAwaiting = useTimelineTask((state) => {
    const threadId = state.activeThreadId;
    return threadId ? awaitingUser(state.tasks[threadId]?.approvals) : null;
  });
  const awaiting = storeAwaiting ?? awaitingState ?? (approval ? "approval" : null);
  // Outcome, final-answer, live-status and summary inference always read the
  // source transcript. Friendly row projection happens only when rendering
  // individual operations in the details/inline surfaces.
  // Older versions recorded a permanent "no Git" row at thread start; a
  // notification replaces it, so saved and remote history hides that row only.
  const shownActivities = useMemo(() => withoutObsoleteCheckpointGitWarnings(activities), [activities]);
  const ordered = useMemo(() => orderedTimelineEntries(messages, shownActivities), [messages, shownActivities]);
  const runs = useMemo(() => timelineRuns(ordered), [ordered]);
  const runSource = useWorkLogRunSource(runs.byKey);
  const presented = useMemo(() => presentTimeline(ordered, runs, running, awaiting, activeTurnId), [activeTurnId, awaiting, ordered, runs, running]);
  // What the previous commit folded into the live run. Exposing its answer
  // pauses following even during hydration; only a genuine new completion
  // animates. Replaced history, thread switches (a new instance), search,
  // copy and ordinary rerenders never start a reveal.
  const liveSnapshotRef = useRef<LiveSnapshot>(NO_LIVE);
  const arrivals = useMemo(() => liveArrivals(presented, messages, history, liveSnapshotRef.current), [history, messages, presented]);
  useLayoutEffect(() => {
    liveSnapshotRef.current = liveSnapshot(presented, messages, history, liveSnapshotRef.current);
  }, [history, messages, presented]);
  // While the approval card is on screen it is the status: the live
  // "Waiting for approval · N steps" line above it would only repeat it.
  const entries = useMemo<TimelineEntry[]>(() => approval
    ? [...presented.filter((entry) => !(entry.kind === "work" && entry.state === "running" && entry.live?.category === "approval")), { kind: "approval", value: approval }]
    : presented, [approval, presented]);

  const matchIndices = useMemo(() => {
    const query = searchQuery?.trim().toLowerCase();
    if (!query) return NO_SEARCH_MATCHES;
    const hits: number[] = [];
    entries.forEach((entry, index) => {
      const haystack = entry.kind === "work"
        ? entry.value.map(workEntrySearchText).join(" ")
        : entry.kind === "thinking" || entry.kind === "approval" || entry.kind === "message" && isMythraNoticeMessage(entry.value) ? "" : workEntrySearchText(entry);
      if (haystack.toLowerCase().includes(query)) hits.push(index);
    });
    return hits;
  }, [entries, searchQuery]);
  useEffect(() => {
    onSearchMatches?.(matchIndices.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchIndices]);
  const activeEntryIndex = matchIndices.length
    ? matchIndices[((searchActiveMatch ?? 0) % matchIndices.length + matchIndices.length) % matchIndices.length]
    : -1;
  const subAgentControls = useContext(TimelineSubAgentControls);
  const liveSubAgentSummary = useMemo(() => {
    const spawns = activities.filter((activity) => activity.kind === "agent" && activity.agent?.action === "spawn");
    return spawns.length ? `Sub-agents: ${describeSubAgentActivity(summarizeSubAgentActivities(spawns, subAgentControls?.historyWorkers ?? subAgentControls?.workers ?? []))}` : "";
  }, [activities, subAgentControls?.historyWorkers, subAgentControls?.workers]);

  // ---- Activity details: owned here, never by a (virtualized) row ----
  const [selection, setSelection] = useState<ActivitySelection | null>(null);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const openerRef = useRef<HTMLElement | null>(null);
  const closeReasonRef = useRef<ActivityCloseReason>("user");
  const lastRunKeyRef = useRef<string | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const openActivity = useCallback((entry: WorkTimelineEntry, opener: HTMLElement | null, focusId?: string) => {
    const runKey = entry.runKey ?? LIVE_RUN_KEY;
    const run = runsRef.current.byKey.get(runKey);
    openerRef.current = opener;
    closeReasonRef.current = "user";
    lastRunKeyRef.current = runKey;
    setSelection({
      runKey,
      memberIds: selectionMembers(run ? run.entries : entry.value),
      turnId: entry.turnId,
      live: entry.state === "running",
      focusId: focusId ?? (entry.state === "running" || !entry.value[0] ? undefined : workItemId(entry.value[0])),
    });
  }, []);
  const closeActivity = useCallback((reason: ActivityCloseReason = "user") => {
    closeReasonRef.current = reason;
    setSelection(null);
  }, []);
  const latestWorkKey = useMemo(() => {
    for (let index = presented.length - 1; index >= 0; index -= 1) {
      const entry = presented[index];
      if (entry.kind === "work") return entry.runKey ?? null;
    }
    return null;
  }, [presented]);
  const presentedRef = useRef(presented);
  presentedRef.current = presented;
  const openRun = useCallback((runKey: string, opener: HTMLElement | null) => {
    const entry = presentedRef.current.find((item): item is WorkTimelineEntry => item.kind === "work" && item.runKey === runKey);
    if (entry) openActivity(entry, opener);
  }, [openActivity]);
  const activityControls = useMemo<ActivityRowControls>(() => ({
    openRunKey: selection?.runKey ?? null, onOpen: openActivity, latestWorkKey, onRetry: onRetryMessage, onOpenRun: openRun, running,
  }), [latestWorkKey, onRetryMessage, openActivity, openRun, running, selection?.runKey]);

  const selectedRun = useMemo<TimelineRun | undefined>(() => {
    if (!selection) return undefined;
    const direct = runs.byKey.get(selection.runKey);
    if (direct) return direct;
    for (const id of selection.memberIds) {
      const key = runs.keyById.get(id);
      if (key) return runs.byKey.get(key);
    }
    const byTurn = runForTurn(runs, selection.turnId);
    if (byTurn) return byTurn;
    // Opened before the run had (stable) entries: adopt the current run.
    if (selection.live && running) return liveRunFor(runs, activeTurnId) ?? { key: LIVE_RUN_KEY, entries: [] };
    return undefined;
  }, [activeTurnId, running, runs, selection]);
  // Latch the resolved run's identity as entries arrive, so completion (which
  // ends the live fallback) or a re-keyed prompt never loses the window.
  useEffect(() => {
    if (!selection || !selectedRun || selectedRun.key === LIVE_RUN_KEY) return;
    const memberIds = selectionMembers(selectedRun.entries);
    const turnId = selection.turnId ?? (selection.live ? activeTurnId : undefined)
      ?? selectedRun.entries.map(workItemTurnId).find(Boolean);
    if (selectedRun.key === selection.runKey && turnId === selection.turnId
      && memberIds.length === selection.memberIds.length && memberIds.every((id, index) => id === selection.memberIds[index])) return;
    lastRunKeyRef.current = selectedRun.key;
    setSelection((current) => current && { ...current, runKey: selectedRun.key, memberIds, turnId });
  }, [activeTurnId, selectedRun, selection]);
  // A run that no longer exists (thread history replaced) closes cleanly.
  useEffect(() => {
    if (selection && !selectedRun) closeActivity();
  }, [closeActivity, selectedRun, selection]);

  const details = useMemo(() => {
    if (!selectedRun) return undefined;
    const groups = presented.filter((entry): entry is WorkTimelineEntry => entry.kind === "work" && entry.runKey === selectedRun.key);
    const hidden = groups.flatMap((group) => group.value);
    const hiddenIds = new Set(hidden.flatMap(workItemIds));
    const visibleIds = new Set(selectedRun.entries.flatMap(workItemIds).filter((id) => !hiddenIds.has(id)));
    const liveGroup = groups.find((group) => group.state === "running");
    const run: ActivityDetailsRun = liveGroup
      ? { entries: selectedRun.entries, state: "running", label: liveGroup.live?.label, category: liveGroup.live?.category }
      : {
        entries: selectedRun.entries,
        state: groups[0]?.state ?? settledRunPresentationState(selectedRun.entries, activeTurnId).state,
        summary: groups[0]?.skillCount !== undefined ? undefined
          : workSummaryText(hidden, groups[0]?.state ?? "completed", false, groups.some((group) => group.completionUnconfirmed),
            workDuration(hidden) ?? workDuration(selectedRun.entries)),
        unconfirmed: groups.some((group) => group.unconfirmed),
      };
    return { run, visibleIds };
  }, [activeTurnId, presented, selectedRun]);

  // A blocking approval outranks reading: close so its own surface is usable.
  useEffect(() => {
    if (approval) closeActivity("approval");
  }, [approval, closeActivity]);
  const isOpen = selection !== null;
  useEffect(() => {
    if (!isOpen) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      if (document.querySelector("[data-approval-modal]")) closeActivity("approval");
    };
    check();
    const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(check); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [closeActivity, isOpen]);

  // After closing, return focus only if nothing else has claimed it. The
  // opener may have remounted (the live line became a settled row).
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      return;
    }
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    const reason = closeReasonRef.current;
    closeReasonRef.current = "user";
    if (reason === "navigate") return;
    if (reason === "approval") {
      const modal = document.querySelector<HTMLElement>("[data-approval-modal]");
      if (modal) {
        (modal.querySelector<HTMLElement>("input, select, textarea") ?? modal).focus();
        return;
      }
    }
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const opener = openerRef.current;
    const replacement = Array.from(document.querySelectorAll<HTMLElement>("[data-activity-run]"))
      .find((element) => element.dataset.activityRun === lastRunKeyRef.current);
    const target = opener?.isConnected ? opener : replacement ?? document.querySelector<HTMLElement>("[data-testid='timeline-scroller']");
    target?.focus({ preventScroll: true });
  }, [isOpen]);

  // Navigating search results onto a very long run opens the activity window
  // at the match. Typing never opens it; only explicit next/previous does.
  const searchNavRef = useRef({ query: searchQuery?.trim() ?? "", match: searchActiveMatch ?? 0 });
  useEffect(() => {
    const previous = searchNavRef.current;
    const query = searchQuery?.trim() ?? "";
    const match = searchActiveMatch ?? 0;
    searchNavRef.current = { query, match };
    if (!query || previous.query !== query || previous.match === match) return;
    const entry = entries[activeEntryIndex];
    if (entry?.kind !== "work") return;
    const needle = query.toLowerCase();
    const items = entry.value
      .flatMap((item): Array<{ kind: "message"; value: ChatMessage } | { kind: "activity"; value: Activity }> => item.kind === "message" || item.kind === "activity"
        ? [item] : item.value.map((value) => ({ kind: "activity" as const, value })));
    const at = items.findIndex((item) => workEntrySearchText(item).toLowerCase().includes(needle));
    // The work log opens in place at its match (WorkLog); only a hit older
    // than the steps it shows in place needs the full activity window.
    if (at < 0 || items.length - at <= WORK_LOG_STEP_WINDOW) return;
    openActivity(entry, null, items[at].value.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchActiveMatch, searchQuery]);

  // The question may sit above the mounted suffix of rows; the timeline
  // mounts that exact row before scrolling to and focusing it.
  const [reveal, setReveal] = useState<TimelineReveal | null>(null);
  const answerQuestion = useCallback((message: ChatMessage) => {
    closeActivity("navigate");
    setReveal((current) => ({ key: `message-${message.id}`, token: (current?.token ?? 0) + 1 }));
  }, [closeActivity]);
  // Leaving for Settings or a child thread closes the window first so no
  // native modal outlives its timeline or covers the destination.
  const modalSkillNavigation = useMemo(() => ({
    skills,
    onOpenSkill: onOpenSkill && ((path: string) => { closeActivity("navigate"); onOpenSkill(path); }),
  }), [closeActivity, onOpenSkill, skills]);
  const modalSubAgentControls = useMemo(() => subAgentControls && {
    ...subAgentControls,
    // Stay open until the child actually opens: a rejected open (for
    // example an unresolved child conversation) reports in its relay card.
    onOpen: async (worker: SubAgentWorker) => {
      await subAgentControls.onOpen(worker);
      closeActivity("navigate");
    },
  }, [closeActivity, subAgentControls]);

  return (
    <SkillNavigation.Provider value={skillNavigation}><WorkLogRuns.Provider value={runSource}><FlowTimeline
      activeEntryIndex={activeEntryIndex}
      activity={activityControls}
      entries={entries}
      arrivals={arrivals}
      submittedPromptId={submittedPromptId}
      reveal={reveal}
      liveSubAgentSummary={liveSubAgentSummary}
      history={history}
      onLoadEarlier={onLoadEarlier}
      onApprovalRespond={onApprovalRespond}
      onEditMessage={onEditMessage}
      provider={provider}
      searchQuery={searchQuery}
      searchActiveMatch={searchActiveMatch}
    /></WorkLogRuns.Provider>
    {selection && details && <>
      <span ref={anchorRef} hidden />
      <SkillNavigation.Provider value={modalSkillNavigation}>
        <TimelineSubAgentControls.Provider value={modalSubAgentControls}>
          <WorkHistoryStreaming.Provider value={searchQuery?.trim() ? WORK_HISTORY_SEARCHING : WORK_HISTORY_STREAMING}>
            <ActivityDetailsModal
              run={details.run}
              visibleIds={details.visibleIds}
              focusId={selection.focusId}
              searchQuery={searchQuery}
              sourceRef={anchorRef}
              renderMessage={renderActivityMessage}
              renderSubAgents={renderActivitySubAgents}
              onAnswerQuestion={environment.Questions && environment.canApprove ? answerQuestion : undefined}
              onClose={closeActivity}
            />
          </WorkHistoryStreaming.Provider>
        </TimelineSubAgentControls.Provider>
      </SkillNavigation.Provider>
    </>}
    </SkillNavigation.Provider>
  );
});

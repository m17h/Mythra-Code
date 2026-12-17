import { acknowledgeClaudeTerminalReceipt, parseClaudeRateLimitEvent, type ClaudeEvent } from "./claude";
import { auditEvent, type JsonObject } from "./codex";
import type { ProviderRateLimits } from "./providerUsage";
import type { Activity, ActivityToolEvidence, ChatMessage } from "../types";
import { claudeToolSkillUsage, validSkillUsage } from "./skillUsage";
import type { TokenUsageView } from "../components/StudioDock";
import { useTaskStore } from "./taskStore";
import { noteAssistantText, noteProviderEvent, noteThinkingText } from "./firstTokenTiming";
import { compactionActivity, compactionState, compactionTitle } from "./contextCompaction";
import { consumeProviderStopIntent } from "./providerStopIntent";
import { annotateThreadUsage, claudeCanonicalModel, recordClaudeNativeRequest, reconcileClaudeNativeUsage, reportThreadContextUsage, usageForThread } from "./usageLedger";
import { mergedUsageEvidence } from "./usageEvidence";
import { claudeWrapUpLimitReachedText, parseClaudeContinuation, useClaudeContinuationStore } from "./claudeContinuation";
import { CLAUDE_USAGE_LIMIT_EXPLANATION, claudeResultError } from "./claudeUsageLimit";
import { isActiveAgentRecord, workerStatusFromAgentRecord } from "./subAgentActivity";
import { boundedNativeText, type NativeAgentLink, type NativeAgentReadout } from "./nativeAgentLinks";
import { coordinationInput, coordinationResult } from "./coordinationProvenance";
import type { RecoveryContext } from "./engine/providerRecovery";

interface ClaudeBlock {
  id: string;
  name: string;
  input: string;
  turnId: string;
}

/** The message currently streaming in a thread's turn. A message_start with
 * no provider id (or deltas with no start) gets a fresh locally generated row
 * id, so a later message never lands in an already finalized fallback row. */
interface ClaudeStream { id: string; turnId: string; generated: boolean; claimed?: boolean }
const streams = new Map<string, ClaudeStream>();
/** Per thread, for the current turn: provider assistant id -> transcript row
 * id, only when that provider message completed the generated stream row it
 * was streamed into. Lets the terminal identity find its row. */
const assistantRowIds = new Map<string, { turnId: string; rows: Map<string, string> }>();
/** Per thread, for the current turn: each row's text blocks so far. Claude
 * Code emits one assistant envelope per content block under one message id
 * (thinking, text and tool_use envelopes share it), so a single-block
 * envelope adds a block; an envelope with several blocks is the message so
 * far and replaces them. */
const assistantTexts = new Map<string, { turnId: string; rows: Map<string, string[]> }>();
const blocks = new Map<string, Map<number, ClaudeBlock>>();
/** Per thread, for the current turn: how many reasoning rows its root
 * thinking blocks have used and the block streaming now. Each block that
 * shows text is its own reasoning row (the first keeps the turn's
 * `thinking-<turn>` id), settled when the block stops, so thinking that
 * resumes after a tool is the run's latest step and the live line moves on
 * once the model starts answering. A block with no text (omitted or
 * unsupported summaries) creates no row and gives its id to the next block,
 * so such a turn saves exactly the rows it did before blocks were split. */
const thinkingBlocks = new Map<string, { turnId: string; count: number; hasText: boolean; open?: { index: number; id: string } }>();

/** Only identities, lengths and counters, never a second copy of model output or
 * partially streamed tool inputs. Complete tool envelopes carry their inputs. */
export interface ClaudeStreamResume {
  stream?: ClaudeStream;
  completedLength?: number;
  providerId?: string;
  partial?: { usage: TokenUsageView; byModel: [string, TokenUsageView][]; messageIds: string[] };
  thinking?: { turnId: string; count: number; hasText: boolean; open?: { index: number; id: string } };
}

export function claudeStreamResume(threadId: string, turnId: string): ClaudeStreamResume {
  const stream = streams.get(threadId);
  const thinking = thinkingBlocks.get(threadId);
  const texts = assistantTexts.get(threadId);
  const aliases = assistantRowIds.get(threadId);
  const partial = partialUsage.get(`${threadId}\0${turnId}`);
  return {
    ...(partial ? { partial: {
      usage: partial.usage, byModel: [...partial.byModel], messageIds: [...partial.messageIds],
    } } : {}),
    ...(stream?.turnId === turnId ? {
      stream: { ...stream },
      providerId: stream.generated && stream.claimed && aliases?.turnId === turnId
        ? [...aliases.rows].find(([, rowId]) => rowId === stream.id)?.[0] : undefined,
      completedLength: texts?.turnId === turnId
        ? texts.rows.get(stream.id)?.reduce((sum, block) => sum + block.length, 0) : undefined,
    } : {}),
    ...(thinking?.turnId === turnId ? { thinking: { ...thinking } } : {}),
  };
}

export function restoreClaudeStream(threadId: string, turnId: string, resume?: ClaudeStreamResume): void {
  const key = `${threadId}\0${turnId}`;
  const partial = resume?.partial;
  if (partial?.usage && Array.isArray(partial.messageIds) && Array.isArray(partial.byModel)
    && partial.byModel.every((entry) => Array.isArray(entry) && entry.length === 2) && !partialUsage.has(key)) {
    partialUsage.set(key, {
      usage: partial.usage, byModel: new Map(partial.byModel), messageIds: new Set(partial.messageIds),
    });
  }
  const stream = resume?.stream;
  if (stream?.turnId === turnId && typeof stream.id === "string" && !streams.has(threadId)) {
    streams.set(threadId, { ...stream });
    if (typeof resume?.providerId === "string") {
      assistantRowIds.set(threadId, { turnId, rows: new Map([[resume.providerId, stream.id]]) });
    }
    const length = resume?.completedLength;
    if (length && Number.isSafeInteger(length) && length > 0) {
      const row = useTaskStore.getState().tasks[threadId]?.messages.find((entry) =>
        entry.turnId === turnId && entry.id === stream.id && entry.role === "assistant");
      if (row && row.text.length >= length) {
        assistantTexts.set(threadId, { turnId, rows: new Map([[stream.id, [row.text.slice(0, length)]]]) });
      }
    }
  }
  const thinking = resume?.thinking;
  if (thinking?.turnId === turnId && Number.isSafeInteger(thinking.count) && !thinkingBlocks.has(threadId)) {
    thinkingBlocks.set(threadId, { ...thinking });
  }
}

/** Forgets a turn's thinking-block state on any terminal path (result, process
 * exit, or a retired turn's late terminal event), unless a newer turn owns it. */
function clearThinkingBlocks(threadId: string, turnId: string): void {
  if (thinkingBlocks.get(threadId)?.turnId === turnId) thinkingBlocks.delete(threadId);
}

function thinkingRowId(turnId: string, count: number): string {
  return count <= 1 ? `thinking-${turnId}` : `thinking-${turnId}-${count}`;
}

/** Marks a streamed reasoning row complete, after its last delta is applied. */
function settleThinkingRows(threadId: string, matches: (id: string) => boolean): void {
  const store = useTaskStore.getState();
  store.flushDeltas();
  for (const activity of useTaskStore.getState().tasks[threadId]?.activities ?? []) {
    if (activity.kind !== "reasoning" || !matches(activity.id) || !activity.detail) continue;
    if (activity.status === "completed") continue;
    store.upsertActivity(threadId, { ...activity, status: "completed" });
  }
}
interface ClaudePartialUsage {
  usage: TokenUsageView;
  byModel: Map<string, TokenUsageView>;
  messageIds: Set<string>;
}
const partialUsage = new Map<string, ClaudePartialUsage>();
/** One app turn can contain several Claude queries while steering/background
 * work resumes it. A held query result is also replayed as its terminal result
 * when nothing resumes, so consume each exact provider receipt only once. */
const resultUsageReceipts = new Map<string, { receipts: Set<string>; assistantIds: Set<string> }>();
interface ClaudeUsageMessage {
  threadId: string;
  turnId: string;
  parentToolId: string;
  messageId: string;
  model: string;
  usage: JsonObject;
  streamed: boolean;
  finished: boolean;
  actualOutputTokens?: number;
  childThreadId?: string;
  projectPath?: string;
}
const usageMessages = new Map<string, ClaudeUsageMessage>();
const activeUsageMessages = new Map<string, string>();
/** Shared across raw launch-tool aliases for the same provider message. */
const acceptedUsageMessages = new Map<string, { threadId: string; turnId: string; inputRecorded: boolean; recordedOutputTokens: number }>();
const UNATTRIBUTED_MODEL = "unattributed";

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function hasVisibleText(value: unknown): boolean {
  return text(value).trim().length > 0;
}

/** The result boundary runs after queued deltas are flushed, so the timeline
 * is the authoritative record of whether this turn produced anything the user
 * can see, including a diagnostic activity. Live turns remain loaded while
 * active. Deriving this avoids process-local flags drifting across concurrent
 * threads, process exits, transcript hydration, or delayed retired events. */
function turnHasTimelineOutput(threadId: string, turnId: string): boolean {
  const task = useTaskStore.getState().tasks[threadId];
  if (!task) return false;
  const lastMessage = task.messages[task.messages.length - 1];
  // Allowance telemetry says whether work may continue, not whether Claude
  // returned a response. It must not suppress final-result answer recovery or
  // hide an empty success; keep looking for actual work before the notice.
  let lastActivity: Activity | undefined;
  for (let index = task.activities.length - 1; index >= 0; index--) {
    const activity = task.activities[index];
    if (activity.id.startsWith("claude-continuation-")) continue;
    lastActivity = activity;
    break;
  }
  return task.assistantOutputTurnId === turnId
    || Boolean(lastMessage?.turnId === turnId && lastMessage.role === "assistant" && hasVisibleText(lastMessage.text))
    || lastActivity?.turnId === turnId;
}

function terminalTurnStatus(status: string | undefined): boolean {
  return status === "completed" || status === "failed" || status === "interrupted";
}

/** Only an explicitly requested standalone `/compact` that the provider
 * confirmed (a completed compaction with its boundary) has no answer to
 * deliver. Automatic, failed or unfinished compaction inside an ordinary
 * request does not replace that request's final response. */
function explicitCompactionCompleted(threadId: string, turnId: string): boolean {
  const task = useTaskStore.getState().tasks[threadId];
  if (!task) return false;
  let prompt: ChatMessage | undefined;
  for (let index = task.messages.length - 1; index >= 0 && !prompt; index -= 1) {
    const entry = task.messages[index];
    if (entry.role === "user" && entry.turnId === turnId) prompt = entry;
  }
  if (!prompt || !/^\/compact(?:\s|$)/.test(prompt.text.trim())) return false;
  const activities = task.activities.filter((activity) => activity.turnId === turnId);
  const compactions = activities.filter((activity) => activity.kind === "compaction");
  return compactions.length > 0
    && compactions.every((activity) => compactionState(activity.status) === "complete" && Boolean(activity.compaction?.boundaryId))
    && activities.every((activity) => activity.kind === "compaction" || activity.kind === "reasoning")
    && !task.messages.some((entry) => entry.role === "assistant" && entry.turnId === turnId && hasVisibleText(entry.text));
}

function currentStream(threadId: string, turnId: string): ClaudeStream {
  const stream = streams.get(threadId);
  if (stream?.turnId === turnId) return stream;
  const generated = { id: `claude-${turnId}-${crypto.randomUUID()}`, turnId, generated: true };
  streams.set(threadId, generated);
  return generated;
}

/** The transcript row for a provider assistant message. Only the current
 * generated stream row can be claimed, once, by the first provider id that
 * completes it; a differing explicit stream id is a different message. */
function assistantRowId(threadId: string, turnId: string, providerId: string): string {
  const previous = assistantRowIds.get(threadId);
  const rows = previous?.turnId === turnId ? previous.rows : undefined;
  const aliased = rows?.get(providerId);
  if (aliased) return aliased;
  const stream = streams.get(threadId);
  if (stream?.turnId !== turnId || !stream.generated || stream.claimed) return providerId;
  stream.claimed = true;
  const next = rows ?? new Map<string, string>();
  next.set(providerId, stream.id);
  assistantRowIds.set(threadId, { turnId, rows: next });
  return stream.id;
}

function aggregatedAssistantText(threadId: string, turnId: string, rowId: string, blockCount: number, answer: string): string {
  let state = assistantTexts.get(threadId);
  if (!state || state.turnId !== turnId) {
    state = { turnId, rows: new Map() };
    assistantTexts.set(threadId, state);
  }
  const texts = blockCount > 1 ? [answer] : [...(state.rows.get(rowId) ?? []), answer];
  state.rows.set(rowId, texts);
  return texts.join("");
}

function clearUsageMessageState(threadId: string, turnId?: string): void {
  for (const [key, message] of usageMessages) {
    if (message.threadId !== threadId || (turnId && message.turnId !== turnId)) continue;
    flushNativeUsageMessage(message);
    usageMessages.delete(key);
  }
  for (const [key, accepted] of acceptedUsageMessages) {
    if (accepted.threadId === threadId && (!turnId || accepted.turnId === turnId)) acceptedUsageMessages.delete(key);
  }
  for (const [key, messageKey] of activeUsageMessages) {
    if (!usageMessages.has(messageKey)) activeUsageMessages.delete(key);
  }
  for (const key of resultUsageReceipts.keys()) {
    if (turnId ? key === `${threadId}\0${turnId}` : key.startsWith(`${threadId}\0`)) resultUsageReceipts.delete(key);
  }
}

function clearAssistantTurnState(threadId: string): void {
  clearUsageMessageState(threadId);
  streams.delete(threadId);
  assistantRowIds.delete(threadId);
  assistantTexts.delete(threadId);
}

/** Release the native receipt only once this exact turn is no longer owned:
 * a refused completion keeps it available to health reconciliation. */
function acknowledgeSettledTurn(threadId: string, turnId: string): void {
  if (useTaskStore.getState().tasks[threadId]?.activeTurnId === turnId) return;
  void acknowledgeClaudeTerminalReceipt(threadId, turnId).catch(() => {});
}

/**
 * A retired Claude process must never reclaim the thread after a newer turn
 * starts or append more output after its own result. Native process cleanup is
 * the primary boundary; this is the transcript-side safety net for delayed OS
 * events and conversations saved by older Mythra Code versions.
 */
function isRetiredClaudeTurn(threadId: string, turnId: string): boolean {
  const task = useTaskStore.getState().tasks[threadId];
  if (!task) return false;
  if (task.activeTurnId && task.activeTurnId !== turnId) return true;
  if (task.activeTurnId === turnId) return false;
  if (task.lastCompletedTurnId === turnId) return true;
  return task.messages.some((entry) => entry.turnId === turnId && terminalTurnStatus(entry.turnStatus))
    || task.activities.some((entry) => entry.turnId === turnId && terminalTurnStatus(entry.turnStatus));
}

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function usageView(value: unknown): TokenUsageView | null {
  const usage = object(value);
  if (!Object.keys(usage).length) return null;
  const inputTokens =
    number(usage.input_tokens) +
    number(usage.cache_creation_input_tokens) +
    number(usage.cache_read_input_tokens);
  const cachedInputTokens = number(usage.cache_read_input_tokens);
  const cacheWriteInputTokens = number(usage.cache_creation_input_tokens);
  // The same writes split by cache duration; 1-hour writes bill at a higher rate.
  const cacheWrite1hInputTokens = Math.min(cacheWriteInputTokens, Math.max(0, number(object(usage.cache_creation).ephemeral_1h_input_tokens)));
  const outputTokens = number(usage.output_tokens);
  return {
    totalTokens: inputTokens + outputTokens,
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    cacheReadReported: Number.isSafeInteger(usage.cache_read_input_tokens) && Number(usage.cache_read_input_tokens) >= 0,
    cacheWriteReported: Number.isSafeInteger(usage.cache_creation_input_tokens) && Number(usage.cache_creation_input_tokens) >= 0,
    tokenAvailability: Number.isSafeInteger(usage.input_tokens) && Number(usage.input_tokens) >= 0 && Number.isSafeInteger(usage.output_tokens) && Number(usage.output_tokens) >= 0 ? "reported" : "partial",
    cacheWrite1hInputTokens,
    outputTokens,
    reasoningOutputTokens: 0,
    contextWindow: null,
  };
}

function addUsage(left: TokenUsageView, right: TokenUsageView): TokenUsageView {
  return {
    totalTokens: left.totalTokens + right.totalTokens,
    inputTokens: left.inputTokens + right.inputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    cacheWriteInputTokens: (left.cacheWriteInputTokens ?? 0) + (right.cacheWriteInputTokens ?? 0),
    cacheWrite1hInputTokens: (left.cacheWrite1hInputTokens ?? 0) + (right.cacheWrite1hInputTokens ?? 0),
    outputTokens: left.outputTokens + right.outputTokens,
    reasoningOutputTokens: left.reasoningOutputTokens + right.reasoningOutputTokens,
    contextWindow: null,
    ...mergedUsageEvidence(left, right),
  };
}

function usageChannelKey(threadId: string, turnId: string, parentToolId: string): string {
  return JSON.stringify([threadId, turnId, parentToolId]);
}

function observeUsageMessage(threadId: string, turnId: string, parentToolId: string, assistant: JsonObject, projectPath?: string, streamed = false): ClaudeUsageMessage | undefined {
  const messageId = text(assistant.id);
  if (!messageId) return undefined;
  const channel = usageChannelKey(threadId, turnId, parentToolId);
  const key = JSON.stringify([threadId, turnId, parentToolId, messageId]);
  let message = usageMessages.get(key);
  const alreadyObserved = Boolean(message);
  if (!message) {
    message = { threadId, turnId, parentToolId, messageId, model: text(assistant.model), usage: object(assistant.usage), streamed, finished: false, projectPath };
    usageMessages.set(key, message);
  } else {
    message.usage = { ...message.usage, ...object(assistant.usage) };
    message.model = text(assistant.model) || message.model;
    message.streamed ||= streamed;
  }
  const previousKey = activeUsageMessages.get(channel);
  const previous = previousKey ? usageMessages.get(previousKey) : undefined;
  if (!previous || previousKey === key || (!alreadyObserved && (streamed || previous.finished || !previous.streamed))) {
    if (previous && previousKey !== key) flushNativeUsageMessage(previous);
    activeUsageMessages.set(channel, key);
  }
  return message;
}

function requestContext(rawUsage: JsonObject, actualOutputTokens?: number): Pick<TokenUsageView,
  "contextTokens" | "contextInputTokens" | "contextOutputTokens" | "contextCachedInputTokens" | "contextReasoningOutputTokens" | "contextWindow"
> {
  const usage = usageView({ ...rawUsage, output_tokens: actualOutputTokens ?? 0 });
  const completeInput = Number.isSafeInteger(rawUsage.input_tokens) && Number(rawUsage.input_tokens) >= 0
    && usage?.cacheReadReported === true && usage.cacheWriteReported === true;
  return {
    contextTokens: completeInput && actualOutputTokens !== undefined ? usage!.inputTokens + actualOutputTokens : undefined,
    contextInputTokens: completeInput ? usage!.inputTokens : undefined,
    contextOutputTokens: actualOutputTokens,
    contextCachedInputTokens: usage?.cacheReadReported ? usage.cachedInputTokens : undefined,
    contextReasoningOutputTokens: undefined,
    contextWindow: null,
  };
}

function publishRootRequestContext(message: ClaudeUsageMessage): void {
  if (message.parentToolId || message.model === "<synthetic>"
    || activeUsageMessages.get(usageChannelKey(message.threadId, message.turnId, ""))
      !== JSON.stringify([message.threadId, message.turnId, "", message.messageId])) return;
  const usage = reportThreadContextUsage(message.threadId, requestContext(message.usage, message.actualOutputTokens));
  useTaskStore.setState((state) => {
    const task = state.tasks[message.threadId];
    if (!task) return state;
    return { tasks: { ...state.tasks, [message.threadId]: { ...task, usage } } };
  });
}

function flushNativeUsageMessage(message: ClaudeUsageMessage): void {
  if (!message.childThreadId || message.model === "<synthetic>") return;
  const acceptedKey = JSON.stringify([message.threadId, message.turnId, message.messageId]);
  const previous = acceptedUsageMessages.get(acceptedKey);
  // A cutoff can arrive after valid cumulative output telemetry but before
  // message_stop. Keep those observed tokens as a lower bound; the missing
  // completion still makes the request partial.
  const actualOutputTokens = message.actualOutputTokens;
  if (previous?.inputRecorded && (actualOutputTokens === undefined || actualOutputTokens <= previous.recordedOutputTokens)) return;
  const inputUsage = usageView({ ...message.usage, output_tokens: 0 });
  if (!inputUsage) return;
  const accepted = recordClaudeNativeRequest({
    parentThreadId: message.threadId, childThreadId: message.childThreadId,
    model: message.model ? claudeCanonicalModel(message.model) : UNATTRIBUTED_MODEL,
    projectPath: message.projectPath, inputUsage,
    actualOutputTokens,
    outputComplete: message.finished,
    inputAlreadyRecorded: previous?.inputRecorded,
    previousOutputTokens: previous?.recordedOutputTokens,
    messageId: message.messageId, turnId: message.turnId,
  });
  acceptedUsageMessages.set(acceptedKey, { ...accepted, threadId: message.threadId, turnId: message.turnId });
}

function observeUsageDelta(threadId: string, turnId: string, parentToolId: string, stream: JsonObject): void {
  const key = activeUsageMessages.get(usageChannelKey(threadId, turnId, parentToolId));
  const message = key ? usageMessages.get(key) : undefined;
  if (!message) return;
  if (stream.type === "message_delta") {
    const outputTokens = object(stream.usage).output_tokens;
    // Anthropic's streamed message_delta usage is cumulative for this exact
    // request. Assistant envelopes instead contain message_start placeholders.
    if (typeof outputTokens === "number" && Number.isSafeInteger(outputTokens) && outputTokens >= 0) {
      message.actualOutputTokens = Math.max(message.actualOutputTokens ?? 0, outputTokens);
      if (text(object(stream.delta).stop_reason)) message.finished = true;
      if (message.finished) flushNativeUsageMessage(message);
      publishRootRequestContext(message);
    }
  } else if (stream.type === "message_stop") {
    message.finished = true;
    flushNativeUsageMessage(message);
    publishRootRequestContext(message);
  }
}

function remainingUsage(total: TokenUsageView, recorded: TokenUsageView): TokenUsageView {
  const inputTokens = Math.max(0, total.inputTokens - recorded.inputTokens);
  const outputTokens = Math.max(0, total.outputTokens - recorded.outputTokens);
  return {
    totalTokens: inputTokens + outputTokens,
    inputTokens,
    cachedInputTokens: Math.max(0, total.cachedInputTokens - recorded.cachedInputTokens),
    cacheWriteInputTokens: Math.max(0, (total.cacheWriteInputTokens ?? 0) - (recorded.cacheWriteInputTokens ?? 0)),
    cacheWrite1hInputTokens: Math.max(0, (total.cacheWrite1hInputTokens ?? 0) - (recorded.cacheWrite1hInputTokens ?? 0)),
    outputTokens,
    reasoningOutputTokens: Math.max(0, total.reasoningOutputTokens - recorded.reasoningOutputTokens),
    contextWindow: null,
    cacheReadReported: total.cacheReadReported === true && (!recorded.inputTokens || recorded.cacheReadReported === true),
    cacheWriteReported: total.cacheWriteReported === true && (!recorded.inputTokens || recorded.cacheWriteReported === true),
    tokenAvailability: total.tokenAvailability === "partial" || recorded.tokenAvailability === "partial" ? "partial" : total.tokenAvailability,
  };
}

function recordAssistantUsage(threadId: string, turnId: string, messageId: string, model: string, value: unknown, projectPath?: string): void {
  const usage = usageView(value);
  if (!usage || usage.totalTokens <= 0) return;
  const key = `${threadId}\0${turnId}`;
  const current = partialUsage.get(key);
  if (current?.messageIds.has(messageId) || resultUsageReceipts.get(key)?.assistantIds.has(messageId)) return;
  const resolvedModel = model ? claudeCanonicalModel(model) : UNATTRIBUTED_MODEL;
  annotateThreadUsage(threadId, { provider: "claude", model: resolvedModel, projectPath });
  const observed = usageMessages.get(JSON.stringify([threadId, turnId, "", messageId]));
  // The root assistant message is one model request. Its prompt includes
  // uncached input plus cache reads/writes; the result remainder below is
  // aggregate billing data and must never replace this context snapshot.
  // Parent-linked native children return before reaching this recorder.
  const isLatestRequest = activeUsageMessages.get(usageChannelKey(threadId, turnId, ""))
    === JSON.stringify([threadId, turnId, "", messageId]);
  const contextSnapshot = model === "<synthetic>" || !isLatestRequest ? {} : {
    contextSnapshotReported: true,
    ...requestContext(object(value), observed?.actualOutputTokens),
  };
  useTaskStore.getState().addUsage(threadId, {
    ...usage,
    ...contextSnapshot,
  }, `claude-assistant:${messageId}`, turnId);
  const byModel = new Map(current?.byModel);
  byModel.set(resolvedModel, byModel.has(resolvedModel) ? addUsage(byModel.get(resolvedModel)!, usage) : usage);
  partialUsage.set(key, {
    usage: current ? addUsage(current.usage, usage) : usage,
    byModel,
    messageIds: new Set([...(current?.messageIds ?? []), messageId]),
  });
  if (partialUsage.size > 100) {
    // Evict the oldest-inserted turn that is not currently live; dropping a
    // live turn's partial record would double count its usage at the result.
    const tasks = useTaskStore.getState().tasks;
    let evictKey: string | undefined;
    for (const candidate of partialUsage.keys()) {
      const separator = candidate.indexOf("\0");
      const candidateThread = candidate.slice(0, separator);
      const candidateTurn = candidate.slice(separator + 1);
      if (tasks[candidateThread]?.activeTurnId === candidateTurn) continue;
      evictKey = candidate;
      break;
    }
    partialUsage.delete(evictKey ?? (partialUsage.keys().next().value as string));
  }
}

/** After --resume, modelUsage is cumulative for the session while result.usage
 * covers only this turn (observed with Claude Code 2.1.283). A snapshot naming
 * one model, containing every component of the turn, and agreeing with every
 * model observed during the turn still proves which model owns the remainder.
 * Multi-model sessions cannot be split this way and stay unattributed. */
function sessionSnapshotRemainder(byModel: Map<string, TokenUsageView>, total: TokenUsageView, partial?: ClaudePartialUsage): Map<string, TokenUsageView> | null {
  if (byModel.size !== 1) return null;
  const [model, session] = [...byModel][0];
  const uncached = (usage: TokenUsageView) => usage.inputTokens - usage.cachedInputTokens - (usage.cacheWriteInputTokens ?? 0);
  if (uncached(session) < uncached(total) || session.outputTokens < total.outputTokens
    || session.cachedInputTokens < total.cachedInputTokens
    || (session.cacheWriteInputTokens ?? 0) < (total.cacheWriteInputTokens ?? 0)) return null;
  if ([...(partial?.byModel.keys() ?? [])].some((observed) => observed !== model)) return null;
  const rest = partial ? remainingUsage(total, partial.usage) : total;
  const pending1h = (total.cacheWrite1hInputTokens ?? 0) - (partial?.usage.cacheWrite1hInputTokens ?? 0);
  if (pending1h < 0 || pending1h > (rest.cacheWriteInputTokens ?? 0)) return null;
  return new Map([[model, { ...rest, cacheWrite1hInputTokens: pending1h }]]);
}

/** Claude's modelUsage may be a session snapshot rather than this turn. Accept
 * its model labels when each component reconciles with result.usage, or when a
 * single-model session snapshot safely contains the whole turn.
 * The cache-write duration is absent from modelUsage, so an unobserved 1-hour
 * remainder can only be assigned when exactly one model has unrecorded writes. */
function reconciledModelRemainder(value: unknown, total: TokenUsageView, partial?: ClaudePartialUsage): Map<string, TokenUsageView> | null {
  if (total.tokenAvailability === "partial" || total.tokenAvailability === "unavailable") return null;
  const raw = object(value);
  const entries = Object.entries(raw);
  if (!entries.length) return null;
  const byModel = new Map<string, TokenUsageView>();
  for (const [name, value] of entries) {
    const row = object(value);
    const fields = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"] as const;
    if (!name.trim() || fields.some((field) => !Number.isSafeInteger(row[field]) || Number(row[field]) < 0)) return null;
    const model = claudeCanonicalModel(name);
    const uncached = Number(row.inputTokens);
    const cached = Number(row.cacheReadInputTokens);
    const written = Number(row.cacheCreationInputTokens);
    const output = Number(row.outputTokens);
    const usage: TokenUsageView = {
      totalTokens: uncached + cached + written + output,
      inputTokens: uncached + cached + written,
      cachedInputTokens: cached,
      cacheWriteInputTokens: written,
      cacheReadReported: true, cacheWriteReported: true,
      cacheWrite1hInputTokens: 0,
      outputTokens: output,
      reasoningOutputTokens: 0,
      contextWindow: null,
    };
    byModel.set(model, byModel.has(model) ? addUsage(byModel.get(model)!, usage) : usage);
  }
  const combined = [...byModel.values()].reduce((sum, usage) => addUsage(sum, usage), {
    totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0,
    cacheWrite1hInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, contextWindow: null,
  });
  if (combined.inputTokens !== total.inputTokens || combined.outputTokens !== total.outputTokens
    || combined.cachedInputTokens !== total.cachedInputTokens
    || combined.cacheWriteInputTokens !== total.cacheWriteInputTokens) return sessionSnapshotRemainder(byModel, total, partial);

  const remainder = new Map<string, TokenUsageView>();
  for (const [model, usage] of byModel) {
    const recorded = partial?.byModel.get(model);
    if (recorded && (recorded.inputTokens > usage.inputTokens || recorded.outputTokens > usage.outputTokens
      || recorded.cachedInputTokens > usage.cachedInputTokens
      || (recorded.cacheWriteInputTokens ?? 0) > (usage.cacheWriteInputTokens ?? 0))) return null;
    remainder.set(model, recorded ? remainingUsage(usage, recorded) : usage);
  }
  if ([...(partial?.byModel.keys() ?? [])].some((model) => !byModel.has(model))) return null;
  const already1h = [...(partial?.byModel.values() ?? [])].reduce((sum, usage) => sum + (usage.cacheWrite1hInputTokens ?? 0), 0);
  const pending1h = (total.cacheWrite1hInputTokens ?? 0) - already1h;
  if (pending1h < 0) return null;
  if (pending1h > 0) {
    const candidates = [...remainder].filter(([, usage]) => (usage.cacheWriteInputTokens ?? 0) > 0);
    if (candidates.length !== 1 || pending1h > (candidates[0][1].cacheWriteInputTokens ?? 0)) return null;
    candidates[0][1].cacheWrite1hInputTokens = pending1h;
  }
  const sum = [...remainder.values()].reduce((total, usage) => addUsage(total, usage), {
    totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0,
    cacheWrite1hInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, contextWindow: null,
  });
  const expected = partial ? remainingUsage(total, partial.usage) : total;
  return sum.inputTokens === expected.inputTokens && sum.outputTokens === expected.outputTokens
    && sum.cachedInputTokens === expected.cachedInputTokens
    && sum.cacheWriteInputTokens === expected.cacheWriteInputTokens
    && sum.cacheWrite1hInputTokens === expected.cacheWrite1hInputTokens ? remainder : null;
}

function recordResultUsage(threadId: string, turnId: string, receiptId: string, value: unknown, modelUsage: unknown, projectPath?: string): void {
  const key = `${threadId}\0${turnId}`;
  const receiptEventId = `claude-query-receipt:${turnId}:${receiptId}`;
  const receipts = resultUsageReceipts.get(key) ?? { receipts: new Set<string>(), assistantIds: new Set<string>() };
  if (receipts.receipts.has(receiptId) || usageForThread(threadId)?.eventIds?.includes(receiptEventId)) return;
  receipts.receipts.add(receiptId);
  resultUsageReceipts.set(key, receipts);
  const partial = partialUsage.get(key);
  for (const messageId of partial?.messageIds ?? []) receipts.assistantIds.add(messageId);
  partialUsage.delete(key);
  const total = usageView(value);
  if (!total) return;
  const usage = partial ? remainingUsage(total, partial.usage) : total;
  const byModel = reconciledModelRemainder(modelUsage, total, partial);
  if (byModel) {
    for (const [model, delta] of byModel) {
      if (delta.totalTokens <= 0) continue;
      annotateThreadUsage(threadId, { provider: "claude", model, projectPath });
      useTaskStore.getState().addUsage(threadId, delta, `claude-result:${turnId}:${receiptId}:${model}`, turnId);
    }
  } else if (usage.totalTokens > 0) {
    annotateThreadUsage(threadId, { provider: "claude", model: UNATTRIBUTED_MODEL, projectPath });
    useTaskStore.getState().addUsage(threadId, usage, `claude-result:${turnId}:${receiptId}:unattributed`, turnId);
  }
  // Even a zero remainder consumed a receipt: after reopening, replaying that
  // held result must not count its already-recorded assistant tokens again.
  useTaskStore.getState().addUsage(threadId, { ...total, totalTokens: 0, inputTokens: 0, outputTokens: 0,
    cachedInputTokens: 0, cacheWriteInputTokens: 0, cacheWrite1hInputTokens: 0, reasoningOutputTokens: 0 }, receiptEventId, turnId);
}

export function resetClaudeEventUsageState(): void {
  for (const message of usageMessages.values()) flushNativeUsageMessage(message);
  usageMessages.clear();
  activeUsageMessages.clear();
  acceptedUsageMessages.clear();
  partialUsage.clear();
  resultUsageReceipts.clear();
  steerLifecycle.clear();
  claudeTaskTools.clear();
  claudeNativeToolAliases.clear();
  claudeTaskRuns.clear();
  claudeNativeToolRuns.clear();
  claudeRetiredNativeActivations.clear();
}

/**
 * The newest compaction row this thread's turn owns, newest first. Rows are
 * matched by lifecycle rather than by uuid: the start status, the closing
 * status and the boundary each carry their own uuid, so the only durable link
 * between them is the row already on the turn's timeline. Scoping the scan to
 * the thread's own activities also keeps concurrent threads isolated.
 */
function lastCompactionRow(
  threadId: string,
  turnId: string,
  match: (activity: Activity) => boolean = () => true,
): Activity | undefined {
  const activities = useTaskStore.getState().tasks[threadId]?.activities;
  if (!activities) return undefined;
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index];
    if (activity.kind === "compaction" && activity.turnId === turnId && match(activity)) return activity;
  }
  return undefined;
}

const isAnimating = (activity: Activity) => compactionState(activity.status) === "active";

/**
 * Stop the animation without claiming success for turns that end
 * mid-compaction: `completeTurn` would otherwise
 * settle a still-running row to the turn's own status and render a completed
 * compaction the provider never reported.
 */
function settleActiveCompaction(
  threadId: string,
  turnId: string,
  status: "interrupted" | "failed",
): boolean {
  const active = lastCompactionRow(threadId, turnId, isAnimating);
  if (!active) return false;
  useTaskStore.getState().upsertActivity(threadId, {
    ...active,
    title: compactionTitle(status),
    status,
    turnId,
  });
  return true;
}

/**
 * Repeated compactions inside one turn each get their own row. The status
 * message's uuid keys the row so a replayed start reuses it; the fallback only
 * runs for CLIs that omit the uuid, where the count of rows already on the
 * turn keeps the ids distinct.
 */
function compactionRowId(threadId: string, turnId: string, uuid: string): string {
  if (uuid) return `claude-compaction-${uuid}`;
  const activities = useTaskStore.getState().tasks[threadId]?.activities ?? [];
  const started = activities.filter(
    (activity) => activity.kind === "compaction" && activity.turnId === turnId,
  ).length;
  return `claude-compaction-${turnId}-${started}`;
}

function activityKind(name: string): "command" | "file" | "agent" {
  if (/^(write|edit|notebookedit)$/i.test(name)) return "file";
  if (/^(agent|task|sendmessage|taskcreate|taskupdate|teamcreate)$/i.test(name))
    return "agent";
  return "command";
}

function toolWorkType(name: string): Activity["workType"] {
  if (/^(read|glob|grep|websearch|webfetch)$/i.test(name)) return "research";
  if (/^(write|edit|notebookedit)$/i.test(name)) return "files";
  if (/^bash$/i.test(name)) return "commands";
  return undefined;
}

function activityTitle(name: string, input: JsonObject): string {
  if (/^bash$/i.test(name)) return text(input.command) || "Run command";
  if (/^(write|edit|notebookedit|read)$/i.test(name))
    return text(input.file_path) || text(input.path) || name;
  if (/^(agent|task)$/i.test(name))
    return text(input.description) || "Delegate to sub-agent";
  return name.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function activityDetail(input: JsonObject): string | undefined {
  const direct = text(input.description) || text(input.prompt);
  if (direct) return direct;
  try {
    const encoded = JSON.stringify(input, null, 2);
    return encoded === "{}" ? undefined : encoded.slice(-4000);
  } catch {
    return undefined;
  }
}

/** Bounded tool input the transcript reads after the result replaces `detail`. */
function toolEvidence(name: string, input: JsonObject): { tool: ActivityToolEvidence } | undefined {
  if (!/^(read|grep|glob|edit|multiedit|write|webfetch|websearch|notebookedit)$/i.test(name)) return undefined;
  let budget = 24_000;
  let truncated = false;
  const bounded = (value: unknown): string | undefined => {
    const raw = text(value);
    if (!raw) return undefined;
    const kept = raw.slice(0, Math.max(0, budget));
    budget -= kept.length;
    if (kept.length < raw.length) truncated = true;
    return kept;
  };
  const tool: ActivityToolEvidence = { name };
  const path = text(input.file_path) || text(input.notebook_path) || text(input.path);
  if (path) tool.path = path.slice(0, 1024);
  if (text(input.pattern)) tool.pattern = text(input.pattern).slice(0, 512);
  if (text(input.query)) tool.query = text(input.query).slice(0, 512);
  if (text(input.url)) tool.url = text(input.url).slice(0, 1024);
  if (/^edit$/i.test(name) && (typeof input.old_string === "string" || typeof input.new_string === "string")) {
    tool.edits = [{ old: bounded(input.old_string) ?? "", new: bounded(input.new_string) ?? "" }];
  } else if (/^multiedit$/i.test(name) && Array.isArray(input.edits)) {
    tool.edits = input.edits.slice(0, 24).map((edit) => {
      const entry = object(edit);
      return { old: bounded(entry.old_string) ?? "", new: bounded(entry.new_string) ?? "" };
    });
  } else if (/^write$/i.test(name)) {
    tool.content = bounded(input.content);
  }
  if (truncated) tool.truncated = true;
  return { tool };
}

function finalizeTool(threadId: string, turnId: string, block: ClaudeBlock, ctx: ClaudeEventContext): void {
  let input: JsonObject = {};
  try {
    input = object(JSON.parse(block.input || "{}"));
  } catch {
    input = { input: block.input };
  }
  const kind = activityKind(block.name);
  const workType = toolWorkType(block.name);
  const existing = useTaskStore.getState().tasks[threadId]?.activities.find((activity) => activity.id === block.id);
  const coordination = coordinationInput(block.name, input, existing?.turnId === turnId ? existing.coordination : undefined);
  const settledCoordination = Boolean(coordination?.receipt && existing
    && ["completed", "failed", "interrupted", "cancelled"].includes(existing.status ?? ""));
  const skillUsage = claudeToolSkillUsage(block.name, input);
  const settledSkill = skillUsage.length > 0 && validSkillUsage(existing?.skillUsage)
    .some((usage) => usage.source === "claude-skill-tool" && usage.status !== "pending");
  const nativeToolId = canonicalClaudeNativeTool(threadId, turnId, block.id);
  if (/^(agent|task)$/i.test(block.name) && !recordClaudeNativeAgent(threadId, nativeToolId, {
    prompt: text(input.description) || text(input.prompt) || "Delegated task", task: boundedNativeText(input.prompt, "task"),
    requestedModel: text(input.model) || undefined, status: "inProgress", rootTurnId: turnId,
  }, ctx)) return;
  const nativeAgent = /^(agent|task)$/i.test(block.name)
    ? useTaskStore.getState().tasks[threadId]?.agents.find((agent) => agent.id === claudeNativeId(threadId, nativeToolId))
    : undefined;
  useTaskStore.getState().upsertActivity(threadId, {
    id: block.id,
    kind,
    ...(workType ? { workType } : {}),
    title: activityTitle(block.name, input),
    detail: settledSkill || settledCoordination ? existing?.detail : activityDetail(input),
    ...(toolEvidence(block.name, input) ?? {}),
    status: nativeAgent?.status ?? (settledSkill || settledCoordination ? existing?.status : "inProgress"),
    ...(skillUsage.length ? { skillUsage: settledSkill ? existing?.skillUsage : skillUsage } : {}),
    coordination,
    turnId,
    ...(/^(agent|task)$/i.test(block.name) ? {
      agent: {
        action: "spawn" as const,
        provider: "claude" as const,
        model: nativeAgent?.model,
        modelSource: nativeAgent?.modelSource,
        requestedModel: nativeAgent?.requestedModel,
        task: nativeAgent?.task || text(input.description) || undefined,
        progress: nativeAgent?.progress,
        result: nativeAgent?.result,
        count: 1,
        threadIds: [claudeNativeId(threadId, nativeToolId)],
      },
    } : {}),
  });
}

function claudeNativeId(rootThreadId: string, id: string): string {
  return `claude-native:${rootThreadId}:${id}`;
}

const claudeTaskTools = new Map<string, string>();
const claudeNativeToolAliases = new Map<string, string>();
const claudeTaskRuns = new Map<string, string>();
const claudeNativeToolRuns = new Map<string, { taskId: string; runId: string }>();
const claudeRetiredNativeActivations = new Set<string>();

function claudeTaskKey(threadId: string, turnId: string, id: string): string {
  return JSON.stringify([threadId, turnId, id]);
}

function canonicalClaudeNativeTool(threadId: string, turnId: string, toolId: string): string {
  return claudeNativeToolAliases.get(claudeTaskKey(threadId, turnId, toolId)) || toolId;
}

/** Only a provider frame joining a classified task and launch tool may merge
 * their provisional rows. Never deduplicate by descriptions or bare IDs. */
function reconcileClaudeNativeIdentity(threadId: string, turnId: string, previous: string, canonical: string, ctx: ClaudeEventContext): boolean {
  const previousId = claudeNativeId(threadId, previous);
  const canonicalId = claudeNativeId(threadId, canonical);
  const task = useTaskStore.getState().tasks[threadId];
  const source = task?.agents.find((agent) => agent.id === previousId);
  if (!source) return true;
  const target = task?.agents.find((agent) => agent.id === canonicalId);
  if (source.runtime !== "claude" || source.rootTurnId !== turnId
    || !target || target.runtime !== "claude" || target.rootTurnId !== turnId) return false;
  const statuses = [target.status, source.status];
  const status = statuses.find((value) => workerStatusFromAgentRecord(value) === "cancelled")
    || statuses.find((value) => workerStatusFromAgentRecord(value) === "failed")
    || statuses.find((value) => workerStatusFromAgentRecord(value) === "completed") || target.status;
  const result = status === source.status && status !== target.status
    ? source.result || target.result : target.result || source.result;
  // Both identities may have execution evidence, without a shared message
  // ordering that proves which model is current. Wait for fresh confirmation
  // rather than arbitrarily attributing their combined activity to one model.
  const model = target.model && source.model && target.model !== source.model
    ? "" : target.model ?? source.model;
  if (!recordClaudeNativeAgent(threadId, canonical, {
    prompt: target.prompt !== "Delegated task" ? target.prompt : source.prompt,
    task: target.task || source.task,
    model,
    requestedModel: target.requestedModel || source.requestedModel,
    progress: target.progress || source.progress,
    result,
    status, rootTurnId: turnId,
  }, ctx)) return false;
  // Account for the canonical durable link before retiring its proven alias.
  if (ctx.onNativeAgentReidentified?.(threadId, previousId, canonicalId, turnId) === false) return false;
  reconcileClaudeNativeUsage(threadId, previousId, canonicalId);
  for (const message of usageMessages.values()) {
    if (message.threadId === threadId && message.turnId === turnId && message.childThreadId === previousId) message.childThreadId = canonicalId;
  }
  useTaskStore.setState((state) => {
    const current = state.tasks[threadId];
    if (!current) return state;
    return { tasks: { ...state.tasks, [threadId]: { ...current,
      agents: current.agents.filter((agent) => !(agent.id === previousId && agent.runtime === "claude" && agent.rootTurnId === turnId))
        .map((agent) => agent.id === canonicalId ? { ...agent, createdAt: Math.min(target.createdAt ?? Date.now(), source.createdAt ?? Date.now()) } : agent),
    } } };
  });
  const merged = useTaskStore.getState().tasks[threadId]?.agents.find((agent) => agent.id === canonicalId);
  for (const activity of useTaskStore.getState().tasks[threadId]?.activities ?? []) {
    if (activity.turnId !== turnId || activity.agent?.provider !== "claude" || !activity.agent.threadIds?.includes(previousId)) continue;
    useTaskStore.getState().upsertActivity(threadId, { ...activity, status: merged?.status ?? activity.status,
      agent: { ...activity.agent, threadIds: [...new Set(activity.agent.threadIds.map((id) => id === previousId ? canonicalId : id))],
        task: merged?.task, requestedModel: merged?.requestedModel, model: merged?.model, modelSource: merged?.modelSource,
        progress: merged?.progress, result: merged?.result },
    });
  }
  return true;
}

function bindClaudeNativeTask(threadId: string, turnId: string, taskId: string, toolId: string, ctx: ClaudeEventContext, verifiedRunId?: string): string {
  const key = claudeTaskKey(threadId, turnId, taskId);
  const previous = canonicalClaudeNativeTool(threadId, turnId, toolId);
  const canonical = claudeTaskTools.get(key) || previous;
  const runId = claudeTaskRuns.get(key);
  // A resumed activation can refer to a launch tool from an older root turn.
  // Only its versioned lifecycle identifies the current activation; forwarded
  // child messages on that raw tool remain ambiguous and cannot join it.
  if (claudeRetiredNativeActivations.has(claudeTaskKey(threadId, turnId, toolId))) {
    return taskId && verifiedRunId === runId ? canonical : toolId;
  }
  const previousRun = claudeNativeToolRuns.get(claudeTaskKey(threadId, turnId, previous));
  // Complete child messages have agent_id but no run_id. A known old launch
  // tool remains attached to its own activation after that task is resumed.
  if (taskId && runId && previousRun && (previousRun.taskId !== taskId || previousRun.runId !== runId)) {
    // Automatic resumes may reuse their original launch tool. A versioned
    // lifecycle frame names the activation exactly; the raw tool still belongs
    // to the old activation for unversioned forwarded child frames.
    if (verifiedRunId === runId && previousRun.taskId === taskId) return canonical;
    return previous;
  }
  const target = useTaskStore.getState().tasks[threadId]?.agents.find((agent) => agent.id === claudeNativeId(threadId, canonical));
  if (runId && !verifiedRunId && !previousRun && previous !== canonical && target) {
    const hasLaunchTool = !canonical.startsWith(`task:${turnId}:${taskId}`)
      || [...claudeNativeToolAliases.entries()].some(([alias, value]) => {
        if (value !== canonical) return false;
        const [root, turn] = JSON.parse(alias) as string[];
        const aliasRun = claudeNativeToolRuns.get(alias);
        return root === threadId && turn === turnId && aliasRun?.taskId === taskId && aliasRun.runId === runId;
      });
    // A new raw tool cannot prove it belongs to an already tool-identified run.
    // Keep it provisional until a versioned start resolves its activation.
    if (hasLaunchTool || !isActiveAgentRecord(target.status)) return previous;
  }
  if (previous !== canonical && !reconcileClaudeNativeIdentity(threadId, turnId, previous, canonical, ctx)) return previous;
  if (taskId) claudeTaskTools.set(key, canonical);
  if (previous !== canonical) {
    for (const bindings of [claudeTaskTools, claudeNativeToolAliases]) {
      for (const [binding, value] of bindings) {
        const [root, turn] = JSON.parse(binding) as string[];
        if (root === threadId && turn === turnId && value === previous) bindings.set(binding, canonical);
      }
    }
  }
  if (toolId !== canonical) claudeNativeToolAliases.set(claudeTaskKey(threadId, turnId, toolId), canonical);
  if (taskId && runId) {
    for (const id of [toolId, canonical]) claudeNativeToolRuns.set(claudeTaskKey(threadId, turnId, id), { taskId, runId });
  }
  return canonical;
}

function isKnownClaudeNativeTool(threadId: string, turnId: string, toolId: string): boolean {
  const task = useTaskStore.getState().tasks[threadId];
  const canonical = canonicalClaudeNativeTool(threadId, turnId, toolId);
  if (task?.agents.some((agent) => agent.id === claudeNativeId(threadId, canonical)
    && agent.runtime === "claude" && agent.rootTurnId === turnId)) return true;
  return [...(blocks.get(threadId)?.values() ?? [])].some((block) =>
    block.id === toolId && block.turnId === turnId && /^(agent|task)$/i.test(block.name));
}

function claudeNativeToolFromPreviousTurn(threadId: string, turnId: string, toolId: string, ctx: ClaudeEventContext): boolean {
  const task = useTaskStore.getState().tasks[threadId];
  const id = claudeNativeId(threadId, toolId);
  const priorDurableIdentity = (childId: string) => {
    const durable = ctx.nativeAgentLinkFor?.(childId);
    return durable?.childThreadId === childId && durable.rootThreadId === threadId && durable.runtime === "claude"
      && durable.rootTurnId !== turnId;
  };
  return Boolean(priorDurableIdentity(id)
    || task?.agents.some((agent) => agent.id === id && agent.runtime === "claude"
      && agent.rootTurnId && agent.rootTurnId !== turnId)
    || task?.activities.some((activity) => activity.agent?.provider === "claude"
      && (activity.id === toolId || activity.agent.threadIds?.includes(id))
      && (activity.turnId && activity.turnId !== turnId || activity.agent.threadIds?.some(priorDurableIdentity))));
}

function retirePriorClaudeNativeTool(threadId: string, turnId: string, toolId: string, ctx: ClaudeEventContext): void {
  const task = useTaskStore.getState().tasks[threadId];
  const rawId = claudeNativeId(threadId, toolId);
  const ids = new Set([rawId]);
  for (const activity of task?.activities ?? []) {
    if (activity.agent?.provider !== "claude" || activity.id !== toolId && !activity.agent.threadIds?.includes(rawId)) continue;
    for (const id of activity.agent.threadIds ?? []) ids.add(id);
  }
  for (const id of ids) {
    if (!id.startsWith(`claude-native:${threadId}:`)) continue;
    const agent = task?.agents.find((entry) => entry.id === id && entry.runtime === "claude");
    const link = ctx.nativeAgentLinkFor?.(id);
    if (link && (link.childThreadId !== id || link.rootThreadId !== threadId || link.runtime !== "claude")) continue;
    if (!agent && !link || agent?.rootTurnId === turnId || link?.rootTurnId === turnId
      || agent?.rootTurnId && link?.rootTurnId && agent.rootTurnId !== link.rootTurnId) continue;
    // Any actual terminal evidence wins over a stale active-looking mirror.
    if (agent && !isActiveAgentRecord(agent.status) || link?.status && !isActiveAgentRecord(link.status)) continue;
    const priorTurnId = agent?.rootTurnId ?? link?.rootTurnId;
    const terminalHistory = task?.activities.some((activity) => activity.kind === "agent" && activity.agent?.provider === "claude"
      && activity.agent.threadIds?.includes(id) && activity.turnId !== turnId
      && (!activity.turnId || !priorTurnId || activity.turnId === priorTurnId)
      && ["completed", "failed", "cancelled"].includes(workerStatusFromAgentRecord(activity.status ?? "")));
    if (terminalHistory) continue;
    // A legacy durable link may lack its turn even though a restored record
    // knows it. Keep each source's original provenance rather than assigning
    // the record's turn to the durable callback as a new assertion.
    const rootTurnId = link ? link.rootTurnId : agent?.rootTurnId;
    recordClaudeNativeAgent(threadId, id.slice(`claude-native:${threadId}:`.length), {
      rootTurnId, status: "idle", prompt: agent?.prompt ?? link?.title,
      model: agent?.model ?? link?.model, task: agent?.task ?? link?.task,
      requestedModel: agent?.requestedModel ?? link?.requestedModel,
      progress: agent?.progress ?? link?.progress, result: agent?.result ?? link?.result,
    }, ctx, { createdAt: agent?.createdAt ?? link?.createdAt, modelSource: agent?.modelSource ?? link?.modelSource });
  }
}

/** task_* is a shared background-work protocol, not a spawn notification.
 * Shell commands and MCP tasks use it too. Only a positive local-agent start
 * or this turn's actual Agent/Task evidence establishes native ownership. */
function claudeNativeTaskTool(threadId: string, turnId: string, message: JsonObject, ctx: ClaudeEventContext): string | undefined {
  const taskId = text(message.task_id);
  const toolId = text(message.tool_use_id);
  const taskType = text(message.task_type);
  if (taskType && taskType !== "local_agent") return undefined;
  const key = claudeTaskKey(threadId, turnId, taskId);
  const bound = taskId ? claudeTaskTools.get(key) : undefined;
  const positiveStart = message.subtype === "task_started" && taskType === "local_agent";
  const runId = text(message.run_id);
  const currentRun = claudeTaskRuns.get(key);
  if (taskId && currentRun && !runId) {
    // Once this task supplies activation IDs, a bare reused task_id cannot
    // attribute an outcome to the current run. A known current launch tool
    // still permits older CLI-shaped frames without guessing their owner.
    const toolRun = toolId ? claudeNativeToolRuns.get(claudeTaskKey(threadId, turnId, canonicalClaudeNativeTool(threadId, turnId, toolId))) : undefined;
    if (!toolRun || toolRun.taskId !== taskId || toolRun.runId !== currentRun) return undefined;
  }
  if (taskId && runId) {
    // First-party run IDs sort lexically in activation order. Progress cannot
    // establish a newer run or rebind an older one without its positive start.
    if ((currentRun && runId < currentRun) || (runId !== currentRun && !positiveStart)) return undefined;
    if (currentRun && runId > currentRun) {
      const prior = bound && useTaskStore.getState().tasks[threadId]?.agents.find((agent) =>
        agent.id === claudeNativeId(threadId, bound) && agent.runtime === "claude" && agent.rootTurnId === turnId);
      if (bound && prior && isActiveAgentRecord(prior.status)
        && recordClaudeNativeAgent(threadId, bound, { status: "idle", rootTurnId: turnId }, ctx)) {
        // A newer activation proves the prior one is no longer executing, but
        // supplies no success/failure outcome. Retain its actual readout and
        // retire only that identity against late unversioned child replay.
        claudeRetiredNativeActivations.add(claudeTaskKey(threadId, turnId, bound));
      }
      const previousToolRun = toolId ? claudeNativeToolRuns.get(claudeTaskKey(threadId, turnId, canonicalClaudeNativeTool(threadId, turnId, toolId))) : undefined;
      const retiredTool = toolId && claudeRetiredNativeActivations.has(claudeTaskKey(threadId, turnId, toolId));
      const id = toolId && !previousToolRun && !retiredTool ? toolId : `task:${turnId}:${taskId}:${runId}`;
      claudeTaskRuns.set(key, runId);
      claudeTaskTools.set(key, id);
      claudeNativeToolRuns.set(claudeTaskKey(threadId, turnId, id), { taskId, runId });
      return id;
    }
    if (!currentRun) {
      claudeTaskRuns.set(key, runId);
      if (positiveStart && toolId && claudeNativeToolFromPreviousTurn(threadId, turnId, toolId, ctx)) {
        // Turn startup may prune terminal AgentRecords, but their launch
        // history and durable ownership survive. Never reuse that identity or
        // carry its model/result/timestamps into the newly confirmed run.
        const id = `task:${turnId}:${taskId}:${runId}`;
        retirePriorClaudeNativeTool(threadId, turnId, toolId, ctx);
        claudeTaskTools.set(key, id);
        claudeNativeToolRuns.set(claudeTaskKey(threadId, turnId, id), { taskId, runId });
        claudeRetiredNativeActivations.add(claudeTaskKey(threadId, turnId, toolId));
        return id;
      }
    }
  }
  if (bound) return bindClaudeNativeTask(threadId, turnId, taskId, toolId || bound, ctx, runId || undefined);
  if (!positiveStart && (!toolId || !isKnownClaudeNativeTool(threadId, turnId, toolId))) return undefined;
  // A task may be resumed in a later root turn with the same task_id. Until
  // its launch tool is known, give this activation a turn-scoped identity.
  const id = toolId || (taskId ? `task:${turnId}:${taskId}${runId ? `:${runId}` : ""}` : "");
  return id ? bindClaudeNativeTask(threadId, turnId, taskId, id, ctx, runId || undefined) : undefined;
}

function clearClaudeNativeTaskBindings(threadId: string, turnId: string, keepCurrentTurn = false): void {
  for (const bindings of [claudeTaskTools, claudeNativeToolAliases, claudeTaskRuns, claudeNativeToolRuns, claudeRetiredNativeActivations]) {
    for (const key of bindings.keys()) {
      const [root, turn] = JSON.parse(key) as string[];
      if (root === threadId && (keepCurrentTurn ? turn !== turnId : turn === turnId)) bindings.delete(key);
    }
  }
}

function recordClaudeNativeAgent(rootThreadId: string, id: string, details: NativeAgentReadout & { prompt?: string; model?: string; status: string; rootTurnId?: string }, ctx: ClaudeEventContext, retainedIdentity?: { createdAt?: number; modelSource?: NativeAgentReadout["modelSource"] }): boolean {
  if (details.rootTurnId && claudeNativeToolFromPreviousTurn(rootThreadId, details.rootTurnId, id, ctx)) return false;
  const childId = claudeNativeId(rootThreadId, id);
  const store = useTaskStore.getState();
  const existing = store.tasks[rootThreadId]?.agents.find((agent) => agent.id === childId);
  if (details.rootTurnId && isActiveAgentRecord(details.status)
    && claudeRetiredNativeActivations.has(claudeTaskKey(rootThreadId, details.rootTurnId, id))) return true;
  const previousStatus = existing ? workerStatusFromAgentRecord(existing.status) : undefined;
  const status = existing && (previousStatus === "cancelled"
    || ((previousStatus === "completed" || previousStatus === "failed") && isActiveAgentRecord(details.status))) ? existing.status : details.status;
  const readout = { task: existing?.task || boundedNativeText(details.task, "task"), requestedModel: details.requestedModel || existing?.requestedModel,
    modelSource: details.model === "" ? undefined : retainedIdentity ? retainedIdentity.modelSource : details.model ? "execution" as const : existing?.modelSource,
    progress: boundedNativeText(details.progress, "progress") || existing?.progress,
    result: boundedNativeText(details.result, "result") || existing?.result };
  if (ctx.onNativeAgentDiscovered?.(rootThreadId, childId, { ...details, ...readout, status, provider: "claude", runtime: "claude" }) === false) return false;
  store.upsertAgent(rootThreadId, { ...readout, id: childId, prompt: existing?.prompt && existing.prompt !== "Delegated task" ? existing.prompt : details.prompt || "Delegated task", model: details.model ?? existing?.model,
    provider: "claude", runtime: "claude", status, rootTurnId: details.rootTurnId ?? existing?.rootTurnId, createdAt: existing?.createdAt ?? retainedIdentity?.createdAt ?? Date.now() });
  const recorded = useTaskStore.getState().tasks[rootThreadId]?.agents.find((agent) => agent.id === childId);
  for (const activity of useTaskStore.getState().tasks[rootThreadId]?.activities ?? []) {
    if (activity.turnId !== (details.rootTurnId ?? recorded?.rootTurnId) || !activity.agent?.threadIds?.includes(childId)) continue;
    if (retainedIdentity && details.status === "idle") {
      // Neutral retirement changes execution state, not historical evidence.
      // A sparse durable mirror must not erase a richer immutable launch row.
      store.upsertActivity(rootThreadId, { ...activity, status: recorded?.status ?? status });
      continue;
    }
    store.upsertActivity(rootThreadId, { ...activity, status: recorded?.status ?? status, agent: { ...activity.agent, ...readout, model: recorded?.model } });
  }
  return true;
}

function settleClaudeNativeAgents(threadId: string, turnId: string, status: string, ctx: ClaudeEventContext): void {
  for (const agent of useTaskStore.getState().tasks[threadId]?.agents ?? []) {
    if (agent.runtime !== "claude" || !isActiveAgentRecord(agent.status) || (agent.rootTurnId && agent.rootTurnId !== turnId)
      || !agent.id.startsWith(`claude-native:${threadId}:`)) continue;
    recordClaudeNativeAgent(threadId, agent.id.slice(`claude-native:${threadId}:`.length), { status, rootTurnId: turnId }, ctx);
  }
}

export interface ClaudeEventContext extends RecoveryContext {
  bindingFor: (threadId: string) => string | undefined;
  onStatus: (status: string) => void;
  onError: (message: string) => void;
  onTurnCompleted: (threadId: string, turnId: string) => void;
  onApprovalRequested: (threadId: string, requestId: string | number) => void;
  onTranscriptChanged: (threadId: string) => void;
  /** Synchronous ownership proof even when an older launch page is unloaded. */
  nativeAgentLinkFor?: (childThreadId: string) => NativeAgentLink | undefined;
  onNativeAgentDiscovered?: (rootThreadId: string, childId: string, details: NativeAgentReadout & { prompt?: string; model?: string; status?: string; rootTurnId?: string; provider: "claude"; runtime: "claude" }) => boolean | void;
  onNativeAgentReidentified?: (rootThreadId: string, previousId: string, canonicalId: string, rootTurnId: string) => boolean | void;
  /** Structured quota updates emitted by Claude Code during real turns. */
  onRateLimits?: (limits: ProviderRateLimits) => void;
  onUnsupportedControlRequest: (
    threadId: string,
    requestId: string,
    subtype: string,
  ) => void;
}

function foregroundStatus(ctx: ClaudeEventContext, threadId: string, status: string): void {
  if (useTaskStore.getState().activeThreadId === threadId) ctx.onStatus(status);
}

function foregroundError(ctx: ClaudeEventContext, threadId: string, message: string): void {
  if (useTaskStore.getState().activeThreadId === threadId) ctx.onError(message);
}

/**
 * Claude Code reports each stream-json message's command_lifecycle (queued,
 * started, completed) by the UUID we sent. Steered messages carry that UUID
 * as steerRuntimeId, so the timeline can say "waiting" until Claude actually
 * reads the steer. A lifecycle can arrive before the steer invoke resolves,
 * so the latest state per UUID is remembered briefly (claudeSteerReadState).
 */
type ClaudeSteerState = "queued" | "read" | "unconfirmed";
// Keep a bounded receipt cache through completion: an invoke can return its
// UUID after the terminal event. Exact owners prevent a retired turn's receipt
// from being reused by another conversation or activation.
const steerLifecycle = new Map<string, ClaudeSteerState>();

export function claudeSteerReadState(threadId: string, turnId: string, steerRuntimeId: string): ClaudeSteerState | undefined {
  return steerLifecycle.get(JSON.stringify([threadId, turnId, steerRuntimeId]));
}

function applyClaudeSteerLifecycle(threadId: string, turnId: string, commandId: string, state: string): boolean {
  if (!commandId) return false;
  const incoming = state === "queued" ? "queued" : state === "started" || state === "completed" ? "read"
    : ["cancelled", "discarded", "refused"].includes(state) ? "unconfirmed" : undefined;
  if (!incoming) return false;
  const key = JSON.stringify([threadId, turnId, commandId]);
  const previous = steerLifecycle.get(key);
  const status = previous === "read" || (previous === "unconfirmed" && incoming === "queued") ? previous : incoming;
  steerLifecycle.set(key, status);
  if (steerLifecycle.size > 200) steerLifecycle.delete(steerLifecycle.keys().next().value as string);
  const store = useTaskStore.getState();
  const message = store.tasks[threadId]?.messages.find((entry) => entry.role === "user"
    && entry.turnId === turnId && entry.steerRuntimeId === commandId);
  if (!message || message.steerStatus === status || message.steerStatus === "read") return false;
  store.setMessageSteerStatus(threadId, message.id, status);
  return true;
}

export function routeClaudeEvent(
  event: ClaudeEvent,
  ctx: ClaudeEventContext,
): void {
  const { threadId, turnId } = event;
  noteProviderEvent(threadId);
  const message = object(event.message);
  const type = text(message.type);
  const store = useTaskStore.getState();
  store.ensureTask(threadId, ctx.bindingFor(threadId));
  const terminalEvent = type === "result" || type === "openkiwi_exit";
  if (isRetiredClaudeTurn(threadId, turnId)) {
    // Already settled (by its receipt, Stop or recovery): nothing to keep.
    if (terminalEvent) {
      clearUsageMessageState(threadId, turnId);
      clearThinkingBlocks(threadId, turnId);
      void acknowledgeClaudeTerminalReceipt(threadId, turnId).catch(() => {});
    }
    return;
  }

  if (type === "command_lifecycle") {
    if (applyClaudeSteerLifecycle(threadId, turnId, text(message.command_uuid), text(message.state))) ctx.onTranscriptChanged(threadId);
    return;
  }

  if (type === "openkiwi_cutoff_uncertain") {
    const detail = text(message.message) || "Claude Code's process exit could not be confirmed. Inspect the conversation before continuing.";
    store.upsertActivity(threadId, {
      id: `claude-cutoff-uncertain-${turnId}`,
      turnId,
      kind: "warning",
      title: "Claude Code cutoff unconfirmed",
      detail,
    });
    // A diagnostic is not terminal evidence: preserve the active task and
    // its sub-agent reservation until native cutoff is actually confirmed.
    foregroundError(ctx, threadId, detail);
    ctx.onTranscriptChanged(threadId);
    return;
  }

  // Native Claude children share the root CLI process. Their output must not
  // masquerade as the root assistant, or become fake resumable app sessions.
  const parentToolId = text(message.parent_tool_use_id);
  if (parentToolId && (type === "assistant" || type === "user")) {
    if (claudeNativeToolFromPreviousTurn(threadId, turnId, parentToolId, ctx)) return;
    const childMessage = object(message.message);
    const content = Array.isArray(childMessage.content) ? childMessage.content.map(object) : [];
    const progress = content.map((entry) => entry.type === "text" ? text(entry.text)
      : entry.type === "tool_use" ? `Tool: ${text(entry.name)}`
        : entry.type === "tool_result" ? (Array.isArray(entry.content) ? entry.content.map(object).map((block) => text(block.text)).filter(Boolean).join("\n") : text(entry.content)) : "").filter(Boolean).join("\n\n");
    const nativeToolId = bindClaudeNativeTask(threadId, turnId, text(message.agent_id), parentToolId, ctx);
    const accepted = recordClaudeNativeAgent(threadId, nativeToolId, { model: type === "assistant" ? text(childMessage.model) || undefined : undefined, progress: boundedNativeText(progress, "progress"), status: "inProgress", rootTurnId: turnId }, ctx);
    if (accepted && type === "assistant") {
      const usageMessage = observeUsageMessage(threadId, turnId, parentToolId, childMessage, ctx.bindingFor(threadId));
      if (usageMessage) {
        usageMessage.childThreadId = claudeNativeId(threadId, nativeToolId);
        if (usageMessage.finished) flushNativeUsageMessage(usageMessage);
      }
    }
    ctx.onTranscriptChanged(threadId);
    return;
  }
  if (parentToolId && type === "stream_event") {
    if (claudeNativeToolFromPreviousTurn(threadId, turnId, parentToolId, ctx)) return;
    const stream = object(message.event);
    if (stream.type === "message_start") {
      const assistant = object(stream.message);
      const nativeToolId = bindClaudeNativeTask(threadId, turnId, text(message.agent_id), parentToolId, ctx);
      if (recordClaudeNativeAgent(threadId, nativeToolId, { model: text(assistant.model) || undefined, status: "inProgress", rootTurnId: turnId }, ctx)) {
        const usageMessage = observeUsageMessage(threadId, turnId, parentToolId, assistant, ctx.bindingFor(threadId), true);
        if (usageMessage) usageMessage.childThreadId = claudeNativeId(threadId, nativeToolId);
      }
    } else observeUsageDelta(threadId, turnId, parentToolId, stream);
    return;
  }
  // Child partial streams, lifecycle and telemetry are not root events.
  // In particular, a child message_start must not replace the root's active
  // assistant or pending tool blocks. Their usage is routed separately above;
  // generic parent-linked progress creates no root transcript content.
  // Permission controls still belong to the shared root CLI channel.
  if (parentToolId && type !== "control_request" && type !== "control_cancel_request") return;
  if (type === "openkiwi_intermediate_result") {
    // The backend holds this result while work can resume. Its query usage is
    // still real; no timeline, completion, Stop or final-answer logic runs.
    // A missing identity cannot safely distinguish a replay from a new query.
    const receiptId = text(message.uuid);
    if (receiptId) recordResultUsage(threadId, turnId, receiptId, message.usage, message.modelUsage, ctx.bindingFor(threadId));
    return;
  }
  if (type === "system" && ["task_started", "task_progress", "task_notification"].includes(text(message.subtype))) {
    const toolId = claudeNativeTaskTool(threadId, turnId, message, ctx);
    if (!toolId) return;
    const status = message.subtype === "task_notification" ? text(message.status) || "unknown" : "inProgress";
    const summary = text(message.summary);
    if (!recordClaudeNativeAgent(threadId, toolId, { prompt: text(message.description) || undefined, status, rootTurnId: turnId,
      ...(message.subtype === "task_notification" ? { result: boundedNativeText(summary, "result") } : { progress: boundedNativeText(summary || text(message.last_tool_name), "progress") }) }, ctx)) return;
    if (message.subtype === "task_notification" && !isActiveAgentRecord(status)) {
      const childThreadId = claudeNativeId(threadId, toolId);
      for (const pending of usageMessages.values()) {
        if (pending.threadId === threadId && pending.turnId === turnId && pending.childThreadId === childThreadId) flushNativeUsageMessage(pending);
      }
    }
    const latestTask = useTaskStore.getState().tasks[threadId];
    const nativeAgent = latestTask?.agents.find((agent) => agent.id === claudeNativeId(threadId, toolId));
    for (const activity of latestTask?.activities ?? []) {
      if (activity.turnId === turnId && activity.agent?.threadIds?.includes(claudeNativeId(threadId, toolId))) {
        store.upsertActivity(threadId, { ...activity, status: nativeAgent?.status ?? status, detail: text(message.summary) || activity.detail });
      }
    }
    ctx.onTranscriptChanged(threadId);
    return;
  }

  if (type === "rate_limit_event") {
    const limits = parseClaudeRateLimitEvent(message);
    if (limits) ctx.onRateLimits?.(limits);
    const continuation = parseClaudeContinuation(message);
    const previous = useClaudeContinuationStore.getState().byThread[threadId];
    useClaudeContinuationStore.getState().update(threadId, turnId, continuation);
    if (continuation && (previous?.turnId !== turnId || previous.kind !== continuation.kind || previous.rateLimitType !== continuation.rateLimitType)) {
      store.upsertActivity(threadId, {
        id: `claude-continuation-${turnId}-${continuation.kind}`,
        kind: "warning",
        title: continuation.kind === "grace" ? "Claude is using its included wrap-up allowance" : "Claude is using paid usage credits",
        detail: continuation.kind === "grace"
          ? `${claudeWrapUpLimitReachedText(continuation.rateLimitType)} Claude Code is continuing this response with your plan's included wrap-up allowance, which counts toward your weekly usage. The allowance is capped and may end before the task is finished.`
          : "Claude Code reports that paid usage credits are being consumed under your existing Anthropic account settings. Additional charges may apply. Mythra Code has not enabled or changed paid usage.",
        status: "completed",
        turnId,
      });
      ctx.onTranscriptChanged(threadId);
    }
    return;
  }

  if (type === "control_cancel_request") {
    store.resolveApproval(threadId, text(message.request_id));
    return;
  }

  if (type === "control_request") {
    const request = object(message.request);
    if (request.subtype === "can_use_tool") {
      const input = object(request.input);
      store.enqueueApproval({
        id: text(message.request_id),
        method: "claude/can_use_tool",
        params: {
          ...request,
          turnId,
          ...(parentToolId ? { nativeAgentId: claudeNativeId(threadId, parentToolId), parentToolUseId: parentToolId } : {}),
          command: input.command,
          reason: request.decision_reason || request.description,
        },
        threadId,
        receivedAt: Date.now(),
      });
      ctx.onApprovalRequested(threadId, text(message.request_id));
      return;
    }
    // A blocking control request Mythra Code does not implement (a newer CLI's
    // hook callback or permission variant). Never leave it unanswered — a CLI
    // waiting on the reply would stall the turn until the process is killed.
    const requestId = text(message.request_id);
    const subtype = text(request.subtype) || "unknown";
    if (requestId) ctx.onUnsupportedControlRequest(threadId, requestId, subtype);
    store.upsertActivity(threadId, {
      id: `claude-control-${requestId || crypto.randomUUID()}`,
      kind: "warning",
      title: "Unsupported Claude Code request",
      detail: `Claude Code sent a \`${subtype}\` control request this version of Mythra Code does not support. It was answered with an error; updating Mythra Code may be required.`,
    });
    return;
  }

  if (type === "stream_event") {
    const stream = object(message.event);
    const streamType = text(stream.type);
    if (streamType === "message_start") {
      blocks.delete(threadId);
      clearClaudeNativeTaskBindings(threadId, turnId, true);
      const assistant = object(stream.message);
      const usageMessage = observeUsageMessage(threadId, turnId, "", assistant, ctx.bindingFor(threadId), true);
      if (usageMessage) publishRootRequestContext(usageMessage);
      const providerId = text(assistant.id);
      streams.set(threadId, { id: providerId || `claude-${turnId}-${crypto.randomUUID()}`, turnId, generated: !providerId });
      store.setActiveTurn(threadId, turnId);
      store.setTaskStatus(threadId, "running");
      foregroundStatus(ctx, threadId, "Working");
      return;
    }
    if (streamType === "message_delta" || streamType === "message_stop") {
      observeUsageDelta(threadId, turnId, "", stream);
      return;
    }
    if (streamType === "content_block_start") {
      const block = object(stream.content_block);
      if (block.type === "thinking") {
        const previous = thinkingBlocks.get(threadId);
        const count = previous?.turnId !== turnId ? 1 : previous.hasText ? previous.count + 1 : previous.count;
        thinkingBlocks.set(threadId, { turnId, count, hasText: false, open: { index: Number(stream.index ?? 0), id: thinkingRowId(turnId, count) } });
      }
      if (block.type === "tool_use") {
        const byIndex = blocks.get(threadId) ?? new Map<number, ClaudeBlock>();
        byIndex.set(Number(stream.index ?? 0), {
          id: text(block.id) || crypto.randomUUID(),
          name: text(block.name) || "Tool",
          input: "",
          turnId,
        });
        blocks.set(threadId, byIndex);
      }
      return;
    }
    if (streamType === "content_block_delta") {
      const delta = object(stream.delta);
      if (delta.type === "text_delta") {
        const rowId = currentStream(threadId, turnId).id;
        noteAssistantText(threadId, rowId);
        store.queueAssistantDelta(
          threadId,
          rowId,
          text(delta.text),
          turnId,
        );
      } else if (delta.type === "thinking_delta") {
        const thinking = text(delta.thinking);
        if (thinking) noteThinkingText(threadId);
        const current = thinkingBlocks.get(threadId);
        if (thinking.trim() && current?.turnId === turnId && current.open) current.hasText = true;
        store.queueReasoningDelta(
          threadId,
          current?.turnId === turnId && current.open ? current.open.id : `thinking-${turnId}`,
          thinking,
          "content",
          turnId,
        );
      } else if (delta.type === "input_json_delta") {
        const block = blocks.get(threadId)?.get(Number(stream.index ?? 0));
        if (block?.turnId === turnId) block.input += text(delta.partial_json);
      }
      if (delta.type === "text_delta" || delta.type === "thinking_delta") ctx.onTranscriptChanged(threadId);
      return;
    }
    if (streamType === "content_block_stop") {
      const thinking = thinkingBlocks.get(threadId);
      if (thinking?.turnId === turnId && thinking.open?.index === Number(stream.index ?? 0)) {
        const { id } = thinking.open;
        thinking.open = undefined;
        settleThinkingRows(threadId, (rowId) => rowId === id);
        ctx.onTranscriptChanged(threadId);
      }
      const block = blocks.get(threadId)?.get(Number(stream.index ?? 0));
      if (block?.turnId === turnId) {
        finalizeTool(threadId, turnId, block, ctx);
        blocks.get(threadId)?.delete(Number(stream.index ?? 0));
        ctx.onTranscriptChanged(threadId);
      }
      return;
    }
    return;
  }

  if (type === "assistant") {
    const assistant = object(message.message);
    observeUsageMessage(threadId, turnId, "", assistant, ctx.bindingFor(threadId));
    const stream = streams.get(threadId);
    const providerId = text(assistant.id);
    const id = providerId || (stream?.turnId === turnId ? stream.id : `claude-${turnId}`);
    const content = Array.isArray(assistant.content) ? assistant.content : [];
    recordAssistantUsage(threadId, turnId, id, text(assistant.model), assistant.usage, ctx.bindingFor(threadId));
    const answer = content
      .map((entry) => object(entry))
      .filter((entry) => entry.type === "text")
      .map((entry) => text(entry.text))
      .join("");
    if (message.error === "rate_limit") {
      // An explicit refusal overrides a retained grace flag. This is only a
      // diagnostic, not a turn boundary: the native runtime still owns whether
      // work continues, and we never retry or enable paid usage here.
      useClaudeContinuationStore.getState().clear(threadId, turnId);
      store.upsertActivity(threadId, {
        id: `claude-usage-limit-${turnId}`,
        kind: "warning",
        title: "Claude usage limit reached",
        detail: [answer, CLAUDE_USAGE_LIMIT_EXPLANATION].filter(Boolean).join("\n\n"),
        status: "failed",
        turnId,
      });
    }
    if (answer) {
      // The stream row normally shares the provider id. A message streamed
      // under a locally generated id (its start had none) is completed in
      // that row, so its queued partial cannot land after the full text and
      // read as the latest answer. Each text block envelope adds to the
      // message instead of replacing its earlier blocks.
      const rowId = providerId ? assistantRowId(threadId, turnId, providerId) : id;
      store.completeMessage(threadId, { id: rowId, role: "assistant", text: aggregatedAssistantText(threadId, turnId, rowId, content.length, answer), turnId });
    }
    for (const entry of content
      .map(object)
      .filter((entry) => entry.type === "tool_use")) {
      finalizeTool(threadId, turnId, {
        id: text(entry.id) || crypto.randomUUID(),
        name: text(entry.name) || "Tool",
        input: JSON.stringify(object(entry.input)),
        turnId,
      }, ctx);
    }
    ctx.onTranscriptChanged(threadId);
    return;
  }

  if (type === "user") {
    const user = object(message.message);
    const content = Array.isArray(user.content) ? user.content.map(object) : [];
    for (const result of content.filter(
      (entry) => entry.type === "tool_result",
    )) {
      const id = text(result.tool_use_id);
      const existing = store.tasks[threadId]?.activities.find(
        (activity) => activity.id === id,
      );
      if (!existing || existing.turnId && existing.turnId !== turnId) continue;
      if (existing.agent?.provider === "claude" && claudeNativeToolFromPreviousTurn(threadId, turnId, id, ctx)) continue;
      const resultContent = Array.isArray(result.content)
        ? result.content
            .map(object)
            .map((entry) => text(entry.text))
            .filter(Boolean)
            .join("\n")
        : text(result.content);
      const coordination = coordinationResult(existing.coordination, resultContent, result.is_error === true);
      const failed = result.is_error === true || coordination?.receipt?.isError === true;
      store.upsertActivity(threadId, {
        ...existing,
        coordination,
        detail: resultContent.slice(-4000) || existing.detail,
        status: failed ? "failed" : "completed",
        ...(existing.skillUsage ? { skillUsage: validSkillUsage(existing.skillUsage).map((usage) =>
          usage.source === "claude-skill-tool" ? { ...usage, status: result.is_error ? "failed" as const : "loaded" as const } : usage) } : {}),
      });
      if (existing.agent?.provider === "claude" && existing.agent.threadIds?.length === 1) {
        const childThreadId = existing.agent.threadIds[0];
        recordClaudeNativeAgent(threadId, childThreadId.slice(`claude-native:${threadId}:`.length), { status: result.is_error ? "failed" : "completed", result: boundedNativeText(resultContent, "result"), rootTurnId: turnId }, ctx);
        for (const pending of usageMessages.values()) {
          if (pending.threadId === threadId && pending.turnId === turnId && pending.childThreadId === childThreadId) flushNativeUsageMessage(pending);
        }
      }
    }
    ctx.onTranscriptChanged(threadId);
    return;
  }

  if (type === "result") {
    useClaudeContinuationStore.getState().clear(threadId, turnId);
    store.flushDeltas();
    recordResultUsage(threadId, turnId, text(message.uuid) || "legacy-terminal", message.usage, message.modelUsage, ctx.bindingFor(threadId));
    const subtype = text(message.subtype);
    const stopRequested = consumeProviderStopIntent(threadId, turnId);
    const task = useTaskStore.getState().tasks[threadId];
    const alreadyInterrupted = task?.lastCompletedTurnId === turnId
      && task.lastCompletedTurnStatus === "interrupted";
    // Actual CLI results can finish while the process cutoff is still awaiting
    // its acknowledgment. Only the tagged exit recovery is synthesized: it
    // cannot overturn Stop, nor can a result arriving after this turn sealed.
    const explicitResult = !message.openkiwi_recovered_from_assistant_end_turn
      && (subtype === "success" || subtype.toLowerCase().startsWith("error") || Boolean(message.is_error));
    const interrupted =
      (stopRequested && !explicitResult) || alreadyInterrupted || subtype.toLowerCase().includes("interrupt");
    const failed =
      !interrupted &&
      (Boolean(message.is_error) || subtype.toLowerCase().startsWith("error"));
    settleClaudeNativeAgents(threadId, turnId, interrupted ? "interrupted" : failed ? "failed" : "completed", ctx);
    clearClaudeNativeTaskBindings(threadId, turnId);
    // A successful result supplies authoritative final text. Earlier progress
    // or tool output is not evidence that the final assistant event arrived.
    // Reuse the exact root end_turn message the backend identified, or a
    // matching last assistant message; otherwise recover the answer under a
    // turn-scoped id without overwriting intermediate work. With no result
    // text, the backend's complete observed text of that exact message is the
    // answer (its envelope may still be queued behind this event). Never
    // promote arbitrary progress: a success without a final is reported.
    const resultText = text(message.result);
    const hasOutput = turnHasTimelineOutput(threadId, turnId);
    let answered = false;
    if (!interrupted && !failed) {
      const assistants = (useTaskStore.getState().tasks[threadId]?.messages ?? [])
        .filter((entry) => entry.role === "assistant" && entry.turnId === turnId);
      const terminalId = text(message.openkiwi_terminal_assistant_id);
      const terminalText = text(message.openkiwi_terminal_assistant_text);
      const terminalRowId = terminalId ? assistantRowId(threadId, turnId, terminalId) : "";
      const terminal = terminalRowId ? assistants.find((entry) => entry.id === terminalRowId) : undefined;
      const lastAssistant = assistants.at(-1);
      if (hasVisibleText(resultText)) {
        const matching = [terminal, lastAssistant].find((entry) => entry?.text.trim() === resultText.trim());
        store.completeMessage(threadId, {
          ...(matching ?? {}),
          id: matching?.id ?? `claude-result-${turnId}`,
          role: "assistant",
          text: matching?.text ?? resultText,
          phase: "final",
          turnId,
        });
        answered = true;
      } else if (terminalRowId && hasVisibleText(terminalText)) {
        store.completeMessage(threadId, {
          ...(terminal ?? {}),
          id: terminalRowId,
          role: "assistant",
          text: terminalText,
          phase: "final",
          turnId,
        });
        answered = true;
      }
    }
    const emptySuccess = !interrupted && !failed && !answered && !hasOutput;
    // Work happened, but no final response arrived. Keep the turn's work in
    // its history and say so instead of settling it as a silent success.
    const missingFinal = !interrupted && !failed && !answered && hasOutput && !explicitCompactionCompleted(threadId, turnId);
    void auditEvent("claude.turn.completed", { empty: emptySuccess, missingFinal, failed, interrupted }, threadId).catch(() => {});
    const thinkingId = `thinking-${turnId}`;
    settleThinkingRows(threadId, (id) => id === thinkingId || id.startsWith(`${thinkingId}-`));
    clearThinkingBlocks(threadId, turnId);
    // A turn can end while a compaction is still animating — no boundary, no
    // closing status. Settle it here rather than letting the turn's own result
    // promote it into a compaction that was never reported as done.
    settleActiveCompaction(threadId, turnId, failed ? "failed" : "interrupted");
    const emptySuccessError = emptySuccess
      ? "Claude Code finished without returning a response. Your prompt was saved, but no assistant message or tool activity was produced. You can retry it."
      : missingFinal
        ? "Claude Code finished without sending a final response. Its work so far is kept in this run's activity details. You can ask it to continue."
        : "";
    const failedResultError = failed ? claudeResultError(message) : "";
    // Add the diagnostic before sealing the turn so it receives the same
    // terminal metadata as the prompt and survives transcript persistence and
    // reload as part of the failed turn.
    if (failed) {
      store.upsertActivity(threadId, {
        id: `claude-result-error-${turnId}`,
        kind: "warning",
        title: "Claude Code could not complete the run",
        detail: failedResultError,
        status: "failed",
        turnId,
      });
    } else if (emptySuccess || missingFinal) {
      store.upsertActivity(threadId, {
        id: `claude-empty-result-${turnId}`,
        kind: "warning",
        title: emptySuccess ? "Claude Code returned no response" : "Claude Code returned no final response",
        detail: emptySuccessError,
        status: "failed",
        turnId,
      });
    }
    store.completeTurn(
      threadId,
      turnId,
      interrupted ? "interrupted" : failed || emptySuccess || missingFinal ? "error" : "completed",
    );
    if (interrupted) {
      foregroundStatus(ctx, threadId, "Stopped");
    } else if (failed || emptySuccess || missingFinal) {
      const error =
        failed
          ? failedResultError
          : emptySuccessError;
      store.setTaskStatus(threadId, "error", error);
      foregroundError(ctx, threadId, error);
      foregroundStatus(ctx, threadId, "Task failed");
    } else {
      foregroundStatus(ctx, threadId, "Ready");
    }
    clearAssistantTurnState(threadId);
    blocks.delete(threadId);
    ctx.onTurnCompleted(threadId, turnId);
    acknowledgeSettledTurn(threadId, turnId);
    return;
  }

  if (type === "openkiwi_error") {
    const detail = text(message.message);
    store.upsertActivity(threadId, {
      id: `claude-error-${crypto.randomUUID()}`,
      kind: "warning",
      title: "Claude Code reported an issue",
      detail,
    });
    foregroundError(ctx, threadId, detail);
    return;
  }

  if (type === "openkiwi_exit") {
    useClaudeContinuationStore.getState().clear(threadId, turnId);
    store.flushDeltas();
    // The result event that would clean this up is never coming.
    partialUsage.delete(`${threadId}\0${turnId}`);
    // Only an explicit provider stop intent makes an exit a user stop. A
    // health reconciliation can race with the backend's exit event and mark
    // the task terminal first; treating that recovered state as user intent
    // hides the real crash and leaves the user with a misleading "Stopped".
    const interrupted = consumeProviderStopIntent(threadId, turnId);
    const detail =
      text(message.message) ||
      "Claude Code exited before completing the turn.";
    settleActiveCompaction(threadId, turnId, interrupted ? "interrupted" : "failed");
    settleClaudeNativeAgents(threadId, turnId, interrupted ? "interrupted" : "failed", ctx);
    clearClaudeNativeTaskBindings(threadId, turnId);
    clearThinkingBlocks(threadId, turnId);
    store.completeTurn(
      threadId,
      turnId,
      interrupted ? "interrupted" : "error",
    );
    if (interrupted) {
      foregroundStatus(ctx, threadId, "Stopped");
    } else {
      store.setTaskStatus(threadId, "error", detail);
      store.upsertActivity(threadId, {
        id: `claude-exit-${crypto.randomUUID()}`,
        kind: "warning",
        title: "Claude Code stopped unexpectedly",
        detail,
        status: "failed",
        turnId,
      });
      foregroundError(ctx, threadId, detail);
      foregroundStatus(ctx, threadId, "Task failed");
    }
    clearAssistantTurnState(threadId);
    blocks.delete(threadId);
    ctx.onTurnCompleted(threadId, turnId);
    acknowledgeSettledTurn(threadId, turnId);
    return;
  }

  if (type === "system" && message.subtype === "compact_boundary") {
    const uuid = text(message.uuid);
    if (uuid && lastCompactionRow(threadId, turnId, (entry) => entry.compaction?.boundaryId === uuid || entry.id === `claude-compaction-${uuid}`)) return;
    store.flushDeltas();
    const metadata = object(message.compact_metadata);
    // Modern CLIs clear status (with compact_result) BEFORE the boundary.
    // Enrich the latest started row even if already settled, but never search
    // back through older failed attempts to attach a new boundary to them.
    const latest = lastCompactionRow(threadId, turnId);
    const pending = latest?.compaction && !latest.compaction.boundaryId && compactionState(latest.status) !== "incomplete" ? latest : undefined;
    store.upsertActivity(threadId, {
      ...compactionActivity({
        id: pending?.id ?? `claude-compaction-${uuid || turnId}`,
        provider: "claude",
        status: "completed",
        trigger: metadata.trigger === "manual" ? "manual" : metadata.trigger === "auto" ? "auto" : undefined,
        tokensBefore: number(metadata.pre_tokens),
      }),
      compaction: { ...pending?.compaction, boundaryId: uuid || `turn-${turnId}` },
      turnId,
    });
    ctx.onTranscriptChanged(threadId);
    return;
  }

  if (type === "system" && message.subtype === "status") {
    const status = text(message.status);
    if (status === "compacting") {
      store.flushDeltas();
      const id = compactionRowId(threadId, turnId, text(message.uuid));
      // An exact replay cannot reactivate a completed/interrupted row.
      if (lastCompactionRow(threadId, turnId, (entry) => entry.id === id)) return;
      const active = lastCompactionRow(threadId, turnId, isAnimating);
      if (active) return;
      // /compact can emit its start before system/init. This event itself is
      // live turn evidence, unlike a saved activity loaded from history.
      store.setActiveTurn(threadId, turnId);
      store.setTaskStatus(threadId, "running");
      foregroundStatus(ctx, threadId, "Working");
      store.upsertActivity(threadId, {
        ...compactionActivity({
          id,
          provider: "claude",
          status: "inProgress",
        }),
        compaction: {},
        turnId,
      });
      ctx.onTranscriptChanged(threadId);
      return;
    }
    // Ignore unrelated/malformed status messages (including "requesting").
    if (message.status !== null) return;
    const uuid = text(message.uuid);
    if (uuid && lastCompactionRow(threadId, turnId, (entry) => entry.compaction?.endStatusId === uuid)) return;
    const latest = lastCompactionRow(threadId, turnId);
    if (!latest?.compaction) return;
    // Plain null is not success OR failure evidence. Keep it neutral until a
    // boundary arrives. Explicit success avoids a red flash on current CLIs.
    const nextStatus = latest.compaction.boundaryId || latest.status === "completed" || compactionState(latest.status) === "incomplete" ? latest.status
      : message.compact_result === "success" ? "completed"
        : message.compact_result === "failed" || message.compact_result === "failure" || message.compact_error ? "failed"
          : "unconfirmed";
    store.upsertActivity(threadId, {
      ...latest, status: nextStatus, title: compactionTitle(nextStatus),
      compaction: { ...latest.compaction, endStatusId: uuid || latest.compaction.endStatusId },
    });
    ctx.onTranscriptChanged(threadId);
    return;
  }

  if (type === "system" && message.subtype === "init") {
    // Only a different turn's init retires a live notice; a repeated init
    // inside this turn (a steered follow-up) does not end the allowance.
    const stale = useClaudeContinuationStore.getState().byThread[threadId];
    if (stale && stale.turnId !== turnId) useClaudeContinuationStore.getState().clear(threadId, stale.turnId);
    clearClaudeNativeTaskBindings(threadId, turnId, true);
    store.setActiveTurn(threadId, turnId);
    store.setTaskStatus(threadId, "running");
  }
}

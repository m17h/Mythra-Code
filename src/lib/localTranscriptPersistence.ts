import { invoke } from "@tauri-apps/api/core";
import type { Activity, ChatMessage, Thread } from "../types";
import { estimateTranscriptBytes } from "./taskStore";
import { beginPersistencePerformanceWrite, type PersistenceWriteKind } from "./runtimePerformanceBridge";
import type { ProviderResume } from "./engine/providerRecovery";

export type LocalTranscriptProvider = "claude" | "cursor";

export interface LocalTranscriptValue {
  thread: Thread;
  /** Same SQLite transaction as the rows it describes. Never a sidebar field. */
  resume?: ProviderResume;
  cursorSessionId?: string;
  messages: ChatMessage[];
  activities: Activity[];
}

type StoredThread = Thread & { _mythraJournal?: ProviderResume };

function unpackResume<T extends LocalTranscriptValue>(value: T): T {
  const thread = value.thread as StoredThread;
  if (thread?._mythraJournal) {
    value.resume = thread._mythraJournal;
    delete thread._mythraJournal;
  }
  return value;
}

function storedThread(transcript: LocalTranscriptValue, turnId?: string): StoredThread {
  const { _mythraJournal: _discard, ...thread } = transcript.thread as StoredThread;
  return transcript.resume && (!turnId || turnId === transcript.resume.turnId)
    ? { ...thread, _mythraJournal: transcript.resume } : thread;
}

interface LocalTranscriptWriteState {
  generation: number;
  headSeq: number;
  tailSeq: number;
}

interface LocalTranscriptSnapshotWrite extends LocalTranscriptWriteState {
  rewrittenChunks: number;
  totalChunks: number;
  compatibilitySnapshotCreated: boolean;
}

interface PersistenceState extends LocalTranscriptWriteState {
  partial: boolean;
  mutableTurnId: string | null;
  /** Latest turn represented by the committed tail. This distinguishes a
   * metadata-only save from a short turn that completed between debounce
   * ticks and therefore never had a mutable write. */
  persistedTurnId: string | null;
  /** A generation conflict makes incremental replacement ambiguous for the
   * rest of this turn. Full snapshots remain safe only when the complete
   * transcript is resident and are still uncommon. */
  snapshotOnlyTurnId: string | null;
}

interface TailSelection {
  value: LocalTranscriptValue;
  turnId: string;
  seal: boolean;
}

/** A complete transcript with the write token for exactly those rows, read
 * under one database lock. Pairing a transcript with a token read separately
 * could pass the generation check with stale data, and generation alone cannot
 * make the order safe: a snapshot of unchanged chunks seals the tail without
 * advancing it. */
interface LocalTranscriptFullRead<T extends LocalTranscriptValue> {
  transcript: T;
  writeState: LocalTranscriptWriteState;
}

export interface LocalTranscriptPage extends LocalTranscriptValue {
  nextCursor: string | null;
  headSeq: number;
  tailSeq: number;
  generation: number;
  byteLen: number;
}

/** Discover durable local-provider conversations without reading messages. */
export async function listLocalTranscriptThreads(knownThreadIds: string[] = []): Promise<Thread[]> {
  const value = await invoke<unknown>("local_transcript_list", { knownThreadIds });
  if (!Array.isArray(value)) return [];
  return value.filter((candidate): candidate is Thread => {
    if (!candidate || typeof candidate !== "object") return false;
    const thread = candidate as Partial<Thread>;
    delete (thread as StoredThread)._mythraJournal;
    return typeof thread.id === "string"
      && Boolean(thread.id.trim())
      && typeof thread.cwd === "string"
      && typeof thread.updatedAt === "number"
      && (thread.modelProvider === "claude" || thread.modelProvider === "cursor");
  });
}

const LOCAL_TRANSCRIPT_INITIAL_BYTES = 40 * 1024;

const persistenceStates = new Map<string, PersistenceState>();
// Reads that install a write token share this queue with mutations, so a
// delayed read cannot replace state installed by a newer completed save.
const saveQueues = new Map<string, Promise<unknown>>();
const deletingTranscripts = new Set<string>();
const MAX_PERSISTENCE_STATES = 128;

function persistenceKey(provider: LocalTranscriptProvider, threadId: string): string {
  return `${provider}\0${threadId}`;
}

function terminalTurnStatus(status: string | undefined): boolean {
  return status === "completed" || status === "interrupted" || status === "failed";
}

function rememberPersistenceState(key: string, state: PersistenceState): void {
  persistenceStates.delete(key);
  persistenceStates.set(key, state);
  if (persistenceStates.size <= MAX_PERSISTENCE_STATES) return;
  for (const candidate of persistenceStates.keys()) {
    if (candidate === key || saveQueues.has(candidate) || deletingTranscripts.has(candidate)) continue;
    // Losing this marker could turn the next save of a bounded renderer
    // window into a destructive first-save snapshot. Partial records are only
    // a few numbers and must live until deletion or a proven full hydration.
    if (persistenceStates.get(candidate)?.partial) continue;
    persistenceStates.delete(candidate);
    break;
  }
}

function trailingEntries<T extends ChatMessage | Activity>(entries: T[], turnId: string | null): T[] {
  let start = entries.length;
  while (start > 0) {
    const candidateTurnId = entries[start - 1].turnId?.trim() || null;
    if (candidateTurnId !== turnId) break;
    start -= 1;
  }
  return entries.slice(start);
}

function selectMutableTail(transcript: LocalTranscriptValue): TailSelection | null {
  const latestMessage = transcript.messages.at(-1);
  const latestActivity = transcript.activities.at(-1);
  const messageOrder = latestMessage?.timelineOrder ?? Number.MAX_SAFE_INTEGER;
  const activityOrder = latestActivity?.timelineOrder ?? Number.MAX_SAFE_INTEGER;
  const latest = latestActivity && (!latestMessage || activityOrder >= messageOrder)
    ? latestActivity
    : latestMessage;
  if (!latest) return null;

  const latestTurnId = latest.turnId?.trim() || null;
  const messages = trailingEntries(transcript.messages, latestTurnId);
  const activities = trailingEntries(transcript.activities, latestTurnId);
  const selected = [...messages, ...activities];
  if (!selected.length) return null;
  const seal = Boolean(latestTurnId) && selected.every((entry) => terminalTurnStatus(entry.turnStatus));
  return {
    value: {
      thread: storedThread(transcript, latestTurnId ?? "__pending__"),
      ...(transcript.cursorSessionId !== undefined ? { cursorSessionId: transcript.cursorSessionId } : {}),
      messages,
      activities,
    },
    turnId: latestTurnId ?? "__pending__",
    seal,
  };
}

/** Select every complete turn appended after the last durable turn. More than
 * one short turn can finish inside the scheduler's debounce window, so writing
 * only the newest tail would skip the turns before it. */
function selectTailsAfter(
  transcript: LocalTranscriptValue,
  persistedTurnId: string,
  latestTail: TailSelection,
  includePersisted: boolean,
): TailSelection[] | null {
  interface TurnGroup {
    turnId: string;
    order: number;
    firstIndex: number;
    messages: ChatMessage[];
    activities: Activity[];
  }
  const groups = new Map<string, TurnGroup>();
  const add = (entry: ChatMessage | Activity, kind: "message" | "activity", index: number) => {
    const turnId = entry.turnId?.trim();
    if (!turnId) return;
    let group = groups.get(turnId);
    if (!group) {
      group = {
        turnId,
        order: entry.timelineOrder ?? Number.MAX_SAFE_INTEGER,
        firstIndex: index,
        messages: [],
        activities: [],
      };
      groups.set(turnId, group);
    } else if (entry.timelineOrder !== undefined) {
      group.order = Math.min(group.order, entry.timelineOrder);
    }
    if (kind === "message") group.messages.push(entry as ChatMessage);
    else group.activities.push(entry as Activity);
  };
  transcript.messages.forEach((entry, index) => add(entry, "message", index));
  transcript.activities.forEach((entry, index) => add(entry, "activity", transcript.messages.length + index));
  const orderedGroups = [...groups.values()]
    .sort((left, right) => left.order - right.order || left.firstIndex - right.firstIndex);
  const persistedIndex = orderedGroups.findIndex((group) => group.turnId === persistedTurnId);
  if (persistedIndex < 0) return null;
  const selections = orderedGroups.slice(persistedIndex + (includePersisted ? 0 : 1)).map((group): TailSelection => {
    const { turnId, messages, activities } = group;
    const selected = [...messages, ...activities];
    return {
      value: {
        thread: storedThread(transcript, turnId),
        ...(transcript.cursorSessionId !== undefined ? { cursorSessionId: transcript.cursorSessionId } : {}),
        messages,
        activities,
      },
      turnId,
      seal: selected.length > 0 && selected.every((entry) => terminalTurnStatus(entry.turnStatus)),
    };
  });
  if (latestTail.turnId === "__pending__") selections.push(latestTail);
  const latestIndex = selections.findIndex((selection) => selection.turnId === latestTail.turnId);
  if (latestIndex !== selections.length - 1) return null;
  return selections.length > 0
    && selections.slice(0, -1).every((selection) => selection.seal)
    ? selections
    : null;
}

function storedMutableTurnId(
  transcript: LocalTranscriptValue,
  state: LocalTranscriptWriteState,
): string | null {
  if (state.tailSeq > state.headSeq) return null;
  return selectMutableTail(transcript)?.turnId ?? "__pending__";
}

function storedSnapshotOnlyTurnId(tail: TailSelection | null, state: LocalTranscriptWriteState): string | null {
  // A full snapshot seals the native tail even when its logical turn is still
  // active. Reopening or merely reading it must retain snapshot replacement;
  // an incremental save would append that same turn after the sealed copy.
  if (tail?.turnId === "__pending__") return tail.turnId;
  return tail && !tail.seal && state.tailSeq > state.headSeq ? tail.turnId : null;
}

async function saveSnapshot(
  provider: LocalTranscriptProvider,
  transcript: LocalTranscriptValue,
): Promise<PersistenceState> {
  const tail = selectMutableTail(transcript);
  return measuredPersistenceWrite(provider, transcript, "snapshot", transcript, tail?.turnId, async () => {
    // The native snapshot response already contains the committed generation.
    // Reusing it avoids a second bridge hop and database read.
    const { generation, headSeq, tailSeq } = await invoke<LocalTranscriptSnapshotWrite>("local_transcript_snapshot_write", { provider, value: transcript });
    return {
      generation,
      headSeq,
      tailSeq,
      partial: false,
      // Snapshot writes replace the complete chunk set and always leave the
      // native tail boundary sealed, even when the logical turn is active.
      mutableTurnId: null,
      persistedTurnId: tail?.turnId ?? null,
      snapshotOnlyTurnId: null,
    };
  });
}

async function saveMetadata(
  provider: LocalTranscriptProvider,
  transcript: LocalTranscriptValue,
  state: PersistenceState,
): Promise<PersistenceState> {
  return measuredPersistenceWrite(provider, transcript, "metadata", null, undefined, async () => {
    const next = await invoke<LocalTranscriptWriteState>("local_transcript_metadata_write", {
      provider,
      threadId: transcript.thread.id,
      thread: transcript.thread,
      cursorSessionId: transcript.cursorSessionId ?? null,
      expectedGeneration: state.generation,
    });
    return { ...state, ...next };
  });
}

async function measuredPersistenceWrite<T>(
  provider: LocalTranscriptProvider,
  transcript: LocalTranscriptValue,
  kind: PersistenceWriteKind,
  payload: LocalTranscriptValue | null,
  performanceTurnId: string | undefined,
  write: () => Promise<T>,
): Promise<T> {
  // This uses the store's constant-time string-length estimator rather than
  // serializing a second copy of the payload on the renderer hot path.
  const estimatedBytes = payload ? estimateTranscriptBytes(payload.messages, payload.activities) : 0;
  const finish = beginPersistencePerformanceWrite(transcript.thread.id, provider, kind, estimatedBytes, performance.now(), performanceTurnId);
  try {
    const result = await write();
    finish(true);
    return result;
  } catch (error) {
    finish(false);
    throw error;
  }
}

async function saveTail(
  provider: LocalTranscriptProvider,
  transcript: LocalTranscriptValue,
  state: PersistenceState,
  tail: TailSelection,
): Promise<PersistenceState> {
  return measuredPersistenceWrite(provider, transcript, "tail", tail.value, tail.turnId, async () => {
    const next = await invoke<LocalTranscriptWriteState>("local_transcript_tail_write", {
      provider,
      value: tail.value,
      expectedGeneration: state.generation,
      seal: tail.seal,
    });
    return {
      ...next,
      partial: state.partial,
      mutableTurnId: tail.seal ? null : tail.turnId,
      persistedTurnId: tail.turnId,
      snapshotOnlyTurnId: null,
    };
  });
}

async function persistTranscript(
  provider: LocalTranscriptProvider,
  transcript: LocalTranscriptValue,
): Promise<void> {
  const key = persistenceKey(provider, transcript.thread.id);
  let state = persistenceStates.get(key);
  if (!state) {
    state = await saveSnapshot(provider, transcript);
    const initialTail = selectMutableTail(transcript);
    if (initialTail && !initialTail.seal) state.snapshotOnlyTurnId = initialTail.turnId;
    rememberPersistenceState(key, state);
    return;
  }
  const tail = selectMutableTail(transcript);
  if (!tail) {
    if (state.partial) {
      state = await saveMetadata(provider, transcript, state);
      rememberPersistenceState(key, state);
      return;
    }
    state = await saveSnapshot(provider, transcript);
    rememberPersistenceState(key, state);
    return;
  }

  if (state.snapshotOnlyTurnId === tail.turnId || state.snapshotOnlyTurnId === "__pending__") {
    if (state.partial) throw new Error("Paged local transcript requires a full reload before snapshot recovery");
    state = await saveSnapshot(provider, transcript);
    if (!tail.seal) state.snapshotOnlyTurnId = tail.turnId;
    rememberPersistenceState(key, state);
    return;
  }
  if (state.partial
    && state.persistedTurnId
    && state.persistedTurnId !== "__pending__"
    && state.persistedTurnId !== tail.turnId) {
    const includePersisted = state.mutableTurnId === state.persistedTurnId;
    if (state.mutableTurnId !== null && !includePersisted) {
      throw new Error("Paged local transcript tail changed before its prior turn was sealed");
    }
    const tails = selectTailsAfter(transcript, state.persistedTurnId, tail, includePersisted);
    if (!tails) throw new Error("Paged local transcript requires a full reload before saving new turns");
    try {
      for (const nextTail of tails) {
        state = await saveTail(provider, transcript, state, nextTail);
        rememberPersistenceState(key, state);
      }
    } catch (reason) {
      if (!/generation is stale/i.test(String(reason))) throw reason;
      throw new Error("Paged local transcript changed outside this window; reload it before saving");
    }
    return;
  }
  if (state.mutableTurnId === null && tail.seal) {
    if (state.persistedTurnId !== tail.turnId) {
      // A complete resident transcript may contain edits to prior turns, so
      // preserve the established full-snapshot behavior. Incremental appends
      // are needed only when a bounded page cannot safely be snapshotted.
      if (!state.partial) {
        state = await saveSnapshot(provider, transcript);
        rememberPersistenceState(key, state);
        return;
      }
      throw new Error("Paged local transcript requires a full reload before saving completed turns");
    }
    if (state.partial) {
      state = await saveMetadata(provider, transcript, state);
      rememberPersistenceState(key, state);
      return;
    }
    state = await saveSnapshot(provider, transcript);
    rememberPersistenceState(key, state);
    return;
  }
  const compatibleMutableTurn = state.mutableTurnId === null
    || state.mutableTurnId === tail.turnId
    || state.mutableTurnId === "__pending__";
  if (!compatibleMutableTurn) {
    if (state.partial) throw new Error("Paged local transcript tail changed before its prior turn was sealed");
    state = await saveSnapshot(provider, transcript);
    if (!tail.seal) state.snapshotOnlyTurnId = tail.turnId;
    rememberPersistenceState(key, state);
    return;
  }

  try {
    const next = await saveTail(provider, transcript, state, tail);
    rememberPersistenceState(key, next);
  } catch (reason) {
    if (!/generation is stale/i.test(String(reason))) throw reason;
    if (state.partial) throw new Error("Paged local transcript changed outside this window; reload it before saving");
    const recovered = await saveSnapshot(provider, transcript);
    if (!tail.seal) recovered.snapshotOnlyTurnId = tail.turnId;
    rememberPersistenceState(key, recovered);
  }
}

export function loadLocalTranscript<T extends LocalTranscriptValue>(
  provider: LocalTranscriptProvider,
  threadId: string,
): Promise<T | null> {
  return queueTranscriptOperation(provider, threadId, () => readLocalTranscript<T>(provider, threadId));
}

async function readLocalTranscript<T extends LocalTranscriptValue>(
  provider: LocalTranscriptProvider,
  threadId: string,
): Promise<T | null> {
  const read = await invoke<LocalTranscriptFullRead<T> | null>("local_transcript_full_read", { provider, threadId });
  const key = persistenceKey(provider, threadId);
  if (!read) {
    persistenceStates.delete(key);
    return null;
  }
  const { transcript, writeState } = read;
  unpackResume(transcript);
  // Never discard a partial marker: doing so could let a later save replace
  // unseen history with the bounded renderer window.
  if (persistenceStates.get(key)?.partial) return transcript;
  const persistedTail = selectMutableTail(transcript);
  // The surrounding per-thread queue keeps this pair from installing after a
  // later save, including same-generation snapshots that seal the tail.
  rememberPersistenceState(key, {
    ...writeState,
    partial: false,
    mutableTurnId: storedMutableTurnId(transcript, writeState),
    persistedTurnId: persistedTail?.turnId ?? null,
    snapshotOnlyTurnId: storedSnapshotOnlyTurnId(persistedTail, writeState),
  });
  return transcript;
}

export function loadLocalTranscriptPage<T extends LocalTranscriptPage>(
  provider: LocalTranscriptProvider,
  threadId: string,
  cursor?: string,
): Promise<T | null> {
  if (cursor) {
    return invoke<T | null>("local_transcript_page_read", {
      provider,
      threadId,
      cursor,
      byteBudget: LOCAL_TRANSCRIPT_INITIAL_BYTES,
    }).then((page) => page && unpackResume(page));
  }
  return queueTranscriptOperation(provider, threadId, () => readInitialLocalTranscriptPage<T>(provider, threadId));
}

async function readInitialLocalTranscriptPage<T extends LocalTranscriptPage>(
  provider: LocalTranscriptProvider,
  threadId: string,
): Promise<T | null> {
  const key = persistenceKey(provider, threadId);
  let page = await invoke<T | null>("local_transcript_page_read", {
    provider,
    threadId,
    cursor: null,
    byteBudget: LOCAL_TRANSCRIPT_INITIAL_BYTES,
  });
  if (!page) {
    persistenceStates.delete(key);
    return null;
  }
  // A mutable tail or a sealed snapshot of an unfinished turn may need a
  // replacement snapshot, including a prompt awaiting its real turn ID.
  // Recover unseen history first; ordinary sealed transcripts stay paged.
  let persistedTail = selectMutableTail(page);
  if (page.nextCursor && (page.tailSeq <= page.headSeq || storedSnapshotOnlyTurnId(persistedTail, page) !== null)) {
    const read = await invoke<LocalTranscriptFullRead<LocalTranscriptValue> | null>("local_transcript_full_read", { provider, threadId });
    if (!read) {
      persistenceStates.delete(key);
      return null;
    }
    const { transcript, writeState } = read;
    // The token below must describe this transcript, not the earlier page.
    page = {
      ...page,
      ...transcript,
      ...writeState,
      nextCursor: null,
      byteLen: estimateTranscriptBytes(transcript.messages, transcript.activities),
    } as T;
    persistedTail = selectMutableTail(page);
  }
  // The backend returns the page and mutable-tail boundary under one database
  // lock, avoiding both a second native round trip and a page/token race.
  rememberPersistenceState(key, {
    generation: page.generation,
    headSeq: page.headSeq,
    tailSeq: page.tailSeq,
    partial: Boolean(page.nextCursor),
    mutableTurnId: storedMutableTurnId(page, page),
    persistedTurnId: persistedTail?.turnId ?? null,
    snapshotOnlyTurnId: storedSnapshotOnlyTurnId(persistedTail, page),
  });
  return unpackResume(page);
}

export function saveLocalTranscript(
  provider: LocalTranscriptProvider,
  transcript: LocalTranscriptValue,
): Promise<void> {
  const snapshot = { ...transcript, thread: storedThread(transcript) };
  return queueTranscriptOperation(provider, transcript.thread.id, () => persistTranscript(provider, snapshot));
}

/** Renaming must never synthesize a transcript from a missing/evicted window.
 * Serialize metadata-only renames with saves and deletes for this thread. */
export function renameLocalTranscript(provider: LocalTranscriptProvider, threadId: string, name: string): Promise<void> {
  return queueTranscriptOperation(provider, threadId, () => invoke<void>("local_transcript_rename", { provider, threadId, name }));
}

function queueTranscriptOperation<T>(provider: LocalTranscriptProvider, threadId: string, operation: () => Promise<T>): Promise<T> {
  const key = persistenceKey(provider, threadId);
  if (deletingTranscripts.has(key)) {
    return Promise.reject(new Error("Local transcript is being deleted"));
  }
  const previous = saveQueues.get(key) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(operation);
  saveQueues.set(key, queued);
  void queued.finally(() => {
    if (saveQueues.get(key) === queued) saveQueues.delete(key);
  }).catch(() => undefined);
  return queued;
}

export async function forgetLocalTranscriptPersistence(
  provider: LocalTranscriptProvider,
  threadId: string,
  deleteStored: () => Promise<void>,
): Promise<void> {
  const key = persistenceKey(provider, threadId);
  deletingTranscripts.add(key);
  try {
    let pending = saveQueues.get(key);
    while (pending) {
      await pending.catch(() => undefined);
      const next = saveQueues.get(key);
      if (!next || next === pending) break;
      pending = next;
    }
    await deleteStored();
    persistenceStates.delete(key);
    saveQueues.delete(key);
  } finally {
    deletingTranscripts.delete(key);
  }
}

export function resetLocalTranscriptPersistenceForTests(): void {
  persistenceStates.clear();
  saveQueues.clear();
  deletingTranscripts.clear();
}

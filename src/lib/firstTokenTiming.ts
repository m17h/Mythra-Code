/**
 * Time-to-first-token diagnostics, always on and invisible. Each turn started
 * through the turn runner gets one record of epoch-millisecond marks, from the
 * composer's Send to the first assistant text painted on screen. When the
 * turn ends, the record goes to the native `ttft_record` command, which adds
 * the native marks for the same attempt (the record id, passed with the
 * native start), a `sinceSendMs` summary, and appends one JSON line to
 * `<app data>/diagnostics/first-token.jsonl`. The written line has a fixed
 * shape with no paths or error text: the project path and thread id are only
 * hashed natively, and failures are stable codes.
 *
 * Renderer and native marks share one clock: `Date.now()` here and the system
 * wall clock in Rust. Each mark is a map lookup and a number; the only
 * per-event work is a lookup by thread id while a record is waiting. Nothing
 * here may throw into, or wait inside, a turn.
 */
import { invoke } from "@tauri-apps/api/core";
import { useTaskStore, type TaskStatus, type ThreadTaskState } from "./taskStore";

const SEND_CLAIM_WINDOW_MS = 2_000;
/** After the turn ends, wait this long for a first paint (text, thinking or
 * activity) that is still due. */
const PAINT_GRACE_MS = 3_000;
/** An idle report while this turn is still open waits this long for the
 * turn's own terminal outcome before it is taken as the end. */
const IDLE_SETTLE_MS = 10_000;
/** A record that never sees its turn end is written anyway. */
const RECORD_TIMEOUT_MS = 15 * 60_000;
/** Waiting records beyond this many are written early, oldest first. */
const MAX_WAITING_RECORDS = 32;

export type TurnTimingOutcome = TaskStatus | "failed" | "timeout" | "unknown";

/** Stable failure codes; error text is never recorded. */
export type TurnTimingErrorCode = "cancelled" | "delivery_uncertain" | "not_dispatched" | "remote_rejected" | "start_failed";

export interface TurnTimingDetails {
  subagents?: string;
  automatic?: boolean;
}

export interface TurnTimingRecord {
  /** Also the attempt id the native start keys its marks by. */
  id: string;
  /** Sent so the native writer can hash it into `threadKey`; never written. */
  threadId?: string;
  provider?: string;
  model?: string;
  effort?: string;
  permission?: string;
  newThread?: boolean;
  turnIndex?: number;
  sendSource: "composer" | "programmatic";
  outcome?: TurnTimingOutcome;
  errorCode?: TurnTimingErrorCode;
  marks: Record<string, number>;
  details: TurnTimingDetails;
}

interface LiveRecord {
  record: TurnTimingRecord;
  /** Only hashed by the native writer into `projectKey`. */
  projectPath?: string;
  sawActive: boolean;
  /** The provider turn this record started, once the store names it. */
  turnId?: string;
  /** Rows that received this turn's assistant text; only they can paint it. */
  textRows: Set<string>;
  /** When an idle report arrived while this turn was still open. */
  idleAt?: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  completedAt?: number;
  written: boolean;
  paintScheduled: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

let pendingComposerSend: number | undefined;
const byThread = new Map<string, LiveRecord>();
let unsubscribeStore: (() => void) | undefined;
const writtenListeners = new Set<(record: TurnTimingRecord) => void>();

const now = () => Date.now();

/** The composer's Send, before any delivery work. */
export function markComposerSend(): void {
  pendingComposerSend = now();
}

/**
 * Starts a turn record. A composer Send from the last moment is claimed as
 * its `send` mark; turns started any other way (queued, scheduled, automatic)
 * use the runner's own entry instead and say so.
 */
export function beginTurnTiming(details: Pick<TurnTimingRecord, "provider" | "model" | "effort" | "permission" | "newThread"> & { projectPath?: string }): TurnTiming {
  const { projectPath, ...fields } = details;
  const entered = now();
  const composer = pendingComposerSend !== undefined && entered - pendingComposerSend <= SEND_CLAIM_WINDOW_MS ? pendingComposerSend : undefined;
  pendingComposerSend = undefined;
  const record: TurnTimingRecord = {
    id: newAttemptId(),
    ...fields,
    sendSource: composer !== undefined ? "composer" : "programmatic",
    marks: { send: composer ?? entered, turn_runner_entered: entered },
    details: {},
  };
  return new TurnTiming({ record, projectPath, sawActive: false, textRows: new Set(), written: false, paintScheduled: new Set() });
}

function newAttemptId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

/** Diagnostics must never break the turn they measure. */
function safely(work: () => void): void {
  try {
    work();
  } catch {
    // Timing is best effort.
  }
}

function failureCode(reason: unknown, cancelled: boolean): TurnTimingErrorCode {
  if (cancelled) return "cancelled";
  const message = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
  if (message.startsWith("MYTHRA_DELIVERY_UNCERTAIN")) return "delivery_uncertain";
  if (message.startsWith("MYTHRA_NOT_DISPATCHED")) return "not_dispatched";
  if (message.startsWith("MYTHRA_REMOTE_REJECTED")) return "remote_rejected";
  return "start_failed";
}

export class TurnTiming {
  constructor(private readonly live: LiveRecord) {}

  /** Passed with the native start so native marks join this record. */
  get attempt(): string {
    return this.live.record.id;
  }

  /** `at` records a moment observed earlier, published only now. */
  mark(name: string, at?: number): void {
    safely(() => {
      const marks = this.live.record.marks;
      if (marks[name] === undefined) marks[name] = at ?? now();
      if (name === "native_returned") checkSettled(this.live);
    });
  }

  /**
   * The provider turn this record started, as its start returned it. Called
   * before `native_returned`, so terminal evidence that arrived before the
   * response (a fast turn's `turn/started` and idle report) is matched to
   * this turn and its own outcome is awaited.
   */
  turn(turnId: string): void {
    safely(() => {
      if (!this.live.written && this.live.turnId === undefined && turnId.trim()) this.live.turnId = turnId;
    });
  }

  detail<K extends keyof TurnTimingDetails>(key: K, value: TurnTimingDetails[K]): void {
    this.live.record.details[key] = value;
  }

  /** Binds the record to its thread; provider events find it from here on. */
  bind(threadId: string): void {
    safely(() => {
      const live = this.live;
      const record = live.record;
      if (record.threadId === threadId || live.written) return;
      if (record.threadId && byThread.get(record.threadId) === live) byThread.delete(record.threadId);
      record.threadId = threadId;
      const task = useTaskStore.getState().tasks[threadId];
      record.turnIndex = task?.messages ? task.messages.filter((message) => message.role === "user").length : 0;
      const previous = byThread.get(threadId);
      if (previous && previous !== live && !previous.written) write(previous, previous.record.outcome ?? "unknown");
      byThread.set(threadId, live);
      if (live.timer) clearTimeout(live.timer);
      live.timer = setTimeout(() => write(live, "timeout"), RECORD_TIMEOUT_MS);
      // A record that never settles must not pile up behind newer ones.
      for (const waiting of byThread.values()) {
        if (byThread.size <= MAX_WAITING_RECORDS) break;
        if (waiting !== live) write(waiting, waiting.record.outcome ?? "unknown");
      }
      watchStore();
    });
  }

  /** A start that failed or was cancelled is written at once, as a code. */
  fail(reason: unknown, cancelled = false): void {
    safely(() => {
      if (this.live.written) return;
      this.live.record.errorCode = failureCode(reason, cancelled);
      write(this.live, "failed");
    });
  }
}

function watchStore(): void {
  if (unsubscribeStore) return;
  unsubscribeStore = useTaskStore.subscribe((state) => safely(() => {
    for (const live of byThread.values()) {
      observeTask(live, live.record.threadId ? state.tasks[live.record.threadId] : undefined);
    }
  }));
}

function observeTask(live: LiveRecord, task: ThreadTaskState | undefined): void {
  const marks = live.record.marks;
  if (live.written || live.completedAt !== undefined || marks.frontend_prepared === undefined) return;
  const status = task?.status;
  const started = marks.native_returned !== undefined;
  if (status === "running" || status === "starting") {
    if (!started) return;
    // A newer turn is active after an idle report: that report was this
    // turn's end after all.
    if (live.idleAt !== undefined && live.turnId && task?.activeTurnId && task.activeTurnId !== live.turnId) {
      settle(live, "idle", live.idleAt);
      return;
    }
    live.sawActive = true;
    clearIdle(live);
    if (task?.activeTurnId) live.turnId = task.activeTurnId;
    return;
  }
  // Before the start returned, a terminal status can only be the previous
  // turn's; a very short turn can also finish before its start returns.
  if (!live.sawActive && !started) return;
  if (status === "idle" && live.turnId) {
    // Codex can report the thread idle before its turn/completed. The owned
    // turn's own terminal evidence decides the outcome; until it arrives the
    // record (and any paint still due) keeps waiting, within a bound.
    if (task?.activeTurnId !== live.turnId && task?.lastCompletedTurnId === live.turnId && task.lastCompletedTurnStatus) {
      settle(live, task.lastCompletedTurnStatus);
    } else if (task?.activeTurnId === live.turnId) {
      if (live.idleAt === undefined) {
        live.idleAt = now();
        live.idleTimer = setTimeout(() => safely(() => { if (live.idleAt !== undefined) settle(live, "idle", live.idleAt); }), IDLE_SETTLE_MS);
      }
    } else {
      settle(live, "idle", live.idleAt);
    }
    return;
  }
  settle(live, status ?? "unknown");
}

function clearIdle(live: LiveRecord): void {
  live.idleAt = undefined;
  if (live.idleTimer) clearTimeout(live.idleTimer);
  live.idleTimer = undefined;
}

function settle(live: LiveRecord, outcome: TurnTimingOutcome, at = now()): void {
  if (live.written || live.completedAt !== undefined) return;
  clearIdle(live);
  live.completedAt = at;
  live.record.marks.turn_completed = at;
  live.record.outcome = outcome;
  // A turn that ends with no reply text can still have its thinking or first
  // activity paint in flight; each due paint gets the same grace.
  if (!paintsDue(live)) {
    write(live, outcome);
  } else {
    setTimeout(() => write(live, live.record.outcome ?? "unknown"), PAINT_GRACE_MS);
  }
}

function checkSettled(live: LiveRecord): void {
  const threadId = live.record.threadId;
  if (!threadId) return;
  observeTask(live, useTaskStore.getState().tasks[threadId]);
}

function write(live: LiveRecord, outcome: TurnTimingOutcome): void {
  if (live.written) return;
  live.written = true;
  if (live.timer) clearTimeout(live.timer);
  clearIdle(live);
  const record = live.record;
  record.outcome = outcome;
  if (record.threadId && byThread.get(record.threadId) === live) byThread.delete(record.threadId);
  if (!byThread.size && unsubscribeStore) {
    unsubscribeStore();
    unsubscribeStore = undefined;
  }
  void invoke("ttft_record", { record, projectPath: live.projectPath ?? null })
    .catch(() => undefined)
    .finally(() => { for (const listener of writtenListeners) safely(() => listener(record)); });
}

/** Called for every provider event that names a thread. */
export function noteProviderEvent(threadId: string): void {
  if (!byThread.size) return;
  const live = byThread.get(threadId);
  if (live && live.record.marks.frontend_prepared !== undefined && live.record.marks.first_event_received === undefined) {
    live.record.marks.first_event_received = now();
  }
}

/** Called when the renderer handler receives root thinking text. */
export function noteThinkingText(threadId: string): void {
  if (!byThread.size) return;
  const live = byThread.get(threadId);
  if (live && live.record.marks.first_thinking_received === undefined && live.record.marks.frontend_prepared !== undefined) {
    live.record.marks.first_thinking_received = now();
  }
}

/** Called when the renderer handler receives root assistant text for the
 * message row `messageId`. */
export function noteAssistantText(threadId: string, messageId: string): void {
  if (!byThread.size) return;
  const live = byThread.get(threadId);
  if (!live || live.written || live.record.marks.frontend_prepared === undefined) return;
  if (live.record.marks.first_text_received === undefined) live.record.marks.first_text_received = now();
  live.textRows.add(messageId);
}

/**
 * Called after assistant text is committed to the DOM. The first one for the
 * visible thread's waiting record is marked once the frame holding it has
 * been painted (the next task after its animation frame). The reply a live
 * run is writing streams into chat, so this is when it first becomes
 * readable. Only a row that received this turn's text counts: an older
 * reply remounting (scrolling, switching back) is not this turn's paint.
 */
export function noteAssistantTextRendered(element: HTMLElement | null, messageId?: string): void {
  // Streaming re-renders call this on every update: only a waiting mark for
  // the visible thread's turn may read the DOM.
  // Both marks need the row to be this turn's: an older reply remounting
  // shows text, but not this turn's text or activity.
  const text = paintPending("first_text_painted");
  const activity = paintPending("first_activity_painted");
  const live = text ?? activity;
  if (!live || !element || !messageId || !live.textRows.has(messageId)) return;
  safely(() => {
    if (!element.textContent?.trim()) return;
    if (text) schedulePaint(text, "first_text_painted");
    if (activity) schedulePaint(activity, "first_activity_painted");
  });
}

/** Called when the live activity line first shows the model's thinking text.
 * `turnId` is the line's own turn. */
export function noteThinkingRendered(turnId?: string): void {
  const thinking = ownLiveRow(paintPending("first_thinking_painted"), turnId);
  const activity = ownLiveRow(paintPending("first_activity_painted"), turnId);
  safely(() => {
    if (thinking) schedulePaint(thinking, "first_thinking_painted");
    if (activity) schedulePaint(activity, "first_activity_painted");
  });
}

/**
 * Called when the live activity line first shows model-generated work: a
 * tool or file step, thinking text, or any other recorded step. Together with
 * reply text and thinking, `first_activity_painted` is the first moment the
 * turn visibly does something beyond the generic "Thinking".
 */
export function noteLiveActivityRendered(turnId?: string): void {
  const live = ownLiveRow(paintPending("first_activity_painted"), turnId);
  if (live) safely(() => schedulePaint(live, "first_activity_painted"));
}

/** Called when the live activity line first says the reply is being written. */
export function noteWritingStatusRendered(turnId?: string): void {
  const live = ownLiveRow(paintPending("writing_status_painted"), turnId);
  if (live) safely(() => schedulePaint(live, "writing_status_painted"));
}

/**
 * Only the running work line paints these, and it is bound to the thread's
 * active turn; once both are known, the line's turn must also be the one
 * this record started.
 */
function ownLiveRow(live: LiveRecord | undefined, turnId: string | undefined): LiveRecord | undefined {
  return live && (!turnId || !live.turnId || turnId === live.turnId) ? live : undefined;
}

type PaintMark = "first_text_painted" | "writing_status_painted" | "first_thinking_painted" | "first_activity_painted";

/** A paint counts only once this turn's own input for it has arrived. */
const PAINT_EVIDENCE: Record<PaintMark, string> = {
  first_text_painted: "first_text_received",
  writing_status_painted: "first_text_received",
  first_thinking_painted: "first_thinking_received",
  first_activity_painted: "first_event_received",
};

/** Paints a completed turn waits for, up to `PAINT_GRACE_MS`, once their input has arrived. */
const GRACE_PAINTS: readonly PaintMark[] = ["first_text_painted", "first_thinking_painted", "first_activity_painted"];

function paintsDue(live: LiveRecord): boolean {
  const marks = live.record.marks;
  return GRACE_PAINTS.some((name) => marks[name] === undefined && marks[PAINT_EVIDENCE[name]] !== undefined);
}

/** The visible thread's waiting record, while `name` is still to be marked. */
function paintPending(name: PaintMark): LiveRecord | undefined {
  if (!byThread.size) return undefined;
  const threadId = useTaskStore.getState().activeThreadId;
  const live = threadId ? byThread.get(threadId) : undefined;
  if (!live || live.written || live.paintScheduled.has(name) || live.record.marks[PAINT_EVIDENCE[name]] === undefined) return undefined;
  return live;
}

function schedulePaint(live: LiveRecord, name: PaintMark): void {
  live.paintScheduled.add(name);
  requestAnimationFrame(() => setTimeout(() => safely(() => {
    if (live.record.marks[name] === undefined) live.record.marks[name] = now();
    if (live.completedAt !== undefined && !paintsDue(live)) write(live, live.record.outcome ?? "unknown");
  }), 0));
}

/** Notified after each record is handed to the native writer. */
export function onTurnTimingWritten(listener: (record: TurnTimingRecord) => void): () => void {
  writtenListeners.add(listener);
  return () => { writtenListeners.delete(listener); };
}

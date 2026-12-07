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
import { useTaskStore, type TaskStatus } from "./taskStore";

const SEND_CLAIM_WINDOW_MS = 2_000;
/** After the turn ends, wait this long for a first paint that is still due. */
const PAINT_GRACE_MS = 3_000;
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
  return new TurnTiming({ record, projectPath, sawActive: false, written: false, paintScheduled: new Set() });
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

  mark(name: string): void {
    safely(() => {
      const marks = this.live.record.marks;
      if (marks[name] === undefined) marks[name] = now();
      if (name === "native_returned") checkSettled(this.live);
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
      const status = live.record.threadId ? state.tasks[live.record.threadId]?.status : undefined;
      observeStatus(live, status);
    }
  }));
}

function observeStatus(live: LiveRecord, status: TaskStatus | undefined): void {
  if (live.written || live.completedAt !== undefined || live.record.marks.frontend_prepared === undefined) return;
  if (status === "running" || status === "starting") {
    if (live.record.marks.native_returned !== undefined) live.sawActive = true;
    return;
  }
  // Before the start returned, a terminal status can only be the previous
  // turn's; a very short turn can also finish before its start returns.
  if (!live.sawActive && live.record.marks.native_returned === undefined) return;
  live.completedAt = now();
  live.record.marks.turn_completed = live.completedAt;
  live.record.outcome = status ?? "unknown";
  if (live.record.marks.first_text_painted !== undefined || live.record.marks.first_text_received === undefined) {
    write(live, live.record.outcome);
  } else {
    setTimeout(() => write(live, live.record.outcome ?? "unknown"), PAINT_GRACE_MS);
  }
}

function checkSettled(live: LiveRecord): void {
  const threadId = live.record.threadId;
  if (!threadId) return;
  observeStatus(live, useTaskStore.getState().tasks[threadId]?.status);
}

function write(live: LiveRecord, outcome: TurnTimingOutcome): void {
  if (live.written) return;
  live.written = true;
  if (live.timer) clearTimeout(live.timer);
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

/** Called when the renderer handler receives root assistant text. */
export function noteAssistantText(threadId: string): void {
  if (!byThread.size) return;
  const live = byThread.get(threadId);
  if (live && live.record.marks.first_text_received === undefined && live.record.marks.frontend_prepared !== undefined) {
    live.record.marks.first_text_received = now();
  }
}

/**
 * Called after assistant text is committed to the DOM. The first one for the
 * visible thread's waiting record is marked once the frame holding it has
 * been painted (the next task after its animation frame). While a run is
 * live, the streaming reply sits inside the collapsed activity line, so in
 * practice this is when the reply first becomes readable.
 */
export function noteAssistantTextRendered(element: HTMLElement | null): void {
  // Streaming re-renders call this on every update: only a waiting mark for
  // the visible thread's turn may read the DOM.
  const live = paintPending("first_text_painted");
  if (!live || !element) return;
  safely(() => {
    if (element.textContent?.trim()) schedulePaint(live, "first_text_painted");
  });
}

/** Called when the live activity line first says the reply is being written. */
export function noteWritingStatusRendered(): void {
  const live = paintPending("writing_status_painted");
  if (live) safely(() => schedulePaint(live, "writing_status_painted"));
}

type PaintMark = "first_text_painted" | "writing_status_painted";

/** The visible thread's waiting record, while `name` is still to be marked. */
function paintPending(name: PaintMark): LiveRecord | undefined {
  if (!byThread.size) return undefined;
  const threadId = useTaskStore.getState().activeThreadId;
  const live = threadId ? byThread.get(threadId) : undefined;
  if (!live || live.written || live.paintScheduled.has(name) || live.record.marks.first_text_received === undefined) return undefined;
  return live;
}

function schedulePaint(live: LiveRecord, name: PaintMark): void {
  live.paintScheduled.add(name);
  requestAnimationFrame(() => setTimeout(() => safely(() => {
    if (live.record.marks[name] === undefined) live.record.marks[name] = now();
    if (name === "first_text_painted" && live.completedAt !== undefined) write(live, live.record.outcome ?? "unknown");
  }), 0));
}

/** Notified after each record is handed to the native writer. */
export function onTurnTimingWritten(listener: (record: TurnTimingRecord) => void): () => void {
  writtenListeners.add(listener);
  return () => { writtenListeners.delete(listener); };
}

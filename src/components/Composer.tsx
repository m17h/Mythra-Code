import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ArrowRightLeft, ArrowUp, Boxes, CalendarClock, CornerUpRight, FileCode2, ListPlus, Paperclip, Pencil, RotateCw, Square, Trash2, X } from "lucide-react";
import { useWidthBucket } from "./ui";
import { useBarFit } from "./composer/useBarFit";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { loadStored, storeValue } from "../lib/storage";
import { isMacPlatform } from "../lib/platform";
import { recordComposerInputToFrame } from "../lib/runtimePerformanceBridge";
import { markComposerSend } from "../lib/firstTokenTiming";
import { formatShortcut, formatKeys } from "../lib/shortcuts";
import type { ChatFont, FollowUpMode, Provider } from "../types";
import type { QueuedTurn } from "../lib/taskStore";
import type { AttachmentRecord } from "./StudioDock";
import { skillMentionRanges } from "../lib/skillMentions";
import { useSkillDependencyPreview, type AnalyzeSkillDependencies } from "../hooks/useSkillDependencyPreview";
import { blockedSkillNames, SkillDependencyDetails } from "./SkillDependencyDetails";
import { SkillDependencyNotice } from "./SkillDependencyNotice";
import { hasBlockedSkillDependencies } from "../lib/skillDependencies";
import { useSkillReferenceInspector } from "./SkillReferenceInspector";
import { eligibleQueuedTurns, formatDeliveryTime, pendingTimedTurns } from "../lib/timedPrompts";
import { ScheduledPrompts, type TimedPromptActions } from "./ScheduledPrompts";
import { TimedPromptPicker } from "./TimedPromptPicker";
import { useVoiceInput, type VoiceInputConfig } from "../hooks/useVoiceInput";
import { VoiceInputButton, VoiceInputStatus } from "./VoiceInput";
import { isVoiceInputLocked } from "../lib/voiceInputLock";
import { mentionKeyAction, nextMentionIndex } from "../lib/mentionKeys";

export interface ComposerHandle {
  setDraft: (text: string) => void;
  /** Append to this draft without discarding a displaced message edit. */
  appendPreviewNote: (key: string, text: string) => boolean;
  /** Puts an earlier message back in the box, with a banner saying so. */
  editMessage?: (text: string) => void;
  focus: () => void;
}

interface EditingCopy {
  previous: string;
}

/**
 * Per-thread draft persistence. Drafts live outside React state so switching
 * threads never loses a half-written message; writes are debounced and the
 * map is capped so it cannot grow without bound.
 */
const DRAFTS_KEY = "kiwi.drafts";
const MAX_DRAFTS = 100;
const QUEUED_EDIT_PREFIX = "queued-edit:";
const QUEUE_FOLD_AT = 3;
let draftsCache: Record<string, string> | null = null;
let draftSaveTimer: number | null = null;

function drafts(): Record<string, string> {
  if (draftsCache === null) draftsCache = loadStored<Record<string, string>>(DRAFTS_KEY, {});
  return draftsCache;
}

export function draftFor(key: string): string {
  return drafts()[key] ?? "";
}

/** Puts text in a draft that isn't on screen yet, as a handoff does. */
export function seedComposerDraft(key: string, text: string): void { persistDraft(key, text); }

function persistDraft(key: string, text: string, keepEmpty = false): void {
  const all = drafts();
  if (text || keepEmpty) all[key] = text;
  else delete all[key];
  // Keep independent bounds: editing a queued prompt must not evict a main
  // composer draft, and ordinary drafting must not evict an unfinished edit.
  const isQueuedEdit = key.startsWith(QUEUED_EDIT_PREFIX);
  const keys = Object.keys(all).filter((candidate) => candidate.startsWith(QUEUED_EDIT_PREFIX) === isQueuedEdit);
  for (let index = 0; keys.length - index > MAX_DRAFTS; index += 1) delete all[keys[index]];
  if (draftSaveTimer !== null) window.clearTimeout(draftSaveTimer);
  draftSaveTimer = window.setTimeout(() => {
    draftSaveTimer = null;
    storeValue(DRAFTS_KEY, drafts());
  }, 400);
}

export function discardDraft(key: string): void {
  persistDraft(key, "");
}

function flushDrafts(): void {
  if (draftSaveTimer === null) return;
  window.clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  storeValue(DRAFTS_KEY, drafts());
}

// The debounce above loses whatever was typed in the final 400ms if the
// window closes; flush pending drafts on pagehide like the other stores do.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushDrafts);
}

export function resetDraftStoreForTests(): void {
  draftsCache = null;
  if (draftSaveTimer !== null) window.clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
}

// A mention only starts a word. Without that anchor a bare `@` typed inside an
// email address opens the skill launcher, and the next Enter would insert a
// skill instead of sending the message.
const MENTION_PATTERN = /(^|\s)@([\w./-]*)$/;
const WORKFLOW_PATTERN = /(^|\s)!([\w-]*)$/;

export interface ComposerSkill {
  name: string;
  path?: string;
  description?: string;
}

export interface ComposerWorkflow {
  id: string;
  name: string;
  description?: string;
}

type MentionResult =
  | { kind: "skill"; value: string; label: string; detail?: string }
  | { kind: "file"; value: string; label: string; detail?: undefined };

/** Two lines of text at rest (44px at 14px × 1.55) plus the field's 12px top
 *  and 2px bottom padding (03 P1); it grows up to min(40vh, 320px). */
export const COMPOSER_INPUT_MIN_HEIGHT = 58;
export const COMPOSER_INPUT_MAX_HEIGHT = 320;
function composerInputMaxHeight(): number {
  return Math.max(COMPOSER_INPUT_MIN_HEIGHT, Math.min(COMPOSER_INPUT_MAX_HEIGHT, Math.round(window.innerHeight * 0.4)));
}

export function syncComposerHighlight(
  textarea: HTMLTextAreaElement,
  highlight: HTMLDivElement | null,
): void {
  if (!highlight) return;
  highlight.scrollTop = textarea.scrollTop;
  highlight.scrollLeft = textarea.scrollLeft;
  // A classic scrollbar consumes some of the textarea's content width while
  // the absolutely positioned mirror has no scrollbar of its own. Match that
  // gutter so both layers wrap at the same column on every platform.
  const scrollbarGutter = Math.max(0, textarea.offsetWidth - textarea.clientWidth);
  highlight.style.setProperty("--composer-scrollbar-gutter", `${scrollbarGutter}px`);
}

export function resizeComposerTextarea(
  textarea: HTMLTextAreaElement,
  highlight: HTMLDivElement | null = null,
): void {
  textarea.style.height = "auto";
  const contentHeight = textarea.scrollHeight;
  const max = composerInputMaxHeight();
  const height = Math.min(max, Math.max(COMPOSER_INPUT_MIN_HEIGHT, contentHeight));
  textarea.style.height = `${height}px`;
  textarea.style.overflowY = contentHeight > max ? "auto" : "hidden";
  syncComposerHighlight(textarea, highlight);
}

/** Ids from another machine can match local ones, so its edits carry a scope. */
const queuedEditDraftKey = (id: string, scope?: string) => `${QUEUED_EDIT_PREFIX}${scope ? `${scope}:` : ""}${id}`;
export function discardQueuedEditDraft(id: string, scope: string): void {
  discardDraft(queuedEditDraftKey(id, scope));
  flushDrafts();
}

function QueuedTurnEditor({ entry, index, onFinish, label = "queued message", draftScope }: {
  entry: QueuedTurn;
  index: number;
  onFinish: (id: string, text?: string) => boolean;
  label?: string;
  draftScope?: string;
}) {
  const draftKey = queuedEditDraftKey(entry.id, draftScope);
  const [text, setText] = useState(() => drafts()[draftKey] ?? entry.text);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const finish = (save: boolean) => {
    if (save && !text.trim()) return;
    const row = inputRef.current?.closest(".queued-turn");
    const composer = inputRef.current?.closest(".composer-stack");
    if (onFinish(entry.id, save ? text : undefined)) {
      discardDraft(draftKey);
      flushDrafts();
      requestAnimationFrame(() => {
        // A saved head may start immediately and disappear. Keep keyboard
        // users in this composer without stealing focus after navigation.
        if (!composer?.isConnected || (document.activeElement !== document.body && document.activeElement?.isConnected)) return;
        const next = row?.isConnected ? row.querySelector<HTMLButtonElement>("button") : null;
        (next ?? composer.querySelector<HTMLTextAreaElement>(".composer-input-wrap textarea"))?.focus();
      });
    }
  };
  return (
    <div className="queued-turn-editor">
      <textarea
        ref={inputRef}
        aria-label={`Edit ${label} ${index + 1}`}
        value={text}
        rows={3}
        spellCheck
        onChange={(event) => {
          setText(event.target.value);
          // A separate draft leaves the main composer untouched and survives
          // navigation. The queue hold itself is persisted immediately.
          persistDraft(draftKey, event.target.value, true);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish(false);
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            finish(true);
          }
        }}
      />
      <div className="queued-turn-edit-footer">
        <small>Paused while editing{entry.attachments.length ? ` · ${entry.attachments.length} attachment${entry.attachments.length === 1 ? "" : "s"} kept` : ""}</small>
        <div>
          <button type="button" onClick={() => finish(false)}>Cancel</button>
          <button type="button" disabled={!text.trim()} onClick={() => finish(true)}>Save</button>
        </div>
      </div>
    </div>
  );
}

/**
 * How a send ended. A plain boolean is enough on this machine. On another one a
 * lost acknowledgement is neither success nor failure, so `awaiting confirmation`
 * must not hand the text back as a draft that could be sent a second time.
 */
export type ComposerDelivery = boolean
  | { status: "accepted" }
  | { status: "rejected"; message: string }
  | { status: "awaiting confirmation" };
/**
 * The one rule for "use the other follow-up action": Ctrl held on its own.
 * Ctrl with Alt is AltGr on Windows layouts (typing @, € …) or a different
 * chord, so it never flips. The label preview and every activation (Enter,
 * click, release) read this same rule from their own event.
 */
const followUpSwapPressed = (event: { ctrlKey: boolean; altKey: boolean }) => event.ctrlKey && !event.altKey;

const draftStaysSent = (delivery: ComposerDelivery) => typeof delivery === "boolean" ? delivery : delivery.status !== "rejected";

export const Composer = forwardRef<ComposerHandle, {
  threadKey: string;
  /** Offer an editable first question when a project has no conversations. */
  offerProjectStarter?: boolean;
  /** Effective live-previewed font; changes must remeasure wrapped drafts. */
  chatFont: ChatFont;
  performanceProvider?: Provider;
  running: boolean;
  /**
   * Children spawned by this thread are still live even though its own turn is
   * not. Stop stays offered so the crew can always be cut off from one place.
   */
  childrenRunning?: boolean;
  /** Replaces the between-turns Stop description when it stops something other than sub-agents. */
  stopLabel?: string;
  /** One line about work this conversation is waiting on. */
  statusLine?: ReactNode;
  /**
   * True only when a started thread is running, which is the one case where a
   * plain send queues a follow-up and Steer can reach an active turn. A draft
   * thread whose first turn is still starting is `running` but not `queueing`:
   * there is no turn to steer and nothing to queue behind yet.
   */
  queueing: boolean;
  /** False while a thread is still starting and has no active turn to steer. */
  canSteer: boolean;
  /**
   * What the one follow-up button (and Enter) does while `queueing`. Holding
   * Ctrl uses the other action for that send. Absent: queue.
   */
  followUpDefault?: FollowUpMode;
  /** Saves a new default from the swap button. Absent hides the swap button. */
  onFollowUpDefaultChange?: (mode: FollowUpMode) => void;
  dropActive: boolean;
  placeholder: string;
  attachments: AttachmentRecord[];
  queuedTurns?: QueuedTurn[];
  /** Feedback uses the normal send/queue path, with an optional typed prompt. */
  feedbackTray?: ReactNode;
  hasFeedback?: boolean;
  /** Start of the control bar after Attach: the model switcher and reasoning rail. */
  modelControls?: ReactNode;
  /** End of the control bar: Access and Sub-agents. */
  controls: ReactNode;
  /** First item of the control bar (Attach). */
  attach?: ReactNode;
  /** The context ring, just before voice and send. */
  context?: ReactNode;
  /** Docked above everything in the tray: the open thread's approval or question. */
  dock?: ReactNode;
  /** One-line notices at the top of the tray (other threads waiting, a deferred setting). */
  banners?: ReactNode;
  searchFiles?: (query: string) => Promise<string[]>;
  skills?: ComposerSkill[];
  /** The caller includes effective system instructions, even for an empty draft. */
  onAnalyzeSkillDependencies?: AnalyzeSkillDependencies;
  workflows?: ComposerWorkflow[];
  onWorkflow?: (id: string, prompt: string) => Promise<boolean>;
  onRemoveAttachment: (path: string) => void;
  onPasteImages: (items: DataTransferItemList) => void;
  onSend: (text: string) => Promise<ComposerDelivery>;
  onSteer: (text: string) => Promise<ComposerDelivery>;
  onSteerQueued?: (queuedTurnId: string) => void;
  onRetryQueued?: (queuedTurnId: string) => void;
  onRemoveQueued?: (queuedTurnId: string) => void;
  onBeginEditQueued?: (queuedTurnId: string) => boolean;
  onFinishEditQueued?: (queuedTurnId: string, text?: string) => boolean;
  /** Schedule the draft for an absolute local time. Absent hides the control. */
  onSchedule?: (text: string, deliverAt: number) => Promise<boolean>;
  /** Where a scheduled prompt goes when due (this thread's queue or a new thread). */
  scheduleContextLabel?: string;
  /** Actions for timed prompts in this thread's own queue (`queuedTurns`). */
  timedActions?: TimedPromptActions;
  /** Keeps edit drafts of another machine's queue apart from this device's. */
  editDraftScope?: string;
  /**
   * Scheduled first prompts of new conversations in this workspace. Shown in
   * every composer of the workspace — including while an existing thread is
   * open — so a normal first send can never strand them.
   */
  newThreadPrompts?: QueuedTurn[];
  newThreadActions?: TimedPromptActions;
  /** Provider/model identity line for a scheduled new conversation. */
  newThreadPromptDetail?: (entry: QueuedTurn) => string | undefined;
  /** Live, turn-scoped provider notice (for example Claude continuation). */
  continuationNotice?: ReactNode;
  /** Voice input's saved provider and model. Absent hides the microphone. */
  voiceInput?: VoiceInputConfig;
  onStop: () => void;
}>(function Composer(props, ref) {
  // Pending timed prompts are not part of the FIFO: they neither make Enter
  // queue nor hold back the prompts that will run next.
  const eligibleTurns = useMemo(() => eligibleQueuedTurns(props.queuedTurns ?? []), [props.queuedTurns]);
  const scheduledTurns = useMemo(() => pendingTimedTurns(props.queuedTurns ?? []), [props.queuedTurns]);
  const scheduledNewThreads = useMemo(() => pendingTimedTurns(props.newThreadPrompts ?? []), [props.newThreadPrompts]);
  const willQueue = props.queueing || eligibleTurns.length > 0;
  // A long queue folds to its first three rows plus "+N more" (03 P5), so the
  // tray never pushes the conversation out of view. A row being edited, or a
  // failed one, always stays visible.
  const [queueExpanded, setQueueExpanded] = useState(false);
  const queueFolds = eligibleTurns.length > QUEUE_FOLD_AT + 1;
  const queueShown = queueFolds && !queueExpanded
    ? eligibleTurns.filter((entry, index) => index < QUEUE_FOLD_AT || entry.editing || entry.status === "failed")
    : eligibleTurns;
  // Ctrl held (on every platform) previews the other follow-up action.
  const [followUpSwapHeld, setFollowUpSwapHeldState] = useState(false);
  const followUpSwapHeldRef = useRef(false);
  const setFollowUpSwapHeld = useCallback((held: boolean) => {
    if (followUpSwapHeldRef.current === held) return;
    followUpSwapHeldRef.current = held;
    setFollowUpSwapHeldState(held);
  }, []);
  useEffect(() => {
    if (!props.queueing) {
      setFollowUpSwapHeld(false);
      return;
    }
    // The label always shows what Enter or a click would do right now, so it
    // follows the modifier state of every key and pointer event, including
    // Ctrl chords such as Ctrl+A. That also heals a missed keyup (focus left
    // the window mid-hold) on the next event.
    const down = (event: KeyboardEvent) => setFollowUpSwapHeld(followUpSwapPressed(event));
    const up = (event: KeyboardEvent) => setFollowUpSwapHeld(event.key !== "Control" && followUpSwapPressed(event));
    const pointer = (event: PointerEvent) => setFollowUpSwapHeld(followUpSwapPressed(event));
    const release = () => setFollowUpSwapHeld(false);
    const visibility = () => {
      if (document.visibilityState !== "visible") setFollowUpSwapHeld(false);
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointermove", pointer, { passive: true });
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointermove", pointer);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", visibility);
      setFollowUpSwapHeld(false);
    };
  }, [props.queueing, setFollowUpSwapHeld]);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduleButtonRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraftState] = useState(() => draftFor(props.threadKey));
  // Keep the displaced draft recoverable while editing a copy of a message.
  const [editingCopies, setEditingCopies] = useState<ReadonlyMap<string, EditingCopy>>(() => new Map());
  const editingCopy = editingCopies.get(props.threadKey);
  const dependencyPreview = useSkillDependencyPreview(draft, props.onAnalyzeSkillDependencies, props.threadKey);
  const blockedNames = useMemo(() => blockedSkillNames(dependencyPreview.report), [dependencyPreview.report]);
  const submittingRef = useRef(new Set<string>());
  const [submittingKeys, setSubmittingKeys] = useState<ReadonlySet<string>>(new Set());
  const submitting = submittingKeys.has(props.threadKey);
  const [mentions, setMentions] = useState<{ open: boolean; results: MentionResult[]; index: number }>({ open: false, results: [], index: 0 });
  const [workflowMenu, setWorkflowMenu] = useState<{ open: boolean; results: ComposerWorkflow[]; index: number }>({ open: false, results: [], index: -1 });
  const selectedWorkflowsRef = useRef(new Map<string, { workflow: ComposerWorkflow }>());
  const [selectedWorkflow, setSelectedWorkflow] = useState<ComposerWorkflow | null>(null);
  const workflowSubmittingRef = useRef(new Set<string>());
  const [workflowSubmittingKeys, setWorkflowSubmittingKeys] = useState<ReadonlySet<string>>(new Set());
  const workflowSubmitting = workflowSubmittingKeys.has(props.threadKey);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Width buckets for the bar (03 P1): md drops labels to icons; only a card
  // narrower than 520px wraps the bar to two lines.
  const cardRef = useRef<HTMLDivElement>(null);
  useWidthBucket(cardRef, [520, 800]);
  const barRef = useRef<HTMLDivElement>(null);
  useBarFit(cardRef, barRef);
  const highlightRef = useRef<HTMLDivElement>(null);
  const threadKeyRef = useRef(props.threadKey);
  const mentionRequestRef = useRef(0);
  const mentionTimerRef = useRef<number | null>(null);
  const searchFilesRef = useRef(props.searchFiles);
  searchFilesRef.current = props.searchFiles;
  const skillsRef = useRef(props.skills ?? []);
  skillsRef.current = props.skills ?? [];
  const mentionMenuId = useId();

  useEffect(() => () => {
    if (mentionTimerRef.current !== null) window.clearTimeout(mentionTimerRef.current);
  }, []);

  const setDraft = useCallback((text: string) => {
    setDraftState(text);
    persistDraft(threadKeyRef.current, text);
  }, []);

  const clearEditingCopy = useCallback((key: string, expected?: EditingCopy) => {
    setEditingCopies((current) => {
      const selected = current.get(key);
      if (!selected || (expected && selected !== expected)) return current;
      const remaining = new Map(current);
      remaining.delete(key);
      return remaining;
    });
  }, []);

  // Thread switch: save-on-change already persisted the old draft; load the
  // new one during render so the previous thread's draft never flashes.
  const [renderedThreadKey, setRenderedThreadKey] = useState(props.threadKey);
  if (renderedThreadKey !== props.threadKey) {
    setRenderedThreadKey(props.threadKey);
    threadKeyRef.current = props.threadKey;
    setDraftState(draftFor(props.threadKey));
    setMentions({ open: false, results: [], index: 0 });
    setWorkflowMenu({ open: false, results: [], index: -1 });
    setSelectedWorkflow(selectedWorkflowsRef.current.get(props.threadKey)?.workflow ?? null);
    // A schedule always belongs to the draft it was opened from.
    setScheduleOpen(false);
  }

  // A transcript joins the end of the open draft and is never sent. Voice is
  // canceled on every thread switch and before the draft is sent, scheduled
  // or replaced, so the thread check is only a last guard. The persisted
  // draft is canonical (typing persists synchronously); persist once, then
  // show it only if that thread is still open.
  const appendTranscript = useCallback((key: string, text: string) => {
    if (threadKeyRef.current !== key) return;
    const current = draftFor(key);
    const next = !current ? text : /\s$/.test(current) ? `${current}${text}` : `${current} ${text}`;
    persistDraft(key, next);
    setDraftState((shown) => threadKeyRef.current === key ? draftFor(key) : shown);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea || threadKeyRef.current !== key || document.activeElement === textarea) return;
      // Land after the new text unless focus has moved somewhere else.
      const active = document.activeElement;
      if (active && active !== document.body && !textarea.closest(".composer-stack")?.contains(active)) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }, []);
  const liveDraftRef = useRef<{ key: string; sessionId: string; base: string; text: string } | null>(null);
  const previewTranscript = useCallback((key: string, sessionId: string, text: string, _provisional: boolean): boolean => {
    if (threadKeyRef.current !== key) return false;
    let owned = liveDraftRef.current;
    if (!owned) {
      owned = { key, sessionId, base: draftFor(key), text: "" };
      liveDraftRef.current = owned;
    }
    if (owned.key !== key || owned.sessionId !== sessionId || draftFor(key) !== owned.base) return false;
    owned.text = text;
    const next = !owned.base ? text : !text ? owned.base : /\s$/.test(owned.base) ? `${owned.base}${text}` : `${owned.base} ${text}`;
    // Partial words stay in memory. Persist once on Done or a recoverable
    // failure; Cancel leaves the user's original persisted draft untouched.
    setDraftState(next);
    return true;
  }, []);
  const endTranscriptPreview = useCallback((key: string, sessionId: string, keep: boolean) => {
    const owned = liveDraftRef.current;
    if (!owned || owned.key !== key || owned.sessionId !== sessionId) return;
    if (keep && draftFor(key) === owned.base) {
      const next = !owned.base ? owned.text : !owned.text ? owned.base : /\s$/.test(owned.base) ? `${owned.base}${owned.text}` : `${owned.base} ${owned.text}`;
      persistDraft(key, next);
    }
    liveDraftRef.current = null;
    if (threadKeyRef.current === key) {
      setDraftState(draftFor(key));
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea || threadKeyRef.current !== key || isVoiceInputLocked()) return;
        const focused = document.activeElement;
        if (focused && focused !== document.body && !textarea.closest(".composer-stack")?.contains(focused)) return;
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        textarea.scrollTop = textarea.scrollHeight;
        syncComposerHighlight(textarea, highlightRef.current);
      });
    }
  }, []);
  const voice = useVoiceInput({ threadKey: props.threadKey, config: props.voiceInput, onTranscript: appendTranscript, onPreview: previewTranscript, onPreviewEnd: endTranscriptPreview });
  const cancelVoice = voice.cancel;

  useImperativeHandle(ref, () => ({
    appendPreviewNote: (key: string, text: string) => {
      if (threadKeyRef.current !== key || isVoiceInputLocked() || submittingRef.current.has(key)
        || workflowSubmittingRef.current.has(key) || selectedWorkflowsRef.current.has(key)) return false;
      const existing = draftFor(key);
      setDraft(existing ? `${existing}\n\n${text}` : text);
      requestAnimationFrame(() => {
        if (threadKeyRef.current === key) textareaRef.current?.focus();
      });
      return true;
    },
    setDraft: (text: string) => {
      cancelVoice("Voice input canceled because the draft was replaced.");
      clearEditingCopy(threadKeyRef.current);
      setDraft(text);
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
    editMessage: (text: string) => {
      cancelVoice("Voice input canceled because the draft was replaced.");
      const key = threadKeyRef.current;
      const previous = draftFor(key);
      setEditingCopies((current) => new Map(current).set(key, { previous: current.get(key)?.previous ?? previous }));
      setDraft(text);
      requestAnimationFrame(() => {
        if (threadKeyRef.current !== key) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
      });
    },
    focus: () => textareaRef.current?.focus(),
  }), [cancelVoice, clearEditingCopy, setDraft]);

  // Dismissing also abandons the file lookup already in flight. Without that,
  // the debounced search from the last keystroke resolves a moment later and
  // re-opens a menu the user just escaped, or that accepting a skill closed.
  const closeMentions = useCallback(() => {
    mentionRequestRef.current += 1;
    if (mentionTimerRef.current !== null) {
      window.clearTimeout(mentionTimerRef.current);
      mentionTimerRef.current = null;
    }
    setMentions({ open: false, results: [], index: 0 });
  }, []);

  const closeWorkflows = useCallback(() => {
    setWorkflowMenu({ open: false, results: [], index: -1 });
  }, []);

  const workflowAvailable = Boolean(props.onWorkflow && props.workflows?.length
    && !props.running && !props.queueing && !eligibleTurns.length
    && !props.attachments.length && !props.hasFeedback);

  useEffect(() => {
    if (!workflowAvailable) closeWorkflows();
  }, [closeWorkflows, workflowAvailable]);

  const updateWorkflows = useCallback((text: string, caret: number) => {
    const match = workflowAvailable ? WORKFLOW_PATTERN.exec(text.slice(0, caret)) : null;
    if (!match) {
      closeWorkflows();
      return;
    }
    const query = match[2].toLowerCase();
    const results = (props.workflows ?? [])
      .filter((workflow) => !query || workflow.name.toLowerCase().includes(query)
        || workflow.description?.toLowerCase().includes(query))
      .sort((left, right) => {
        const leftStarts = left.name.toLowerCase().startsWith(query);
        const rightStarts = right.name.toLowerCase().startsWith(query);
        return Number(rightStarts) - Number(leftStarts) || left.name.localeCompare(right.name);
      })
      .slice(0, 8);
    setWorkflowMenu({ open: results.length > 0, results, index: -1 });
  }, [closeWorkflows, props.workflows, workflowAvailable]);

  const selectWorkflow = useCallback((workflow: ComposerWorkflow) => {
    if (!workflowAvailable || workflowSubmittingRef.current.has(threadKeyRef.current)) return;
    const textarea = textareaRef.current;
    const caret = textarea?.selectionStart ?? draft.length;
    const before = draft.slice(0, caret).replace(WORKFLOW_PATTERN, (_match, lead: string) => lead);
    selectedWorkflowsRef.current.set(threadKeyRef.current, { workflow });
    setSelectedWorkflow(workflow);
    setDraft(`${before}${draft.slice(caret)}`);
    closeWorkflows();
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(before.length, before.length);
    });
  }, [closeWorkflows, draft, setDraft, workflowAvailable]);

  const removeWorkflow = useCallback(() => {
    selectedWorkflowsRef.current.delete(threadKeyRef.current);
    setSelectedWorkflow(null);
    textareaRef.current?.focus();
  }, []);

  const updateMentions = useCallback((text: string, caret: number) => {
    const match = MENTION_PATTERN.exec(text.slice(0, caret));
    if (!match) {
      closeMentions();
      return;
    }
    const query = match[2];
    const normalizedQuery = query.toLowerCase();
    const skillResults: MentionResult[] = skillsRef.current
      .filter((skill) => !normalizedQuery
        || skill.name.toLowerCase().includes(normalizedQuery)
        || skill.description?.toLowerCase().includes(normalizedQuery))
      .sort((left, right) => {
        const leftStarts = left.name.toLowerCase().startsWith(normalizedQuery);
        const rightStarts = right.name.toLowerCase().startsWith(normalizedQuery);
        return Number(rightStarts) - Number(leftStarts) || left.name.localeCompare(right.name);
      })
      .slice(0, 8)
      .map((skill) => ({ kind: "skill", value: skill.name, label: skill.name, detail: skill.description }));
    const requestId = ++mentionRequestRef.current;
    if (mentionTimerRef.current !== null) window.clearTimeout(mentionTimerRef.current);
    setMentions({ open: skillResults.length > 0, results: skillResults, index: 0 });
    // An empty @ is the skill launcher. File lookup remains available once the
    // user starts typing, preserving the existing @file workflow.
    if (!query.trim() || !searchFilesRef.current) return;
    mentionTimerRef.current = window.setTimeout(() => {
      mentionTimerRef.current = null;
      if (mentionRequestRef.current !== requestId) return;
      searchFilesRef.current?.(query)
        .then((results) => {
          if (mentionRequestRef.current !== requestId) return;
          const fileResults: MentionResult[] = results.slice(0, 8).map((path) => ({ kind: "file", value: path, label: path }));
          const combined = [...skillResults, ...fileResults].slice(0, 12);
          setMentions({ open: combined.length > 0, results: combined, index: 0 });
        })
        // A failed lookup falls back to the skills alone — unless this query was
        // superseded or dismissed, in which case it must stay closed.
        .catch(() => {
          if (mentionRequestRef.current !== requestId) return;
          setMentions({ open: skillResults.length > 0, results: skillResults, index: 0 });
        });
    }, 150);
  }, [closeMentions]);

  const insertMention = useCallback((result: MentionResult) => {
    const textarea = textareaRef.current;
    const caret = textarea?.selectionStart ?? draft.length;
    const before = draft.slice(0, caret).replace(MENTION_PATTERN, (_match, lead: string) => `${lead}@${result.value} `);
    const next = `${before}${draft.slice(caret)}`;
    setDraft(next);
    closeMentions();
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(before.length, before.length);
    });
  }, [closeMentions, draft, setDraft]);

  // Blue @skill tokens are painted by a pointer-free overlay while the native
  // textarea remains visible. Editing and caret placement therefore never
  // depend on the overlay being pixel-perfect.
  const skills = props.skills;
  const skillRanges = useMemo(() => skillMentionRanges(draft, [...(skills ?? []),
    ...[...blockedNames].filter((name) => !skills?.some((skill) => skill.name.toLowerCase() === name)).map((name) => ({ name }))]),
  [draft, skills, blockedNames]);
  const inspector = useSkillReferenceInspector({
    textareaRef, highlightRef, ranges: skillRanges, report: dependencyPreview.report, error: dependencyPreview.error,
    pending: Boolean(props.onAnalyzeSkillDependencies) && !dependencyPreview.report && !dependencyPreview.error,
    channel: "user", suppressed: mentions.open || workflowMenu.open || voice.view !== null,
  });
  const { flaggedNames, activeStart } = inspector;
  const { highlightedDraft, hasSkillMentions } = useMemo(() => {
    const parts: ReactNode[] = [];
    let offset = 0;
    for (const range of skillRanges) {
      const token = draft.slice(range.start, range.end);
      parts.push(draft.slice(offset, range.start));
      const blocked = flaggedNames.has(range.skill.name.toLowerCase());
      parts.push(<span key={`${range.start}:${token}`} data-skill-start={range.start}
        className={`composer-skill-token${blocked ? " is-blocked" : ""}${activeStart === range.start ? " is-inspected" : ""}`}>{token}</span>);
      offset = range.end;
    }
    parts.push(draft.slice(offset));
    // A block with pre-wrap otherwise omits the empty visual line after a
    // trailing newline, while a textarea keeps it. This sentinel exists only
    // in the aria-hidden overlay and is never added to the submitted draft.
    parts.push("\u200b");
    return { highlightedDraft: parts, hasSkillMentions: offset > 0 };
  }, [draft, skillRanges, flaggedNames, activeStart]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const resize = () => {
      resizeComposerTextarea(textarea, highlightRef.current);
      // Focus stays on the recorder controls. Follow incoming words explicitly
      // once the draft is taller than the text area's bounded height.
      if (liveDraftRef.current?.key === props.threadKey) {
        textarea.scrollTop = textarea.scrollHeight;
        syncComposerHighlight(textarea, highlightRef.current);
      }
    };
    resize();
    // Bundled/file faces can replace fallback metrics after this layout pass
    // without changing the selected font ID or draft. Reflow both input layers.
    document.fonts?.addEventListener("loadingdone", resize);
    document.fonts?.addEventListener("loadingerror", resize);
    // A binary FontFace can finish decoding before registration, in which
    // case FontFaceSet emits no loading event for its changed metrics.
    document.addEventListener("mythra-custom-fonts-changed", resize);
    return () => {
      document.fonts?.removeEventListener("loadingdone", resize);
      document.fonts?.removeEventListener("loadingerror", resize);
      document.removeEventListener("mythra-custom-fonts-changed", resize);
    };
  }, [draft, hasSkillMentions, props.chatFont, props.threadKey]);

  const canLaunchWorkflow = Boolean(selectedWorkflow && workflowAvailable
    && props.workflows?.some((workflow) => workflow.id === selectedWorkflow.id)
    && !submitting && !workflowSubmitting);
  const workflowBlockers = [
    props.hasFeedback && "feedback",
    props.attachments.length > 0 && "attachments",
    eligibleTurns.length > 0 && "queued messages",
  ].filter(Boolean).join(", ");

  // While a turn runs, one follow-up button does the saved default and
  // holding Ctrl flips it to the other action for that send. Steer needs a
  // live turn to reach; without one, every path resolves to Queue.
  const followUpDefault: FollowUpMode = props.followUpDefault === "steer" ? "steer" : "queue";
  const followUpOther: FollowUpMode = followUpDefault === "steer" ? "queue" : "steer";
  const steerAvailable = props.queueing && props.canSteer && !selectedWorkflow;
  const followUpFor = (swap: boolean): FollowUpMode => (swap ? followUpOther : followUpDefault) === "steer" && steerAvailable ? "steer" : "queue";
  const shownFollowUp = followUpFor(followUpSwapHeld);
  const followUpPreview = followUpSwapHeld && shownFollowUp !== followUpFor(false);
  // Counts label flips and default swaps so the swap icon keeps turning one
  // way and each flip replays the burst. A new thread or run starts at rest.
  const followUpSource = `${props.threadKey}\u0000${props.queueing}`;
  const [followUpMotion, setFollowUpMotion] = useState({ source: followUpSource, shown: shownFollowUp, saved: followUpDefault, burst: 0, turns: 0 });
  if (followUpMotion.source !== followUpSource || followUpMotion.shown !== shownFollowUp || followUpMotion.saved !== followUpDefault) {
    const sameRun = followUpMotion.source === followUpSource && props.queueing;
    setFollowUpMotion({
      source: followUpSource,
      shown: shownFollowUp,
      saved: followUpDefault,
      burst: !sameRun ? 0 : followUpMotion.shown !== shownFollowUp ? followUpMotion.burst + 1 : followUpMotion.burst,
      turns: followUpMotion.turns + (sameRun ? 1 : 0),
    });
  }
  // A Ctrl+primary press on the follow-up button. macOS turns it into a
  // context-menu gesture on press (the menu is blocked) and sends no click,
  // so on every platform it commits on release over the button and swallows
  // the click other platforms still send. A secondary click never sends.
  const ctrlPressRef = useRef<number | null>(null);
  const swallowClickRef = useRef(false);
  // The primary button stays one element across run start and end; only the
  // swap button comes and goes. If it leaves while focused, focus moves to
  // the primary button (or the draft when that is disabled), not the page.
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const swapFocusedRef = useRef(false);
  // React detaches this ref while the node is still in the document.
  const swapButtonRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => { if (document.activeElement === node) swapFocusedRef.current = true; };
  }, []);
  useLayoutEffect(() => {
    if (!swapFocusedRef.current) return;
    swapFocusedRef.current = false;
    const button = sendButtonRef.current;
    (button && !button.disabled ? button : textareaRef.current)?.focus();
  });

  const send = useCallback(async (mode: "default" | "steer" = "default") => {
    if (selectedWorkflow) {
      if (mode !== "default" || !canLaunchWorkflow || !props.onWorkflow) return;
      const sentFromKey = threadKeyRef.current;
      const submittedDraft = draft;
      const submittedSelection = selectedWorkflowsRef.current.get(sentFromKey);
      if (workflowSubmittingRef.current.has(sentFromKey)) return;
      cancelVoice("Voice input canceled because the draft was used to run a workflow.");
      workflowSubmittingRef.current.add(sentFromKey);
      setWorkflowSubmittingKeys(new Set(workflowSubmittingRef.current));
      closeWorkflows();
      let launched = false;
      try {
        // The parent may keep this pending while a review dialog is open.
        // A canceled review leaves both the explicit selection and note here.
        launched = await props.onWorkflow(selectedWorkflow.id, draft.trim());
      } catch {
        launched = false;
      } finally {
        workflowSubmittingRef.current.delete(sentFromKey);
        setWorkflowSubmittingKeys(new Set(workflowSubmittingRef.current));
        if (launched) {
          // A dialog may remain open while the user navigates or another
          // control replaces the draft. Only clear the exact submitted state.
          if (submittedSelection && selectedWorkflowsRef.current.get(sentFromKey) === submittedSelection) {
            selectedWorkflowsRef.current.delete(sentFromKey);
            if (threadKeyRef.current === sentFromKey) setSelectedWorkflow(null);
          }
          if (draftFor(sentFromKey) === submittedDraft) {
            if (editingCopy) clearEditingCopy(sentFromKey, editingCopy);
            if (threadKeyRef.current === sentFromKey) setDraft("");
            else persistDraft(sentFromKey, "");
          }
        }
      }
      return;
    }
    const text = draft.trim();
    // The very first thread/start has not returned an id yet, so there is no
    // durable queue to attach a second message to. Keep the draft in place
    // until that short startup window closes instead of starting a second
    // independent thread.
    if ((!text && !props.hasFeedback) || submittingRef.current.has(threadKeyRef.current) || (props.running && !props.queueing)) return;
    // A transcript arriving after this would recreate the consumed draft.
    cancelVoice("Voice input canceled because the message was sent.");
    // Capture the sending thread's key: the user may switch threads while the
    // RPC is in flight, and a failed send must restore into the ORIGINAL
    // thread's draft, not whichever thread is now visible.
    const sentFromKey = threadKeyRef.current;
    submittingRef.current.add(sentFromKey);
    setSubmittingKeys(new Set(submittingRef.current));
    closeMentions();
    closeWorkflows();
    setDraft("");
    let delivered: ComposerDelivery = false;
    try {
      // Steer only reaches a live turn; anything else queues as before.
      const steering = mode === "steer" && props.queueing && props.canSteer;
      if (!steering) markComposerSend();
      delivered = await (steering ? props.onSteer(text) : props.onSend(text));
    } catch {
      // The delivery owner reports the error. Keep this draft recoverable.
      delivered = false;
    } finally {
      submittingRef.current.delete(sentFromKey);
      setSubmittingKeys(new Set(submittingRef.current));
      if (draftStaysSent(delivered)) {
        if (editingCopy) clearEditingCopy(sentFromKey, editingCopy);
      } else if (text) {
        // Persist synchronously, just like typing and transcript admission.
        // A deferred React updater can otherwise overwrite a transcript that
        // arrived after this callback but before React processes the queue.
        const existing = draftFor(sentFromKey);
        persistDraft(sentFromKey, existing && existing !== text ? `${text}\n\n${existing}` : text);
        if (threadKeyRef.current === sentFromKey) {
          setDraftState((shown) => threadKeyRef.current === sentFromKey ? draftFor(sentFromKey) : shown);
        }
      }
    }
  }, [canLaunchWorkflow, cancelVoice, clearEditingCopy, closeMentions, closeWorkflows, draft, editingCopy, props, selectedWorkflow, setDraft]);

  const canSchedule = Boolean(props.onSchedule) && !selectedWorkflow && !submitting && !workflowSubmitting
    && Boolean(draft.trim() || props.hasFeedback);
  // Same draft lifecycle as Send: clear optimistically, restore on failure
  // into the draft the prompt was scheduled from.
  const schedule = useCallback(async (deliverAt: number): Promise<boolean> => {
    const text = draft.trim();
    if (!props.onSchedule || (!text && !props.hasFeedback) || submittingRef.current.has(threadKeyRef.current)) return false;
    cancelVoice("Voice input canceled because the message was scheduled.");
    const sentFromKey = threadKeyRef.current;
    submittingRef.current.add(sentFromKey);
    setSubmittingKeys(new Set(submittingRef.current));
    closeMentions();
    closeWorkflows();
    setDraft("");
    let scheduled = false;
    try {
      scheduled = await props.onSchedule(text, deliverAt);
    } catch {
      scheduled = false;
    } finally {
      submittingRef.current.delete(sentFromKey);
      setSubmittingKeys(new Set(submittingRef.current));
      if (scheduled) {
        if (editingCopy) clearEditingCopy(sentFromKey, editingCopy);
      } else if (text) {
        const existing = draftFor(sentFromKey);
        persistDraft(sentFromKey, existing && existing !== text ? `${text}\n\n${existing}` : text);
        if (threadKeyRef.current === sentFromKey) {
          setDraftState((shown) => threadKeyRef.current === sentFromKey ? draftFor(sentFromKey) : shown);
        }
      }
    }
    return scheduled;
  }, [cancelVoice, clearEditingCopy, closeMentions, closeWorkflows, draft, editingCopy, props, setDraft]);

  const ctrlKeyLabel = formatKeys(["Ctrl"]);
  const followUpDisabled = selectedWorkflow
    ? !canLaunchWorkflow
    : submitting || (!draft.trim() && !props.hasFeedback);
  const followUpTitle = shownFollowUp === "steer"
    ? `Send this into the active turn now · ${followUpPreview ? "Release" : "Hold"} ${ctrlKeyLabel} to queue it instead`
    : steerAvailable
      ? `Queue as the next turn · ${followUpPreview ? "Release" : "Hold"} ${ctrlKeyLabel} to steer instead`
      : "Queue as the next turn. Steer isn't available while the model finishes its response.";

  const stopLabel = props.running ? "Stop the run and its sub-agents" : props.stopLabel ?? "Stop the sub-agents still running";
  return (
    <div className="composer-stack">
      {/* The tray grows upward from the card's top edge; the card never moves (03 P5). */}
      <div className="composer-tray">
      {props.dock}
      {props.banners}
      {props.statusLine}
      {eligibleTurns.length > 0 && (
        <div className="queued-turns">
          <div className="queued-turns-heading">
            <span><ListPlus size={12} /> Next turns</span>
            <small>{eligibleTurns.length} queued</small>
          </div>
          <div className="queued-turns-list" role="list" aria-label="Queued follow-up messages">
            {queueShown.map((queuedTurn) => {
              const index = eligibleTurns.indexOf(queuedTurn);
              if (queuedTurn.editing && props.onFinishEditQueued) return (
                <div className="queued-turn editing" key={queuedTurn.id} role="listitem">
                  <span className="queued-turn-index">{index + 1}</span>
                  <QueuedTurnEditor entry={queuedTurn} index={index} onFinish={props.onFinishEditQueued} draftScope={props.editDraftScope} />
                </div>
              );
              // Nothing is running once a turn is stopped or fails, so a still
              // queued follow-up is waiting on the user rather than on a run.
              const stalled = queuedTurn.status === "queued" && !props.queueing && index === 0;
              const waitingBehindEarlier = queuedTurn.status === "queued" && !props.queueing && index > 0;
              return (
                <div className={`queued-turn ${queuedTurn.status}`} key={queuedTurn.id} role="listitem">
                  <span className="queued-turn-index">{index + 1}</span>
                  <span className="queued-turn-copy" title={queuedTurn.text}>
                    <strong>{queuedTurn.text}</strong>
                    <small>
                      {queuedTurn.status === "sending"
                        ? "Starting now…"
                        : queuedTurn.status === "failed"
                          ? queuedTurn.error || "Could not start"
                          : `${queuedTurn.deliverAt !== undefined ? `Scheduled ${formatDeliveryTime(queuedTurn.deliverAt)} · ` : ""}${queuedTurn.attachments.length ? `${queuedTurn.attachments.length} attachment${queuedTurn.attachments.length === 1 ? "" : "s"} · ` : ""}${stalled ? "Waiting — start it now or remove it" : waitingBehindEarlier ? "Waiting behind an earlier message" : "Runs after the active turn"}`}
                    </small>
                  </span>
                  {queuedTurn.status === "sending" ? (
                    <PixelWorkingMark size="md" label="Starting queued turn" />
                  ) : (
                    <span className="queued-turn-actions">
                      {props.onBeginEditQueued && props.onFinishEditQueued && (
                        <button onClick={() => props.onBeginEditQueued?.(queuedTurn.id)} title="Edit queued message" aria-label={`Edit queued message ${index + 1}`}><Pencil size={12} /></button>
                      )}
                      {index === 0 && (queuedTurn.status === "failed" || stalled) && props.onRetryQueued && (
                        <button
                          onClick={() => props.onRetryQueued?.(queuedTurn.id)}
                          title={stalled ? "Start this queued turn now" : "Retry queued turn"}
                          aria-label={`${stalled ? "Start" : "Retry"} queued message ${index + 1}`}
                        ><RotateCw size={12} /></button>
                      )}
                      {props.queueing && props.canSteer && props.onSteerQueued && (
                        <button className="steer-queued" onClick={() => props.onSteerQueued?.(queuedTurn.id)} title="Send this into the active turn now" aria-label={`Send queued message ${index + 1} to the current run now`}><CornerUpRight size={12} /></button>
                      )}
                      {props.onRemoveQueued && (
                        <button className="remove-queued" onClick={() => props.onRemoveQueued?.(queuedTurn.id)} title="Remove queued message" aria-label={`Remove queued message ${index + 1}`}><Trash2 size={12} /></button>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {queueFolds && (
            <button
              type="button"
              className="queued-turns-more"
              aria-expanded={queueExpanded}
              onClick={() => setQueueExpanded((value) => !value)}
            >
              {queueExpanded ? "Show fewer" : `+${eligibleTurns.length - queueShown.length} more`}
            </button>
          )}
        </div>
      )}
      {props.timedActions && (
        <ScheduledPrompts
          entries={scheduledTurns}
          scope="thread"
          actions={props.timedActions}
          renderEditor={(entry, index, onFinish, label) => <QueuedTurnEditor entry={entry} index={index} onFinish={onFinish} label={label} draftScope={props.editDraftScope} />}
        />
      )}
      {props.newThreadActions && (
        <ScheduledPrompts
          entries={scheduledNewThreads}
          scope="new-thread"
          actions={props.newThreadActions}
          entryDetail={props.newThreadPromptDetail}
          renderEditor={(entry, index, onFinish, label) => <QueuedTurnEditor entry={entry} index={index} onFinish={onFinish} label={label} draftScope={props.editDraftScope} />}
        />
      )}
      {props.continuationNotice}
      {editingCopy && (
        <div className="composer-edit-banner" role="status">
          <Pencil size={12} aria-hidden="true" />
          <span>Editing a copy of an earlier message. Sending adds it as a new message.</span>
          <button
            type="button"
            disabled={submitting || workflowSubmitting}
            onClick={() => {
              clearEditingCopy(props.threadKey, editingCopy);
              setDraft(editingCopy.previous);
              textareaRef.current?.focus();
            }}
          >Cancel</button>
        </div>
      )}
      {props.feedbackTray}
      {props.attachments.length > 0 && (
        <div className="composer-attachments" aria-label="Attached context">
          {props.attachments.map((item) => (
            <span key={item.path} className={item.kind}>
              <Paperclip size={12} />
              <em title={item.displayPath ?? item.path}>{item.name}</em>
              <button onClick={() => props.onRemoveAttachment(item.path)} title={`Remove ${item.name}`} aria-label={`Remove attachment ${item.name}`}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      {selectedWorkflow && (
        <div className="composer-workflow-selection">
          <span className="composer-workflow-chip"><Boxes size={12} /> {selectedWorkflow.name}
            <button type="button" onClick={removeWorkflow} disabled={workflowSubmitting} aria-label={`Remove workflow ${selectedWorkflow.name}`} title={`Remove workflow ${selectedWorkflow.name}`}><X size={12} /></button>
          </span>
          {workflowBlockers && <small className="composer-workflow-hint">Workflow paused by {workflowBlockers}. Remove the workflow chip to use Send, or clear those items to run it.</small>}
        </div>
      )}
      {props.voiceInput && (
        <VoiceInputStatus view={voice.view} message={voice.message} onStop={() => void voice.stop()} onCancel={() => voice.cancel()} onDismiss={voice.dismissMessage} onOpenSettings={props.voiceInput.onOpenSettings} />
      )}
      {props.offerProjectStarter && !draft && !props.attachments.length && !props.hasFeedback
        && !selectedWorkflow && !editingCopy && !voice.view && !props.running && !submitting && !workflowSubmitting && (
        <button
          type="button"
          className="composer-starter"
          data-ct-control="landing-action"
          title="Fill in a first question for you to edit before sending"
          onClick={() => {
            if (isVoiceInputLocked() || threadKeyRef.current !== props.threadKey || draftFor(props.threadKey)) return;
            setDraft("Explain how this project works. Point me to its main files and suggest one small improvement. Don’t change any files or run the project.");
            textareaRef.current?.focus();
          }}
        >
          <Pencil size={12} aria-hidden="true" /> Explain this project
        </button>
      )}
      <SkillDependencyNotice report={dependencyPreview.report} error={dependencyPreview.error} />
      {dependencyPreview.report && hasBlockedSkillDependencies(dependencyPreview.report) && <SkillDependencyDetails report={dependencyPreview.report} />}
      </div>
      <div ref={cardRef} className={`composer ${props.queueing ? "queueing" : ""} ${props.dropActive ? "drop-target" : ""} ${voice.view ? "voice-active" : ""}`}>
      <div className="composer-input-wrap">
        {workflowMenu.open && (
          <div className="mention-menu" id={`${mentionMenuId}-workflow`} role="listbox" aria-label="Workflow suggestions">
            {workflowMenu.results.map((workflow, index) => (
              <button
                type="button"
                key={workflow.id}
                id={`${mentionMenuId}-workflow-${index}`}
                role="option"
                aria-selected={index === workflowMenu.index}
                className={`${index === workflowMenu.index ? "active" : ""} workflow`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectWorkflow(workflow)}
              >
                <Boxes size={12} />
                <span className="mention-result-copy"><strong>{workflow.name}</strong>{workflow.description && <small>{workflow.description}</small>}</span>
                <em>Workflow</em>
              </button>
            ))}
          </div>
        )}
        {mentions.open && (
          <div className="mention-menu" id={mentionMenuId} role="listbox" aria-label="Mention suggestions">
            {mentions.results.map((result, index) => (
              <button
                key={`${result.kind}:${result.value}`}
                id={`${mentionMenuId}-${index}`}
                role="option"
                aria-selected={index === mentions.index}
                className={`${index === mentions.index ? "active" : ""} ${result.kind}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  insertMention(result);
                }}
              >
                {result.kind === "skill" ? <Boxes size={12} /> : <FileCode2 size={12} />}
                <span className="mention-result-copy">
                  <strong>{result.label}</strong>
                  {result.detail && <small>{result.detail}</small>}
                </span>
                <em>{result.kind === "skill" ? "Skill" : "File"}</em>
              </button>
            ))}
            {/* Visual key legend; the keys themselves are announced by the listbox pattern. */}
            <div className="mention-menu-hint" aria-hidden="true">
              <span><kbd>↑↓</kbd> Navigate</span>
              <span><kbd>{formatKeys(["Enter"])}</kbd> or <kbd>Tab</kbd> Insert</span>
              <span><kbd>Esc</kbd> Close</span>
            </div>
          </div>
        )}
        {hasSkillMentions && (
          <div ref={highlightRef} className="composer-input-highlight" aria-hidden="true">{highlightedDraft}</div>
        )}
        <textarea
          ref={textareaRef}
          className={hasSkillMentions ? "has-skill-mentions" : undefined}
          // Explicit so drafts keep spelling marks even inside a container
          // that opts out.
          spellCheck
          // Right-click (or the menu key / Shift+F10) opens Cut, Copy, Paste
          // and Select all; Paste goes through onPaste below (lib/editMenu.ts).
          data-edit-menu={props.threadKey}
          // The @ menu is an inline listbox the textarea drives, so the active
          // option has to be announced from here — it never takes focus itself.
          aria-autocomplete="list"
          aria-expanded={mentions.open || workflowMenu.open}
          aria-controls={workflowMenu.open ? `${mentionMenuId}-workflow` : mentions.open ? mentionMenuId : undefined}
          aria-activedescendant={workflowMenu.open
            ? workflowMenu.index >= 0 ? `${mentionMenuId}-workflow-${workflowMenu.index}` : undefined
            : mentions.open ? `${mentionMenuId}-${mentions.index}` : undefined}
          aria-describedby={inspector.describedBy}
          data-skill-inspector-open={inspector.open || undefined}
          value={draft}
          disabled={workflowSubmitting}
          readOnly={voice.view !== null}
          onSelect={(event) => inspector.handlers.onSelect(event.currentTarget)}
          onFocus={(event) => inspector.handlers.onFocus(event.currentTarget)}
          onPointerMove={inspector.handlers.onPointerMove}
          onPointerLeave={inspector.handlers.onPointerLeave}
          onChange={(event) => {
            if (props.performanceProvider) recordComposerInputToFrame(props.performanceProvider);
            setDraft(event.target.value);
            updateMentions(event.target.value, event.target.selectionStart ?? event.target.value.length);
            updateWorkflows(event.target.value, event.target.selectionStart ?? event.target.value.length);
          }}
          onPaste={(event) => {
            if (Array.from(event.clipboardData.items).some((item) => item.type.startsWith("image/"))) {
              event.preventDefault();
              props.onPasteImages(event.clipboardData.items);
            }
          }}
          onScroll={(event) => {
            syncComposerHighlight(event.currentTarget, highlightRef.current);
            inspector.handlers.onScroll();
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            // During a run Ctrl+Enter is the one-off follow-up send the button
            // is previewing, so it wins over an open @ or workflow list. Plain
            // Enter still accepts the highlighted suggestion.
            if (props.queueing && event.key === "Enter" && !event.shiftKey && followUpSwapPressed(event)) {
              event.preventDefault();
              void send(followUpFor(true) === "steer" ? "steer" : "default");
              return;
            }
            if (workflowMenu.open) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setWorkflowMenu((current) => ({
                  ...current,
                  index: event.key === "ArrowDown"
                    ? (current.index + 1) % current.results.length
                    : current.index < 0 ? current.results.length - 1 : (current.index + current.results.length - 1) % current.results.length,
                }));
                return;
              }
              if (event.key === "Enter" && !event.shiftKey && workflowMenu.index >= 0) {
                event.preventDefault();
                selectWorkflow(workflowMenu.results[workflowMenu.index]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                closeWorkflows();
                return;
              }
            }
            const mentionAction = mentionKeyAction(event, mentions.open, mentions.results.length);
            if (mentionAction === "next" || mentionAction === "previous") {
              event.preventDefault();
              setMentions((current) => ({ ...current, index: nextMentionIndex(current.index, current.results.length, mentionAction) }));
              return;
            }
            if (mentionAction === "accept") {
              const result = mentions.results[mentions.index] ?? mentions.results[0];
              event.preventDefault();
              if (result) insertMention(result);
              return;
            }
            if (mentionAction === "close") {
              event.preventDefault();
              closeMentions();
              return;
            }
            if (mentionAction === "close-and-pass") {
              // Shift+Tab: leave the draft exactly as typed and let focus move back.
              closeMentions();
              return;
            }
            if (inspector.handlers.onKeyDown(event)) {
              closeMentions();
              closeWorkflows();
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send(followUpFor(followUpSwapPressed(event)) === "steer" ? "steer" : "default");
            }
          }}
          onBlur={(event) => { closeMentions(); closeWorkflows(); inspector.handlers.onBlur(event); }}
          placeholder={props.placeholder}
          aria-label="Message"
          rows={1}
        />
        {inspector.inspector}
      </div>
      {/* One 28px control bar (03 P1). Start: attach, model, reasoning.
          End: access, sub-agents, context, voice, schedule, stop, send. */}
      <div ref={barRef} className="composer-bar">
        <div className="composer-bar-start">
          {props.attach}
          {props.modelControls}
        </div>
        <div className="composer-bar-end">
          <div className="composer-controls">{props.controls}</div>
          {props.context}
          {props.voiceInput && (
            <VoiceInputButton
              view={voice.view}
              disabled={workflowSubmitting || submitting || (props.running && !props.queueing)}
              onStart={() => {
                // Workflow acceptance consumes this draft asynchronously. The
                // textarea stays disabled until it settles; dictation must
                // obey the same admission, including before React rerenders.
                if (workflowSubmittingRef.current.has(threadKeyRef.current) || submittingRef.current.has(threadKeyRef.current) || (props.running && !props.queueing)) return;
                void voice.start();
              }}
              onStop={() => void voice.stop()}
              onCancel={() => voice.cancel()}
            />
          )}
          {props.onSchedule && (canSchedule || scheduleOpen) && (
            <button
              ref={scheduleButtonRef}
              type="button"
              className="schedule-button"
              onClick={() => setScheduleOpen((open) => !open)}
              aria-haspopup="dialog"
              aria-expanded={scheduleOpen}
              aria-label="Schedule this prompt"
              title="Schedule this prompt for a later time"
            >
              <CalendarClock size={16} aria-hidden="true" />
            </button>
          )}
          {scheduleOpen && props.onSchedule && (
            <TimedPromptPicker
              anchorRef={scheduleButtonRef}
              onAnchorGone={() => {
                if (threadKeyRef.current === props.threadKey && !isVoiceInputLocked()) textareaRef.current?.focus();
              }}
              title="Schedule prompt"
              submitLabel="Schedule"
              contextLabel={props.scheduleContextLabel}
              onSubmit={schedule}
              onClose={() => setScheduleOpen(false)}
            />
          )}
          {/* Stop is always the left item of the pair, so send never moves under the pointer. */}
          {(props.running || props.childrenRunning) && (
            <button
              type="button"
              className="stop-button"
              onClick={props.onStop}
              title={`${stopLabel} (${formatShortcut("stop")})`}
              aria-label={stopLabel}
              aria-keyshortcuts={isMacPlatform() ? "Meta+." : "Control+."}
            >
              <Square size={12} fill="currentColor" aria-hidden="true" />
            </button>
          )}
          {/* One wrapper and one primary button for both states, so a run
              ending keeps the button (and its focus) instead of replacing it.
              Idle, the wrapper is display: contents. */}
          <div
            className={props.queueing ? `follow-up-split${props.onFollowUpDefaultChange ? " has-swap" : ""}` : "send-slot"}
            data-mode={props.queueing ? shownFollowUp : undefined}
            data-preview={(props.queueing && followUpPreview) || undefined}
            style={props.queueing ? { "--follow-up-turns": followUpMotion.turns } as CSSProperties : undefined}
          >
            <button
              ref={sendButtonRef}
              type="button"
              className={props.queueing ? "send-button queue-button follow-up-button" : `send-button ${willQueue ? "queue-button" : ""}`}
              data-ct-control="send"
              data-mode={props.queueing ? shownFollowUp : undefined}
              onPointerDown={(event) => {
                swallowClickRef.current = false;
                ctrlPressRef.current = null;
                if (!props.queueing || event.button !== 0) return;
                setFollowUpSwapHeld(followUpSwapPressed(event));
                if (event.ctrlKey) ctrlPressRef.current = event.pointerId;
              }}
              onPointerUp={(event) => {
                if (ctrlPressRef.current !== event.pointerId || event.button !== 0) return;
                ctrlPressRef.current = null;
                swallowClickRef.current = true;
                if (!followUpDisabled) void send(followUpFor(followUpSwapPressed(event)) === "steer" ? "steer" : "default");
              }}
              // Dragging away cancels, as it does for a normal click.
              onPointerLeave={() => { ctrlPressRef.current = null; }}
              onPointerCancel={() => { ctrlPressRef.current = null; }}
              onContextMenu={(event) => { if (props.queueing) event.preventDefault(); }}
              onClick={(event) => {
                // Keyboard activation (detail 0) never follows a Ctrl press.
                if (swallowClickRef.current && event.detail !== 0) {
                  swallowClickRef.current = false;
                  return;
                }
                swallowClickRef.current = false;
                void send(props.queueing && followUpFor(followUpSwapPressed(event)) === "steer" ? "steer" : "default");
              }}
              disabled={props.queueing ? followUpDisabled : selectedWorkflow
                ? !canLaunchWorkflow
                : submitting || (!draft.trim() && !props.hasFeedback) || props.running}
              aria-label={selectedWorkflow ? `Run workflow ${selectedWorkflow.name}` : props.queueing ? shownFollowUp === "steer" ? "Steer: send this into the current run now" : "Queue: send after this run" : willQueue ? "Queue: send after this run" : props.hasFeedback ? "Send feedback and optional prompt" : "Send"}
              title={selectedWorkflow ? `Run workflow ${selectedWorkflow.name}` : props.queueing ? followUpTitle : willQueue ? "Queue as the next turn" : props.running ? "Wait for the first turn to start" : props.hasFeedback ? "Send feedback and optional prompt" : "Send"}
            >
              {props.queueing ? <>
                <span className="follow-up-labels" aria-hidden="true">
                  <span className="follow-up-label" data-label="queue"><ListPlus size={14} /><span>Queue</span></span>
                  <span className="follow-up-label" data-label="steer"><CornerUpRight size={14} /><span>Steer</span></span>
                </span>
                {followUpMotion.burst > 0 && <span key={followUpMotion.burst} className="follow-up-burst" aria-hidden="true" />}
              </> : willQueue ? <><ListPlus size={14} aria-hidden="true" /><span>Queue</span></> : <ArrowUp size={16} aria-hidden="true" />}
            </button>
            {props.queueing && props.onFollowUpDefaultChange && (
              <button
                ref={swapButtonRef}
                type="button"
                className="follow-up-swap"
                // Keep the caret in the draft so Enter still sends.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => props.onFollowUpDefaultChange?.(followUpOther)}
                aria-label={`Make ${followUpOther === "steer" ? "Steer" : "Queue"} the default`}
                title={`Make ${followUpOther === "steer" ? "Steer" : "Queue"} the default while a run is working · Hold ${ctrlKeyLabel} to use the other one for a single message`}
              >
                <ArrowRightLeft size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
});

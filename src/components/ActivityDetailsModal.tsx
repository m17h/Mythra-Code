import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, Check, ChevronDown, ChevronRight, ChevronUp, CircleDashed, CircleDot, Ellipsis, FileDiff, FoldVertical, Gauge, GitCommitHorizontal, GitPullRequest, ListChecks, MessageSquareText, Sparkles, Square, TriangleAlert, UsersRound, X, type LucideIcon } from "lucide-react";
import type { Activity, ChatMessage } from "../types";
import type { CompactWorkEntry, CompactWorkState } from "../lib/compactActivity";
import { adoptPortalTheme, effectiveZoom } from "../lib/floatingLayer";
import { prefersReducedMotion } from "../lib/flipRoster";
import { describeStep, stepFailed, type StepKind } from "../lib/stepKinds";
import { containTab, useModalFocus } from "../hooks/useModalFocus";
import { useTimelineEnvironment } from "./TimelineEnvironment";
import { TimelineProjectRoot } from "./TimelineProjectRoot";
import { SETTLED_ACTIVITY_LABELS, UNCONFIRMED_ACTIVITY_LABEL, type ActivityStatusCategory } from "./ActivityStatus";
import { Button, IconButton, Menu, MenuItem, PixelStatus, SearchField } from "./ui";
import { DiffCounts, StepRow, factParts, openInChanges, workFacts, type StepContext } from "./WorkLog";
import { TimelineRunReview } from "./TimelineRunReview";
import { InfoPopover } from "./InfoPopover";
import { usedSkillsForRun } from "../lib/skillUsage";
import { isMythraNoticeMessage } from "../lib/userMessageEcho";
import { coordinationRecord, presentManagedAgentActivities } from "../lib/managedAgentActivity";
import { CoordinationPresentation, CoordinationReceipt, CoordinationRoute, CoordinationState } from "./CoordinationRoute";
import "./ActivityDetailsModal.css";

/** Searchable text for one transcript entry, shared with timeline search. */
export function workEntrySearchText(entry: CompactWorkEntry): string {
  if (entry.kind === "message") return [entry.value.text,
    ...(entry.value.questions?.flatMap((question) => [question.title, ...(question.options ?? [])]) ?? [])].join(" ");
  if (entry.kind === "activity") return `${entry.value.title} ${entry.value.detail ?? ""}`;
  return entry.value.map((activity) => `${activity.title} ${activity.detail ?? ""}`).join(" ");
}

type ActivityStep =
  | { id: string; kind: "message"; value: ChatMessage }
  | { id: string; kind: "activity"; value: Activity }
  | { id: string; kind: "spawns"; value: Activity[] };

/** Flatten grouped tool runs so every operation is its own readable step. */
function stepsFor(entries: readonly CompactWorkEntry[]): ActivityStep[] {
  const activities = entries.flatMap((entry) => entry.kind === "message" ? [] : entry.kind === "activity" ? [entry.value] : entry.value);
  const displayed = presentManagedAgentActivities(activities);
  const rows = new Map(displayed.map((activity) => [activity.id, activity]));
  const steps: ActivityStep[] = [];
  const append = (source: Activity) => {
    const activity = rows.get(source.id);
    if (activity) steps.push({ id: activity.id, kind: "activity", value: activity });
  };
  for (const entry of entries) {
    if (entry.kind === "message") steps.push({ id: entry.value.id, kind: "message", value: entry.value });
    else if (entry.kind === "activity" && entry.value.kind === "agent" && entry.value.agent?.action === "spawn") {
      // A lone dispatch keeps its relay card and Open/Stop controls.
      const activity = rows.get(entry.value.id);
      if (activity) steps.push({ id: activity.id, kind: "spawns", value: [activity] });
    } else if (entry.kind === "activity") append(entry.value);
    else if (entry.kind === "spawns") {
      const values = entry.value.flatMap((activity) => rows.has(activity.id) ? [rows.get(activity.id)!] : []);
      if (values[0]) steps.push({ id: values[0].id, kind: "spawns", value: values });
    }
    else for (const activity of entry.value) append(activity);
  }
  return steps;
}

function stepSearchText(step: ActivityStep): string {
  if (step.kind === "message") return workEntrySearchText({ kind: "message", value: step.value });
  if (step.kind === "activity") return `${step.value.title} ${step.value.detail ?? ""} ${coordinationRecord(step.value)?.receiptDetail ?? ""}`;
  return step.value.map((activity) => `${activity.title} ${activity.detail ?? ""} ${coordinationRecord(activity)?.receiptDetail ?? ""}`).join(" ");
}

const STATUS_WORDS: Record<string, string> = {
  inProgress: "Running", running: "Running", started: "Running", starting: "Starting", pending: "Pending",
  completed: "Done", succeeded: "Done", success: "Done", failed: "Failed", error: "Failed",
  interrupted: "Stopped", cancelled: "Cancelled", declined: "Declined",
};

function statusWord(status?: string): string | undefined {
  return status ? STATUS_WORDS[status] ?? status : undefined;
}

function statusTone(status?: string): "live" | "bad" | "stopped" | "" {
  if (status === "inProgress" || status === "running" || status === "started" || status === "starting" || status === "pending") return "live";
  if (status === "failed" || status === "error") return "bad";
  if (status === "interrupted" || status === "cancelled" || status === "declined") return "stopped";
  return "";
}

const STATE_MARKS: Record<Exclude<CompactWorkState, "running">, LucideIcon> = {
  completed: Check, failed: TriangleAlert, partial: CircleDot, interrupted: Square, unknown: ListChecks,
};

/** Kind filters in the window's header (P13); each lists only when present. */
type StepFilter = "all" | "commands" | "edits" | "reads" | "thinking" | "messages" | "agents" | "failed";

const FILTER_LABELS: Record<Exclude<StepFilter, "all">, string> = {
  commands: "Commands", edits: "Edits", reads: "Reads", thinking: "Thinking", messages: "Messages", agents: "Agents", failed: "Failed",
};

const KIND_FILTER: Partial<Record<StepKind, StepFilter>> = {
  command: "commands", edit: "edits", create: "edits", delete: "edits", read: "reads", search: "reads", web: "reads",
  thought: "thinking", agent: "agents", plan: "agents",
};

function stepFilters(step: ActivityStep): StepFilter[] {
  if (step.kind === "message") return ["messages"];
  if (step.kind === "spawns") return ["agents"];
  const kind = KIND_FILTER[describeStep(step.value).kind];
  const filters: StepFilter[] = kind ? [kind] : [];
  if (stepFailed(step.value)) filters.push("failed");
  return filters;
}

export interface ActivityDetailsRun {
  /** Original transcript entries for the whole logical run, in order. */
  entries: readonly CompactWorkEntry[];
  state: CompactWorkState;
  /** Live semantic status (never a decorative phrase). */
  label?: string;
  category?: ActivityStatusCategory;
  /** Settled lead, e.g. "Worked for 3m 4s"; the window adds the run's facts after it. */
  lead?: string;
  /** The provider went idle before confirming the turn finished. */
  unconfirmed?: boolean;
}

export interface ActivityDetailsModalProps {
  run: ActivityDetailsRun;
  /** Item ids already shown in chat; drawn as context, not hidden work. */
  visibleIds?: ReadonlySet<string>;
  /** Step to bring into view on open (the clicked group or a search hit). */
  focusId?: string;
  searchQuery?: string;
  /** Element whose theme and scale a fallback overlay should adopt. */
  sourceRef: RefObject<HTMLElement | null>;
  renderMessage: (message: ChatMessage) => ReactNode;
  renderSubAgents: (activities: Activity[]) => ReactNode;
  onAnswerQuestion?: (message: ChatMessage) => void;
  /** "navigate" when an action in the window leads elsewhere (Tools, Checkpoints): focus stays there. */
  onClose: (reason?: "navigate") => void;
}

function supportsModalDialog(): boolean {
  return typeof HTMLDialogElement !== "undefined"
    && typeof HTMLDialogElement.prototype.showModal === "function"
    && typeof HTMLDialogElement.prototype.close === "function";
}

const FOLLOW_THRESHOLD_PX = 32;

function stepElement(region: HTMLElement | null, id: string | undefined): HTMLElement | null {
  if (!region || !id) return null;
  for (const element of region.querySelectorAll<HTMLElement>("[data-step-id]")) {
    if (element.dataset.stepId === id) return element;
  }
  return null;
}

function oneLine(text: string, max = 200): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The step rows' context plus the chat renderers for messages and sub-agent cards. */
interface WindowStepContext extends StepContext {
  renderMessage: (message: ChatMessage) => ReactNode;
  renderSubAgents: (activities: Activity[]) => ReactNode;
}

const ActivityStepRow = memo(function ActivityStepRow({ step, inChat, match, current, target, context, onAnswerQuestion }: {
  step: ActivityStep;
  inChat: boolean;
  match: boolean;
  current: boolean;
  target: boolean;
  context: WindowStepContext;
  onAnswerQuestion?: (message: ChatMessage) => void;
}) {
  const [open, setOpen] = useState(match || target);
  useEffect(() => { if (match) setOpen(true); }, [match]);
  const flags = `${current ? " is-current-match" : ""}${target ? " is-target" : ""}${inChat ? " in-chat" : ""}`;
  const matchClass = match ? " is-match" : "";

  if (step.kind === "spawns") {
    return <li className={`worklog-step kind-agent${matchClass}${flags}`} data-step-id={step.id}>
      <span className="worklog-step-icon" aria-hidden="true"><UsersRound size={14} /></span>
      <div className="worklog-step-card">{context.renderSubAgents(step.value)}
        {step.value.map((activity) => {
          const detail = coordinationRecord(activity)?.receiptDetail;
          return detail ? <CoordinationReceipt key={activity.id} detail={detail} reveal={match}
            subject={step.value.length > 1 ? activity.agent?.task || activity.title : undefined} /> : null;
        })}
      </div>
    </li>;
  }

  if (step.kind === "message") {
    const message = step.value;
    const notice = isMythraNoticeMessage(message);
    const user = message.role === "user" && !notice;
    const question = Boolean(message.questions?.length);
    const label = notice ? "Mythra Code" : user ? "You" : question ? "Question" : message.phase === "final" ? "Answer" : "Update";
    // The prompt and an answer already in chat are one line each; the
    // agent's updates and questions read in full, at chat size.
    const oneLiner = !message.streaming && !question && (user || notice || (inChat && message.phase === "final"));
    const preview = notice ? "Continued the parent" : oneLine(message.text) || "(empty)";
    const expanded = !oneLiner || open;
    return <li className={`worklog-step kind-message ${user ? "from-user" : "from-agent"}${expanded && oneLiner ? " is-open" : ""}${matchClass}${flags}`} data-step-id={step.id}>
      {oneLiner && !notice
        ? <button type="button" className="worklog-step-row" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          <span className="worklog-step-icon" aria-hidden="true"><MessageSquareText size={14} /></span>
          <span className="worklog-step-verb">{label}</span>
          <span className="worklog-step-object prose">{preview}</span>
          {inChat && !user && <span className="worklog-step-meta"><span className="worklog-chip">In chat</span></span>}
          <ChevronRight className="worklog-step-chevron" size={12} aria-hidden="true" />
        </button>
        : <div className="worklog-step-row">
          <span className="worklog-step-icon" aria-hidden="true"><MessageSquareText size={14} /></span>
          <span className="worklog-step-verb">{label}</span>
          {notice && <span className="worklog-step-object prose">{preview}</span>}
          <span className="worklog-step-meta">
            {message.streaming && <span className="worklog-chip tone-live">Writing</span>}
            {inChat && !user && !message.streaming && <span className="worklog-chip">In chat</span>}
          </span>
        </div>}
      {expanded && !notice && <div className="worklog-step-detail activity-step-message">{context.renderMessage(message)}</div>}
      {question && onAnswerQuestion && (
        <div className="worklog-step-detail"><Button variant="secondary" size="sm" onClick={() => onAnswerQuestion(message)}>Answer in chat</Button></div>
      )}
    </li>;
  }

  const activity = step.value;
  if (activity.kind === "compaction") {
    return <li className={`worklog-step kind-compaction${matchClass}${flags}`} data-step-id={step.id}>
      <div className="worklog-step-row">
        <span className="worklog-step-icon" aria-hidden="true"><FoldVertical size={14} /></span>
        <span className="worklog-step-verb">{activity.title}</span>
        {activity.detail && <span className="worklog-step-object prose">{activity.detail}</span>}
      </div>
    </li>;
  }
  const coordination = coordinationRecord(activity);
  if (coordination) {
    const word = statusWord(activity.status);
    const tone = statusTone(activity.status);
    const chip = word && tone ? <span className={`worklog-chip tone-${tone}`}>{word}</span> : null;
    return <CoordinationPresentation activity={activity} record={coordination}>
      <li className={`worklog-step kind-agent${tone === "bad" ? " is-failed" : ""}${matchClass}${flags}`} data-step-id={step.id}>
        <div className="worklog-step-row">
          <span className="worklog-step-icon" aria-hidden="true"><UsersRound size={14} /></span>
          <span className="worklog-step-verb">Agent</span>
          <span className="worklog-step-object prose">{activity.title}</span>
          <span className="worklog-step-meta">
            <CoordinationState fallback={chip} render={(state) => <span className={`worklog-chip tone-${state.tone || "quiet"}`}>{state.label}</span>} />
          </span>
        </div>
        <div className="worklog-step-detail">
          <CoordinationRoute />
          {coordination.receiptDetail && <CoordinationReceipt detail={coordination.receiptDetail} reveal={match} />}
        </div>
      </li>
    </CoordinationPresentation>;
  }
  // Thinking is the readable account of the work, so it opens expanded.
  return <StepRow id={step.id} activity={activity} match={match} context={context}
    defaultOpen={target || activity.kind === "reasoning"} flags={flags} />;
}, (previous, next) => previous.inChat === next.inChat && previous.match === next.match
  && previous.current === next.current && previous.target === next.target && previous.context === next.context
  && previous.onAnswerQuestion === next.onAnswerQuestion && sameStep(previous.step, next.step));

/** Steps are rebuilt per update; their transcript objects keep identity. */
function sameStep(left: ActivityStep, right: ActivityStep): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "spawns") {
    const values = (right as typeof left).value;
    return left.value.length === values.length && left.value.every((activity, index) => activity === values[index]);
  }
  return left.value === right.value;
}

function costLabel(cost: number) {
  if (cost > 0 && cost < 0.001) return "<$0.001";
  return `$${cost.toFixed(cost < 0.1 ? 3 : 2)}`;
}

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

/** The run's provider turn id; several (legacy recovery) means none, so no snapshot is guessed. */
function runTurnId(entries: readonly CompactWorkEntry[]): string | undefined {
  const turnIds = new Set<string>();
  for (const item of entries) {
    const values = item.kind === "message" || item.kind === "activity" ? [item.value] : item.value;
    for (const value of values) if (value.turnId) turnIds.add(value.turnId);
  }
  return turnIds.size === 1 ? [...turnIds][0] : undefined;
}

/** Above the steps of a settled run: its project checks and (on another computer) the saved before/after diff. */
function RunRecord({ entries }: { entries: readonly CompactWorkEntry[] }) {
  const { SavedRunDiff } = useTimelineEnvironment();
  const turnId = useMemo(() => runTurnId(entries), [entries]);
  const checks = useMemo(() => entries.flatMap((item) => item.kind === "message" ? [] : item.kind === "activity" ? [item.value] : item.value)
    .filter((activity) => activity.projectCheck), [entries]);
  if (!checks.length && !(SavedRunDiff && turnId)) return null;
  return <section className="activity-details-record" aria-label="Run record">
    {checks.length > 0 && <ul className="activity-details-checks" aria-label="Project checks">
      {checks.map((step) => {
        const result = step.projectCheck!;
        const passed = result.status === "passed";
        return <li key={step.id} className={passed ? "is-pass" : "is-fail"}>
          {passed ? <Check size={12} aria-hidden="true" /> : <TriangleAlert size={12} aria-hidden="true" />}
          <span>{passed ? "Check passed" : `Check ${result.status}`}{result.exitCode !== null && !passed ? ` · exit ${result.exitCode}` : ""}</span>
          {step.detail && <code title={step.detail}>{step.detail}</code>}
        </li>;
      })}
    </ul>}
    {SavedRunDiff && turnId && <SavedRunDiff key={turnId} turnId={turnId} />}
  </section>;
}

/** What to do after a run: its saved diff, its cost, Review changes and the next steps. Each leaves the window. */
function RunFooter({ entries, facts, state, onNavigate }: {
  entries: readonly CompactWorkEntry[];
  facts: ReturnType<typeof workFacts>;
  state: CompactWorkState;
  onNavigate: () => void;
}) {
  const review = useContext(TimelineRunReview);
  const root = useContext(TimelineProjectRoot);
  const turnId = useMemo(() => runTurnId(entries), [entries]);
  const snapshots = useMemo(() => review && turnId
    ? review.checkpoints.filter((item) => item.threadId === review.threadId && item.turnId === turnId
      && item.beforeCommit && item.afterCommit && item.workspacePath && item.status !== "safety")
    : [], [review, turnId]);
  const snapshot = snapshots.length === 1 ? snapshots[0] : null;
  const cost = review?.estimates?.find((estimate) => estimate.turnId === turnId)?.cost;
  const canReview = Boolean(root) && facts.files > 0 && state !== "interrupted";
  if (!review && !canReview) return null;
  const leave = (action: () => void) => () => { onNavigate(); action(); };
  return <footer className="activity-details-footer">
    {snapshot && review && <Button variant="ghost" size="sm" icon={FileDiff} disabled={review.busy} onClick={leave(() => review.review(snapshot))}
      title={snapshot.overlappingRun ? "Another task shared this folder. Its changes may be included." : "Open this run’s before-and-after diff and restore options in Checkpoints"}>
      Saved diff{snapshot.changedFiles !== undefined ? ` · ${plural(snapshot.changedFiles, "file")}` : ""}
      {snapshot.additions !== undefined && snapshot.deletions !== undefined ? <DiffCounts added={snapshot.additions} removed={snapshot.deletions} /> : null}
    </Button>}
    {cost != null && <span className="activity-details-cost ui-num" title="API-equivalent estimate for usage attributed to this turn. Separately metered sub-agents are excluded.">Main turn · {costLabel(cost)} estimated</span>}
    <span className="activity-details-footer-end">
      {review && <Menu label="More for this run" placement="top" align="end"
        trigger={(props) => <IconButton {...props} size="sm" icon={Ellipsis} label="More for this run" />}>
        <MenuItem icon={GitCommitHorizontal} onSelect={leave(() => review.open("commit"))}>Commit current changes…</MenuItem>
        <MenuItem icon={GitPullRequest} onSelect={leave(() => review.open("pulls"))}>Pull request</MenuItem>
        <MenuItem icon={Gauge} onSelect={leave(() => review.open("usage"))}>Thread usage</MenuItem>
      </Menu>}
      {canReview && <Button variant="secondary" size="sm" iconAfter={ChevronRight} onClick={leave(() => openInChanges())}
        title="Open Tools › Changes. It shows the files as they are now, which can include later edits.">Review changes</Button>}
    </span>
  </footer>;
}

const SHELL_ATTRIBUTES = ["data-theme", "data-color-scheme", "data-custom-theme", "data-theme-motion", "data-chat-font", "data-claude-logo", "data-cursor-logo"];

/** Safari 13 has neither native modal dialogs nor inert. Keep the overlay out
 * of transcript clipping and contain background interaction without either. */
function FallbackLayer({ sourceRef, labelledBy, onClose, children, frameRef }: {
  sourceRef: RefObject<HTMLElement | null>;
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  frameRef: RefObject<HTMLDivElement | null>;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useModalFocus(frameRef, true);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const source = sourceRef.current;
    if (!layer || !source) return;
    const sync = () => {
      adoptPortalTheme(layer, source);
      // The steps' styles are scoped to the themed shell; outside it (this
      // layer lives on <body>) an inner shell carries the same attributes.
      const shell = source.closest(".app-shell");
      const inner = shellRef.current;
      if (shell && inner) for (const name of SHELL_ATTRIBUTES) {
        const value = shell.getAttribute(name);
        if (value === null) inner.removeAttribute(name); else inner.setAttribute(name, value);
      }
      const zoom = effectiveZoom(layer);
      layer.style.setProperty("--ui-scale", String(zoom));
      layer.style.width = `${window.innerWidth / zoom}px`;
      layer.style.height = `${window.innerHeight / zoom}px`;
    };
    sync();
    const themeObserver = new MutationObserver(sync);
    const shell = source.closest(".app-shell");
    if (shell) themeObserver.observe(shell, { attributes: true });
    window.addEventListener("resize", sync);
    return () => {
      themeObserver.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [sourceRef]);
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const hidden = new Map<Element, string | null>();
    const hideBackground = () => {
      for (const sibling of document.body.children) {
        if (sibling === layer || hidden.has(sibling)) continue;
        hidden.set(sibling, sibling.getAttribute("aria-hidden"));
        sibling.setAttribute("aria-hidden", "true");
      }
    };
    hideBackground();
    const bodyObserver = new MutationObserver(hideBackground);
    bodyObserver.observe(document.body, { childList: true });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const inside = (target: EventTarget | null) => target instanceof Node && layer.contains(target);
    const retainFocus = (event: FocusEvent) => {
      if (!inside(event.target)) frameRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
    };
    const blockBackground = (event: Event) => {
      if (inside(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const pointerEvents = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "touchstart"] as const;
    for (const type of pointerEvents) document.addEventListener(type, blockBackground, { capture: true, passive: false });
    document.addEventListener("focusin", retainFocus, true);
    return () => {
      bodyObserver.disconnect();
      for (const type of pointerEvents) document.removeEventListener(type, blockBackground, true);
      document.removeEventListener("focusin", retainFocus, true);
      for (const [element, value] of hidden) {
        if (value === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", value);
      }
      document.body.style.overflow = previousOverflow;
    };
  }, [frameRef]);
  // The shared --scrim and 6px blur on every platform (ActivityDetailsModal.css).
  return createPortal(<div ref={layerRef} className="activity-details-fallback" onClick={(event) => {
    event.stopPropagation();
    if (event.target === event.currentTarget) onClose();
  }}>
    <div ref={frameRef} className="activity-details-dialog activity-details-dialog-fallback" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
      <div ref={shellRef} className="app-shell activity-details-shell">{children}</div>
    </div>
  </div>, document.body);
}

/** Steps mounted at once. Every step stays searchable; only rendering
 * (including Markdown parsing) is bounded, like the timeline's suffix. */
export const ACTIVITY_STEP_WINDOW = 60;

/** Mounted step range; `end: null` tracks the live end of the run. */
interface StepRange { start: number; end: number | null }

function latestRange(length: number): StepRange {
  return { start: Math.max(0, length - ACTIVITY_STEP_WINDOW), end: null };
}

function rangeAround(index: number, length: number): StepRange {
  if (index < 0 || index >= length - ACTIVITY_STEP_WINDOW) return latestRange(length);
  const start = Math.max(0, index - Math.floor(ACTIVITY_STEP_WINDOW / 3));
  return { start, end: start + ACTIVITY_STEP_WINDOW };
}

type ScrollRequest = { kind: "end"; behavior: ScrollBehavior } | { kind: "step"; id: string; block: ScrollLogicalPosition };

/**
 * The full record of one logical run, in an in-app window about the size of
 * Settings. It follows live work only while the reader stays at the end, owns
 * every key while open (Escape never reaches the app's stop-turn shortcut),
 * and mounts a bounded window of steps only while open.
 */
export function ActivityDetailsModal({
  run, visibleIds, focusId, searchQuery, sourceRef, renderMessage, renderSubAgents, onAnswerQuestion, onClose,
}: ActivityDetailsModalProps) {
  const titleId = useId();
  const nativeDialog = useMemo(supportsModalDialog, []);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fallbackRef = useRef<HTMLDivElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const requestClose = useCallback(() => closeRef.current(), []);
  const live = run.state === "running";
  const followingRef = useRef(live && !focusId);
  // Scroll positions this window set itself, so only the reader's own
  // scrolling (wheel, keys, touch, scrollbar drag or track click) stops follow.
  const ownScrollTopRef = useRef<number | null>(null);
  const smoothScrollRef = useRef(false);
  const [showLatest, setShowLatest] = useState(false);
  const allSteps = useMemo(() => stepsFor(run.entries), [run.entries]);
  const [kindFilter, setKindFilter] = useState<StepFilter>("all");
  const [textFilter, setTextFilter] = useState("");
  const filterText = textFilter.trim().toLowerCase();
  const filterCounts = useMemo(() => {
    const counts = new Map<StepFilter, number>();
    for (const step of allSteps) for (const filter of stepFilters(step)) counts.set(filter, (counts.get(filter) ?? 0) + 1);
    return counts;
  }, [allSteps]);
  // Filtering narrows what the window lists; windowing, search and follow
  // then work on the narrowed list exactly as on the whole run.
  const steps = useMemo(() => kindFilter === "all" && !filterText ? allSteps : allSteps.filter((step) =>
    (kindFilter === "all" || stepFilters(step).includes(kindFilter))
    && (!filterText || stepSearchText(step).toLowerCase().includes(filterText))), [allSteps, filterText, kindFilter]);
  const filtering = steps !== allSteps;
  const root = useContext(TimelineProjectRoot);
  const DetailWrapper = useTimelineEnvironment().ActivityDetail;
  const stepContext = useMemo<WindowStepContext>(() => ({ live, canOpenFiles: Boolean(root), DetailWrapper, renderMessage, renderSubAgents }),
    [DetailWrapper, live, renderMessage, renderSubAgents, root]);
  const facts = useMemo(() => workFacts(run.entries), [run.entries]);
  const usedSkills = useMemo(() => usedSkillsForRun(run.entries), [run.entries]);

  const query = searchQuery?.trim().toLowerCase() ?? "";
  const matches = useMemo(() => query
    ? steps.flatMap((step, index) => stepSearchText(step).toLowerCase().includes(query) ? [index] : [])
    : [], [query, steps]);
  const matchIds = useMemo(() => new Set(matches.map((index) => steps[index].id)), [matches, steps]);
  const [matchCursor, setMatchCursor] = useState(() => {
    const focusIndex = focusId ? steps.findIndex((step) => step.id === focusId) : -1;
    const first = matches.findIndex((index) => index >= focusIndex);
    return first < 0 ? 0 : first;
  });
  const currentMatchId = matches.length ? steps[matches[Math.min(matchCursor, matches.length - 1)]]?.id : undefined;
  const [targetId, setTargetId] = useState(currentMatchId ?? focusId);
  const [range, setRange] = useState<StepRange>(() => {
    const initial = rangeAround(targetId ? steps.findIndex((step) => step.id === targetId) : -1, steps.length);
    return !followingRef.current && initial.end === null ? { ...initial, end: steps.length } : initial;
  });
  const scrollRequestRef = useRef<ScrollRequest | null>(targetId
    ? { kind: "step", id: targetId, block: currentMatchId ? "center" : "start" }
    : followingRef.current ? { kind: "end", behavior: "auto" } : null);
  const anchorRef = useRef<{ id: string; top: number } | null>(null);

  const start = Math.min(range.start, latestRange(steps.length).start);
  const end = range.end === null ? steps.length : Math.min(range.end, steps.length);
  const mounted = steps.slice(start, end);
  const hasLater = end < steps.length;

  const setOwnScrollTop = (region: HTMLElement, top: number) => {
    const before = region.scrollTop;
    region.scrollTop = top;
    // No scroll event follows an unchanged position; never leave it pending.
    ownScrollTopRef.current = region.scrollTop === before ? null : region.scrollTop;
  };

  const pinToEnd = useCallback((behavior: ScrollBehavior = "auto") => {
    const region = regionRef.current;
    if (!region) return;
    if (behavior === "smooth" && typeof region.scrollTo === "function") {
      smoothScrollRef.current = true;
      region.scrollTo({ top: region.scrollHeight, behavior });
    } else {
      const before = region.scrollTop;
      region.scrollTop = region.scrollHeight;
      ownScrollTopRef.current = region.scrollTop === before ? null : region.scrollTop;
    }
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!nativeDialog || !dialog) return;
    // The native top layer escapes transcript clipping and supplies modal
    // containment plus focus restoration without a second focus trap.
    if (!dialog.open) dialog.showModal();
    regionRef.current?.focus({ preventScroll: true });
    return () => { if (dialog.open) dialog.close(); };
  }, [nativeDialog]);

  // Keys aimed outside the dialog (focus can fall to <body> after a click on
  // plain text) must never trigger app shortcuts such as stop-turn, new
  // thread, palette, search or Settings while this window is open.
  useEffect(() => {
    const guard = (event: KeyboardEvent) => {
      const frame = nativeDialog ? dialogRef.current : fallbackRef.current;
      if (frame && event.target instanceof Node && frame.contains(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") requestClose();
      // A control that vanished (e.g. a stopped sub-agent's Stop button)
      // drops focus to <body>; bring keyboard users back into the window.
      else regionRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", guard, true);
    return () => document.removeEventListener("keydown", guard, true);
  }, [nativeDialog, requestClose]);

  // A long live session must not grow the mounted window without bound
  // while the reader follows the end; older steps stay one click away.
  useLayoutEffect(() => {
    if (followingRef.current && range.end === null && steps.length - range.start > ACTIVITY_STEP_WINDOW * 2) {
      setRange(latestRange(steps.length));
    }
  }, [range, steps.length]);

  // Applies, after layout, the scroll a window change asked for: the opened
  // step or search hit, the live end, or the reader's anchor when earlier
  // steps are mounted above it.
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const anchor = anchorRef.current;
    if (anchor) {
      anchorRef.current = null;
      const element = stepElement(region, anchor.id);
      if (element) setOwnScrollTop(region, region.scrollTop + element.getBoundingClientRect().top - anchor.top);
    }
    const request = scrollRequestRef.current;
    if (!request) return;
    scrollRequestRef.current = null;
    if (request.kind === "end") pinToEnd(request.behavior);
    else {
      followingRef.current = false;
      stepElement(region, request.id)?.scrollIntoView?.({ block: request.block });
    }
  });

  // Follow new work only while the reader is at the end of the log.
  useEffect(() => {
    const region = regionRef.current;
    const list = listRef.current;
    if (!region || !list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) pinToEnd();
      else if (live) setShowLatest(region.scrollHeight - region.scrollTop - region.clientHeight > FOLLOW_THRESHOLD_PX);
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [live, pinToEnd]);

  const filterKey = `${kindFilter}\u0000${filterText}`;
  const filterKeyRef = useRef(filterKey);
  useLayoutEffect(() => {
    if (filterKeyRef.current === filterKey) return;
    filterKeyRef.current = filterKey;
    followingRef.current = live && kindFilter === "all" && !filterText;
    setRange(latestRange(steps.length));
    const region = regionRef.current;
    if (region) setOwnScrollTop(region, followingRef.current ? region.scrollHeight : 0);
  });

  // J / K step through the rows' own controls, like a list.
  const stepFocus = (delta: number) => {
    const list = listRef.current;
    if (!list) return;
    const rows = [...list.querySelectorAll<HTMLElement>(":scope > li > .worklog-step-row, :scope > li > .worklog-step-card button")]
      .filter((row) => row.tagName === "BUTTON" || row.tabIndex >= 0);
    const rowsOrAll = rows.length ? rows : [...list.querySelectorAll<HTMLElement>("button")];
    if (!rowsOrAll.length) return;
    const active = document.activeElement;
    const at = rowsOrAll.findIndex((row) => row === active || (active instanceof Node && row.closest("li")?.contains(active)));
    const next = rowsOrAll[at < 0 ? (delta > 0 ? 0 : rowsOrAll.length - 1) : Math.min(rowsOrAll.length - 1, Math.max(0, at + delta))];
    stopFollowing();
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: "nearest" });
  };

  const moveMatch = (delta: number) => {
    if (!matches.length) return;
    const next = (matchCursor + delta + matches.length) % matches.length;
    const index = matches[next];
    setMatchCursor(next);
    setTargetId(steps[index].id);
    followingRef.current = false;
    smoothScrollRef.current = false;
    if (index < start || index >= end) {
      const nextRange = rangeAround(index, steps.length);
      setRange({ ...nextRange, end: nextRange.end ?? steps.length });
    }
    scrollRequestRef.current = { kind: "step", id: steps[index].id, block: "center" };
  };

  const showEarlier = () => {
    const first = mounted[0];
    const element = stepElement(regionRef.current, first?.id);
    if (first && element) anchorRef.current = { id: first.id, top: element.getBoundingClientRect().top };
    followingRef.current = false;
    setRange({ start: Math.max(0, start - ACTIVITY_STEP_WINDOW), end: range.end ?? steps.length });
  };

  const showLater = () => {
    const next = end + ACTIVITY_STEP_WINDOW;
    setRange({ start, end: Math.min(next, steps.length) });
  };

  const jumpToLatest = () => {
    followingRef.current = true;
    setShowLatest(false);
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    // Explicit Latest navigation owns both the scroll and the live endpoint,
    // even when the frozen window currently happens to include the last step.
    setRange(latestRange(steps.length));
    scrollRequestRef.current = { kind: "end", behavior };
  };

  const stopFollowing = () => {
    smoothScrollRef.current = false;
    const region = regionRef.current;
    if (!region || region.scrollHeight <= region.clientHeight + 1) return;
    followingRef.current = false;
    // Freeze the mounted endpoint too. Merely disabling scroll following
    // would still parse every future message while the reader looks back.
    setRange((current) => current.end === null ? { ...current, end: steps.length } : current);
  };

  const settledLabel = run.state === "running" ? undefined
    : run.unconfirmed ? UNCONFIRMED_ACTIVITY_LABEL : SETTLED_ACTIVITY_LABELS[run.state];
  const stepCount = allSteps.filter((step) => !visibleIds?.has(step.id)).length;
  const stepText = stepCount ? `${stepCount} step${stepCount === 1 ? "" : "s"}` : "";
  const skillsText = `${usedSkills.length} skill${usedSkills.length === 1 ? "" : "s"} used`;
  // Completed with failed steps: the attention glyph in the warning tone, as on the run's line.
  const attention = !live && run.state === "completed" && !run.unconfirmed && (filterCounts.get("failed") ?? 0) > 0;
  const StateIcon: LucideIcon = run.unconfirmed ? CircleDashed : attention ? TriangleAlert : STATE_MARKS[run.state === "running" ? "unknown" : run.state];
  const filterOptions = (Object.keys(FILTER_LABELS) as Array<Exclude<StepFilter, "all">>).filter((filter) => filterCounts.get(filter));

  const contents = <>
    <header className="activity-details-header">
      <div className="activity-details-title-row">
        <span className={`activity-details-mark state-${run.state}${run.unconfirmed ? " unconfirmed" : ""}${attention ? " is-attention" : ""}`} aria-hidden="true">
          {live ? <PixelStatus state={run.category === "approval" ? "needs-you" : "working"} size="md" tone="current" live /> : <StateIcon size={16} />}
        </span>
        <div className="activity-details-heading">
          <h2 id={titleId}>Activity</h2>
          <div className="activity-details-subline">
            <div className="activity-details-status" role={live ? "status" : undefined}>
              <span className={`activity-details-state state-${run.state}${run.unconfirmed ? " unconfirmed" : ""}${attention ? " is-attention" : ""}`}>{live ? run.label || "Working" : run.lead ?? settledLabel}</span>
              {/* The same facts as the conversation's line, with the diff counts in colour. */}
              <span className="activity-details-meta ui-num">{live || !run.lead ? stepText && <span>{stepText}</span> : <>
                {factParts(facts).map((part) => <span key={part}>{part}</span>)}
                {(facts.added || facts.removed) ? <DiffCounts added={facts.added} removed={facts.removed} /> : null}
                {facts.failed > 0 && <span className="activity-details-meta-bad">{facts.failed} failed</span>}
              </>}</span>
            </div>
            {/* Outside the live status so opening the names is not announced
                as a status change. Hidden when no skill was actually used. */}
            {usedSkills.length > 0 && <InfoPopover className="activity-details-skills" triggerClassName="activity-details-skills-trigger" label={skillsText}
              trigger={skillsText}>
              <p className="activity-details-skills-title">Skills used in this run</p>
              <ul className="activity-details-skills-list">
                {usedSkills.map((skill) => <li key={skill.identity}>
                  <span>{skill.name}</span>
                  {/* Same-named sources stay distinguishable by their file. */}
                  {skill.path && usedSkills.some((other) => other !== skill && other.name.toLowerCase() === skill.name.toLowerCase()) && <small>{skill.path}</small>}
                </li>)}
              </ul>
              {/* Evidence, not a guarantee: unreported activations are invisible
                  here, and a loaded skill does not prove its steps were followed. */}
              <p className="activity-details-skills-note">Skills loaded into this run or reported by the provider. Unreported automatic activations cannot be counted. Loading a skill does not prove its instructions were followed.</p>
            </InfoPopover>}
          </div>
        </div>
        {query && (
          <div className="activity-details-search" role="group" aria-label="Search matches">
            <span aria-live="polite">{matches.length ? `${Math.min(matchCursor, matches.length - 1) + 1} of ${matches.length}` : "No matches"}</span>
            <IconButton size="sm" icon={ChevronUp} label="Previous match" disabled={!matches.length} onClick={() => moveMatch(-1)} />
            <IconButton size="sm" icon={ChevronDown} label="Next match" disabled={!matches.length} onClick={() => moveMatch(1)} />
          </div>
        )}
        <IconButton className="activity-details-close" icon={X} label="Close activity" shortcut="Esc" onClick={requestClose} />
      </div>
      {allSteps.length > 1 && <div className="activity-details-filters">
        <SearchField className="activity-details-filter" value={textFilter} onChange={setTextFilter} placeholder="Filter steps" label="Filter steps" />
        {filterOptions.length > 1 && <div className="activity-details-chips" role="group" aria-label="Show steps of kind">
          <button type="button" className="activity-details-chip" aria-pressed={kindFilter === "all"} onClick={() => setKindFilter("all")}>All <span className="ui-num">{allSteps.length}</span></button>
          {filterOptions.map((filter) => <button key={filter} type="button" className={`activity-details-chip${filter === "failed" ? " tone-bad" : ""}`}
            aria-pressed={kindFilter === filter} onClick={() => setKindFilter((current) => current === filter ? "all" : filter)}>
            {FILTER_LABELS[filter]} <span className="ui-num">{filterCounts.get(filter)}</span>
          </button>)}
        </div>}
      </div>}
    </header>
    <div
      ref={regionRef}
      className="activity-details-scroll"
      role="region"
      aria-label="Activity steps"
      tabIndex={0}
      data-autofocus
      onScroll={(event) => {
        const region = event.currentTarget;
        const own = ownScrollTopRef.current !== null && Math.abs(region.scrollTop - ownScrollTopRef.current) <= 1;
        ownScrollTopRef.current = null;
        const atEnd = !hasLater && region.scrollHeight - region.scrollTop - region.clientHeight <= FOLLOW_THRESHOLD_PX;
        if (atEnd) {
          followingRef.current = true;
          smoothScrollRef.current = false;
          setRange((current) => current.end === null ? current : { ...current, end: null });
        } else if (!own && !smoothScrollRef.current) {
          followingRef.current = false;
          setRange((current) => current.end === null ? { ...current, end: steps.length } : current);
        }
        setShowLatest(live && !atEnd);
      }}
      onWheel={(event) => { if (event.deltaY < 0) stopFollowing(); }}
      onTouchMove={stopFollowing}
      // The scrollbar belongs to the region itself; its drag or track click
      // then arrives as an ordinary scroll that is not this window's own.
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        smoothScrollRef.current = false;
        ownScrollTopRef.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "PageUp" || event.key === "Home" || event.key === "ArrowUp" || (event.shiftKey && event.key === " ")) stopFollowing();
        const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable='true']");
        if (!typing && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "j" || event.key === "k")) {
          event.preventDefault();
          stepFocus(event.key === "j" ? 1 : -1);
        }
      }}
    >
      {start > 0 && (
        <div className="activity-details-window">
          <Button variant="secondary" size="sm" onClick={showEarlier}>Show {Math.min(ACTIVITY_STEP_WINDOW, start)} earlier step{Math.min(ACTIVITY_STEP_WINDOW, start) === 1 ? "" : "s"}</Button>
        </div>
      )}
      {!live && start === 0 && !filtering && <RunRecord entries={run.entries} />}
      {/* The list stays mounted while empty so following starts with the first step. */}
      <ol ref={listRef} className="worklog-steps activity-details-steps" aria-label="Steps">
        {mounted.map((step) => (
          <ActivityStepRow
            key={step.id}
            step={step}
            inChat={Boolean(visibleIds?.has(step.id))}
            match={matchIds.has(step.id)}
            current={step.id === currentMatchId}
            target={step.id === targetId && step !== steps[0]}
            context={stepContext}
            // "Answer in chat" needs a chat row to reveal. Failed or stopped
            // runs keep their no-longer-answerable questions in details only.
            onAnswerQuestion={run.state === "interrupted" || !visibleIds?.has(step.id) ? undefined : onAnswerQuestion}
          />
        ))}
      </ol>
      {hasLater && (
        <div className="activity-details-window later">
          <Button variant="secondary" size="sm" onClick={showLater}>Show {Math.min(ACTIVITY_STEP_WINDOW, steps.length - end)} later step{Math.min(ACTIVITY_STEP_WINDOW, steps.length - end) === 1 ? "" : "s"}</Button>
        </div>
      )}
      {stepCount === 0 && !filtering && (
        <div className="activity-details-empty">
          <span className={`activity-details-empty-mark${live ? " live" : ""}`} aria-hidden="true">{live ? <PixelStatus state="working" size="lg" tone="current" /> : <Sparkles size={16} />}</span>
          <p>{live ? "Steps will appear here as the agent works." : "No steps were recorded for this run."}</p>
        </div>
      )}
      {filtering && steps.length === 0 && (
        <div className="activity-details-empty">
          <p>No steps match this filter.</p>
          <Button variant="secondary" size="sm" onClick={() => { setKindFilter("all"); setTextFilter(""); }}>Clear filter</Button>
        </div>
      )}
    </div>
    {(showLatest || hasLater) && live && (
      <Button variant="secondary" size="sm" icon={ArrowDownToLine} className="activity-details-latest" onClick={jumpToLatest}>Latest activity</Button>
    )}
    {!live && <RunFooter entries={run.entries} facts={facts} state={run.state} onNavigate={() => closeRef.current("navigate")} />}
  </>;

  const onKeyDown = (event: ReactKeyboardEvent) => {
    // Activity owns keys while modal: dismissing it never stops a running
    // turn, and app shortcuts stay quiet. Nested controls handle Escape first.
    event.stopPropagation();
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      requestClose();
    }
    // A native modal dialog inerts the page, but Tab from its last control
    // still leaves for the browser/WebView chrome (focus lands on <body>).
    // Cycle inside it like every other dialog (B04).
    else if (event.key === "Tab" && nativeDialog && dialogRef.current) containTab(dialogRef.current, event.nativeEvent);
  };

  if (!nativeDialog) {
    return <FallbackLayer sourceRef={sourceRef} labelledBy={titleId} onClose={requestClose} frameRef={fallbackRef}>
      <div className="activity-details-frame" onKeyDown={onKeyDown}>{contents}</div>
    </FallbackLayer>;
  }
  return <dialog
    ref={dialogRef}
    className="activity-details-dialog"
   
    aria-labelledby={titleId}
    onKeyDown={onKeyDown}
    onCancel={(event) => { event.preventDefault(); requestClose(); }}
    // A user agent may still close without a cancellable event. A close
    // queued by an effect cleanup (StrictMode re-runs effects) arrives after
    // showModal reopened the dialog and must not dismiss it.
    onClose={(event) => { if (!event.currentTarget.open) requestClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) requestClose();
    }}
  >
    <div className="activity-details-frame">{contents}</div>
  </dialog>;
}

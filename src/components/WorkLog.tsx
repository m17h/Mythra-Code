import { createContext, memo, type ComponentType, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowUpRight, Check, ChevronRight, CircleDashed, CircleDot, Copy, FilePen, FilePlus, FileText, FileX, FoldVertical, Globe,
  ListChecks, RotateCcw, Search, Sparkles, Square, SquareTerminal, TriangleAlert, UsersRound, Wrench,
  type LucideIcon,
} from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Activity, ChatMessage } from "../types";
import type { CompactWorkEntry, CompactWorkState } from "../lib/compactActivity";
import { describeStep, exitCode, stepFailed, stepRunning, type StepKind } from "../lib/stepKinds";
import { filePatches, patchTotals, readableToolInput, type FilePatch } from "../lib/fileEditPatch";
import { clockDuration, shortDuration } from "../lib/turnMeta";
import { markdownUrlTransform } from "../lib/markdownImageSource";
import { noteLiveActivityRendered, noteThinkingRendered, noteWritingStatusRendered } from "../lib/firstTokenTiming";
import { splitChangePath } from "../lib/gitChanges";
import { showTurnError } from "../lib/shownTurnError";
import { liveThought, type ActivityStatusCategory, type LiveActivityDescriptor } from "./ActivityStatus";
import { DiffText } from "./DiffView";
import { Button, IconButton, PixelStatus } from "./ui";
import { TimelineProjectRoot, projectRelativePath } from "./TimelineProjectRoot";
import { TimelineParentTurnLabel, useTimelineTask } from "./TimelineEnvironment";
import "../styles/lumen/worklog.css";

/**
 * A run in the conversation is one condensed line (owner decision,
 * 2026-12-17: activity never expands in the chat). Live, the line names the
 * current step with the working mark, a clock and the step count. Settled, it
 * is a receipt ("Worked for 1m 12s · 4 commands · 2 files +38 −6"). Either way
 * a click opens the Activity window (ActivityDetailsModal), which holds every
 * step: reads, searches, commands with their output, real diffs and thinking.
 * The step rows drawn there (StepRow) live here so the window and the line
 * share one vocabulary of facts, paths and diff counts.
 */

/** Shape-compatible with ChatTimeline's WorkTimelineEntry (kept structural to avoid a cycle). */
export interface WorkLogEntry {
  kind: "work";
  value: CompactWorkEntry[];
  state?: CompactWorkState;
  runKey?: string;
  turnId?: string;
  unconfirmed?: boolean;
  completionUnconfirmed?: boolean;
  skillCount?: number;
  live?: LiveActivityDescriptor;
}

/** The whole logical run (prompt included) per run key, for clocks, checks and checkpoints. */
export interface WorkLogRun { entries: CompactWorkEntry[] }
/**
 * Runs are published through a small store instead of a context value: the
 * runs are rebuilt on every streamed delta, and a context Map would
 * re-render every work log in the thread. Each log subscribes to its own run
 * key, and a run whose items are unchanged keeps its object, so only the
 * streaming turn's log updates.
 */
export interface WorkLogRunSource {
  get(key: string): WorkLogRun | undefined;
  subscribe(listener: () => void): () => void;
}
const NO_RUNS: WorkLogRunSource = { get: () => undefined, subscribe: () => () => undefined };
export const WorkLogRuns = createContext<WorkLogRunSource>(NO_RUNS);

const sameItem = (left: CompactWorkEntry, right: CompactWorkEntry) => left === right || (left.kind === right.kind && (left.value === right.value
  || (Array.isArray(left.value) && Array.isArray(right.value) && left.value.length === right.value.length
    && left.value.every((value, index) => value === (right.value as unknown[])[index]))));
const sameRun = (left: WorkLogRun, right: WorkLogRun) => left === right || (left.entries.length === right.entries.length
  && left.entries.every((entry, index) => sameItem(entry, right.entries[index])));

/** The store for one timeline. Runs update while rendering (so a newly
 * mounted log reads its run at once); subscribers hear of it after commit. */
export function useWorkLogRunSource(runs: ReadonlyMap<string, WorkLogRun>): WorkLogRunSource {
  const [store] = useState(() => {
    let current = new Map<string, WorkLogRun>();
    const listeners = new Set<() => void>();
    return {
      source: {
        get: (key: string) => current.get(key),
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      } satisfies WorkLogRunSource,
      update(next: ReadonlyMap<string, WorkLogRun>) {
        const merged = new Map<string, WorkLogRun>();
        for (const [key, run] of next) {
          const previous = current.get(key);
          merged.set(key, previous && sameRun(previous, run) ? previous : run);
        }
        current = merged;
      },
      notify() { for (const listener of listeners) listener(); },
    };
  });
  useMemo(() => store.update(runs), [runs, store]);
  useLayoutEffect(() => store.notify(), [runs, store]);
  return store.source;
}

function useWorkLogRun(key: string | undefined): WorkLogRun | undefined {
  const source = useContext(WorkLogRuns);
  return useSyncExternalStore(source.subscribe, () => source.get(key ?? ""));
}

function runActivities(entries: readonly CompactWorkEntry[]): Activity[] {
  return entries.flatMap((entry) => entry.kind === "message" ? [] : entry.kind === "activity" ? [entry.value] : entry.value);
}

export function workDuration(entries: readonly CompactWorkEntry[]): number | undefined {
  for (const entry of entries) {
    const values = entry.kind === "message" || entry.kind === "activity" ? [entry.value] : entry.value;
    const duration = values.find((value) => value.turnDurationMs !== undefined)?.turnDurationMs;
    if (duration !== undefined) return duration;
  }
  return undefined;
}

export interface WorkFacts {
  commands: number;
  searches: number;
  files: number;
  added: number;
  removed: number;
  measured: boolean;
  agents: number;
  failed: number;
  warnings: number;
  steps: number;
}

export function workFacts(entries: readonly CompactWorkEntry[]): WorkFacts {
  const activities = runActivities(entries);
  const facts: WorkFacts = { commands: 0, searches: 0, files: 0, added: 0, removed: 0, measured: false, agents: 0, failed: 0, warnings: 0, steps: 0 };
  for (const activity of activities) {
    facts.steps += 1;
    if (activity.kind === "warning") { facts.warnings += 1; continue; }
    if (stepFailed(activity)) facts.failed += 1;
    if (activity.kind === "agent" && activity.agent?.action === "spawn") facts.agents += activity.agent.threadIds?.length || activity.agent.count || 1;
    else if (activity.kind === "command") {
      const kind = describeStep(activity).kind;
      if (kind === "command") facts.commands += 1;
      else if (kind === "search" || kind === "read" || kind === "web") facts.searches += 1;
    }
  }
  const totals = patchTotals(activities);
  facts.files = totals.files;
  facts.added = totals.added;
  facts.removed = totals.removed;
  facts.measured = totals.measured;
  facts.steps += entries.filter((entry) => entry.kind === "message").length;
  return facts;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "4 commands · 2 files · 1 sub-agent" (diff counts are drawn separately, in colour). */
export function factParts(facts: WorkFacts): string[] {
  const parts: string[] = [];
  if (facts.commands) parts.push(plural(facts.commands, "command"));
  if (facts.files) parts.push(plural(facts.files, "file"));
  if (facts.agents) parts.push(plural(facts.agents, "sub-agent"));
  if (!parts.length && facts.searches) parts.push(plural(facts.searches, "lookup"));
  if (!parts.length && facts.steps) parts.push(plural(facts.steps, "step"));
  return parts;
}

/** The receipt's lead: what happened and for how long, in sentence case. */
export function workLead(state: CompactWorkState, durationMs: number | undefined, unconfirmed = false, completionUnconfirmed = false): string {
  const after = durationMs === undefined ? "" : ` after ${shortDuration(durationMs)}`;
  if (unconfirmed || completionUnconfirmed) return "Ended without confirmation";
  switch (state) {
    case "completed": return durationMs === undefined ? "Done" : `Worked for ${shortDuration(durationMs)}`;
    case "failed": return `Failed${after}`;
    case "partial": return `Partly done${after}`;
    case "interrupted": return `Stopped${after}`;
    case "running": return "Working";
    default: return "Activity";
  }
}

const STATE_ICONS: Record<Exclude<CompactWorkState, "running">, LucideIcon> = {
  completed: Check, failed: TriangleAlert, partial: CircleDot, interrupted: Square, unknown: ListChecks,
};

/** A live row that just settled fades into its receipt (once, keyed by run). */
const settledFromLive = new Map<string, number>();

const KIND_ICONS: Record<StepKind, LucideIcon> = {
  read: FileText, search: Search, edit: FilePen, create: FilePlus, delete: FileX, command: SquareTerminal, web: Globe,
  plan: ListChecks, agent: UsersRound, thought: Sparkles, warning: TriangleAlert, compaction: FoldVertical, other: Wrench,
};

function PathText({ path }: { path: string }) {
  const root = useContext(TimelineProjectRoot);
  const { name, directory } = splitChangePath(projectRelativePath(path, root));
  return <span className="worklog-path" title={path}>
    {directory && <span className="worklog-path-dir"><bdi dir="ltr">{directory}/</bdi></span>}
    <span className="worklog-path-name">{name}</span>
  </span>;
}

/** Opens Tools › Changes (at a file, when given). */
export function openInChanges(path?: string) {
  window.dispatchEvent(new CustomEvent("mythra:open-changes", { detail: { path } }));
}

export function DiffCounts({ added, removed }: { added: number; removed: number }) {
  if (!added && !removed) return null;
  return <span className="worklog-diffstat ui-num" aria-label={`${added} added, ${removed} removed`}>
    <span className="add">+{added}</span><span className="del">−{removed}</span>
  </span>;
}

const DIFF_PREVIEW_LINES = 24;

/** An edit's real diff (P12): DiffText in its compact transcript form. */
export const StepDiff = memo(function StepDiff({ patch, canOpen }: { patch: FilePatch; canOpen: boolean }) {
  return <div className="worklog-diff">
    <div className="worklog-diff-head">
      {patch.created ? <FilePlus size={14} aria-hidden="true" /> : <FilePen size={14} aria-hidden="true" />}
      <PathText path={patch.path} />
      <DiffCounts added={patch.added} removed={patch.removed} />
      {patch.truncated && <span className="worklog-diff-note">Shortened</span>}
      {canOpen && <IconButton size="sm" className="worklog-diff-open" icon={ArrowUpRight} label="Open in Changes" onClick={() => openInChanges(patch.path)} />}
    </div>
    <DiffText text={patch.diff} path={patch.path} initialLines={DIFF_PREVIEW_LINES} />
  </div>;
});

const THOUGHT_CLAMP = 6;

function ThoughtBody({ text, running }: { text: string; running: boolean }) {
  const [all, setAll] = useState(false);
  const long = text.split("\n").length > THOUGHT_CLAMP || text.length > 520;
  return <div className="worklog-thought">
    {/* Live thinking stays plain text: no Markdown parse per streamed frame. */}
    <div className={`worklog-thought-text rich-markdown${long && !all && !running ? " is-clamped" : ""}`}>
      {running ? <p className="plain-stream">{text}</p>
        : <Markdown remarkPlugins={[remarkGfm]} urlTransform={markdownUrlTransform}>{text}</Markdown>}
    </div>
    {long && !running && <Button variant="ghost" size="sm" className="worklog-more" aria-expanded={all} onClick={() => setAll((value) => !value)}>{all ? "Show less" : "Show all"}</Button>}
  </div>;
}

/** A step's detail that is only a list of paths (Codex file changes without a diff). */
function pathLines(detail: string): string[] | null {
  const lines = detail.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length && lines.length <= 200 && lines.every((line) => !/\s/.test(line) && /[/\\.]/.test(line)) ? lines : null;
}

export interface StepContext {
  live: boolean;
  canOpenFiles: boolean;
  /** Reads a step's whole output (a remote environment fetches a shortened record). */
  DetailWrapper?: ComponentType<{ activity: Activity; children: ReactNode }>;
}

/** One operation in the Activity window: a row that opens its output, diff or thought. */
export const StepRow = memo(function StepRow({ id, activity, match, context, defaultOpen = false, flags = "" }: {
  id: string;
  activity: Activity;
  match: boolean;
  context: StepContext;
  defaultOpen?: boolean;
  /** Extra classes from the Activity window (current match, target). */
  flags?: string;
}) {
  // Warnings are short and are why the run needs a look: they stay open.
  const [open, setOpen] = useState(match || defaultOpen || activity.kind === "warning");
  useEffect(() => { if (match) setOpen(true); }, [match]);
  const detailId = useId();
  const described = describeStep(activity);
  const Icon = KIND_ICONS[described.kind];
  const running = stepRunning(activity) && context.live;
  const failed = stepFailed(activity);
  const patches = activity.kind === "file" ? filePatches(activity) : null;
  const added = patches?.reduce((total, patch) => total + patch.added, 0) ?? 0;
  const removed = patches?.reduce((total, patch) => total + patch.removed, 0) ?? 0;
  const code = activity.kind === "command" ? exitCode(activity) : null;
  const detail = activity.detail?.trim() ? activity.detail : "";
  const hasDetail = described.kind === "read" ? false
    : described.kind === "thought" ? Boolean(detail)
      : activity.kind === "file" ? Boolean(patches?.length || detail)
        : Boolean(detail) && described.kind !== "compaction";
  const object = described.objectStyle === "path" && described.object
    ? <PathText path={described.object} />
    : <span className={`worklog-step-object ${described.objectStyle}`}>{described.object}</span>;
  const meta = <span className="worklog-step-meta">
    {running ? <span className="worklog-chip tone-live">Running</span>
      : failed ? <span className="worklog-chip tone-bad">{activity.status === "declined" ? "Declined" : activity.status === "cancelled" || activity.status === "interrupted" ? "Stopped" : "Failed"}</span>
        : code !== null && code !== 0 ? <span className="worklog-chip tone-bad">exit {code}</span> : null}
    {(added || removed) ? <DiffCounts added={added} removed={removed} /> : null}
  </span>;
  const head = <>
    <span className="worklog-step-icon" aria-hidden="true">{running && described.kind === "thought" ? <PixelStatus state="working" size="sm" /> : <Icon size={14} />}</span>
    <span className="worklog-step-verb">{described.verb}</span>
    {object}
    {meta}
    {hasDetail && <ChevronRight className="worklog-step-chevron" size={12} aria-hidden="true" />}
  </>;
  const Wrapper = context.DetailWrapper;
  let body: ReactNode = null;
  if (open && hasDetail) {
    if (described.kind === "thought") body = <ThoughtBody text={detail} running={running} />;
    else if (patches?.length) body = <div className="worklog-diffs">{patches.map((patch) => <StepDiff key={patch.path} patch={patch} canOpen={context.canOpenFiles} />)}</div>;
    else if (activity.kind === "file") {
      const paths = pathLines(detail);
      body = paths ? <ul className="worklog-read-list">{paths.map((path) => <li key={path}>
        {context.canOpenFiles ? <button type="button" className="worklog-path-button" onClick={() => openInChanges(path)} title={`View current diff of ${path}`}><PathText path={path} /></button> : <PathText path={path} />}
      </li>)}</ul> : <details className="worklog-raw"><summary>Raw tool input</summary><pre>{readableToolInput(detail)}</pre></details>;
      // A shortened file record (paths or raw input) can be read in full from another computer.
      if (Wrapper) body = <Wrapper activity={activity}>{body}</Wrapper>;
    } else if (activity.kind === "warning") body = <p className="worklog-note">{detail}</p>;
    else {
      const full = <div className="worklog-output"><pre>{readableToolInput(detail)}</pre></div>;
      body = Wrapper ? <Wrapper activity={activity}>{full}</Wrapper> : full;
    }
  }
  return <li className={`worklog-step kind-${described.kind}${failed ? " is-failed" : ""}${open && hasDetail ? " is-open" : ""}${match ? " is-match" : ""}${flags}`} data-step-id={id}>
    {hasDetail
      ? <button type="button" className="worklog-step-row" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>{head}</button>
      : <div className="worklog-step-row">{head}</div>}
    {body && <div className="worklog-step-detail" id={detailId}>{body}</div>}
  </li>;
}, (previous, next) => previous.match === next.match && previous.context === next.context && previous.flags === next.flags
  && previous.id === next.id && previous.activity === next.activity && previous.defaultOpen === next.defaultOpen);

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** The live line's trailing facts. Only this span re-renders each second, never the row around it. */
function LiveMeta({ startedAt, quietSince, steps, watchQuiet }: { startedAt?: number; quietSince: number; steps: number; watchQuiet: boolean }) {
  const now = useNow(true);
  const quiet = watchQuiet ? now - quietSince : 0;
  return <span className="worklog-live-meta ui-num" aria-hidden="true">
    {startedAt !== undefined && <span className="worklog-clock">{clockDuration(now - startedAt)}</span>}
    {steps > 0 && <span>{plural(steps, "step")}</span>}
    {/* Static text, no animation: the run is alive but has said nothing for a while. */}
    {quiet >= 20_000 && <span>No output for {shortDuration(quiet)}</span>}
  </span>;
}

/** Ids of the run's items whose text contains the query, in order. */
function matchingItemIds(entries: readonly CompactWorkEntry[], query: string): string[] {
  if (!query) return [];
  const ids: string[] = [];
  for (const entry of entries) {
    const values: Array<Activity | ChatMessage> = entry.kind === "message" || entry.kind === "activity" ? [entry.value] : entry.value;
    for (const value of values) {
      const text = "role" in value ? value.text : `${value.title} ${value.detail ?? ""}`;
      if (text.toLowerCase().includes(query)) ids.push(value.id);
    }
  }
  return ids;
}

export interface WorkLogProps {
  entry: WorkLogEntry;
  /** The Activity window is open on this run. */
  dialogOpen: boolean;
  /** Set only while this row is the current search hit. */
  searchQuery?: string;
  /** The newest work row in the thread: the only one that may show the task's error or offer Review changes. */
  latest: boolean;
  providerLabel: string;
  onOpenActivity: (entry: WorkLogEntry, opener: HTMLElement | null, focusId?: string) => void;
  /** Sends the run's prompt row again, by id, with its images (local conversations only). */
  onRetry?: (promptId: string) => void;
}

/** The run's one line in the conversation. It opens the Activity window; it never expands in place. */
export const WorkLog = memo(function WorkLog({
  entry, dialogOpen, searchQuery = "", latest, providerLabel, onOpenActivity, onRetry,
}: WorkLogProps) {
  const recorded = entry.state ?? "completed";
  // A child thread's parent can relabel the turn it ran (presentation only).
  const parentTurn = useContext(TimelineParentTurnLabel);
  const parentLabel = recorded === "completed" && parentTurn && entry.turnId === parentTurn.turnId ? parentTurn : undefined;
  const state = parentLabel?.state ?? recorded;
  const live = state === "running";
  const category: ActivityStatusCategory = entry.live?.category ?? "working";
  const waiting = live && category === "approval";
  const root = useContext(TimelineProjectRoot);
  const run = useWorkLogRun(entry.runKey);
  const runKey = entry.runKey ?? "live";
  const query = searchQuery.trim().toLowerCase();
  const matches = useMemo(() => matchingItemIds(entry.value, query), [entry.value, query]);
  const facts = useMemo(() => workFacts(entry.value), [entry.value]);
  // The turn's duration is stamped on its answer, which sits outside the work row.
  const duration = useMemo(() => workDuration(entry.value) ?? (run ? workDuration(run.entries) : undefined), [entry.value, run]);
  // The live clock counts from the prompt that started this run.
  const startedAt = useMemo(() => run?.entries.find((item) => item.kind === "message" && item.value.createdAt)
    ?.value as ChatMessage | undefined, [run])?.createdAt;
  // Retry replays the run's prompt; a run steered while it ran can't be replayed.
  const retryId = useMemo(() => {
    const users = (run?.entries ?? []).filter((item) => item.kind === "message" && item.value.role === "user").map((item) => item.value as ChatMessage);
    return users[0] && !users.some((message) => message.steerStatus) ? users[0].id : undefined;
  }, [run]);
  const lastChangeAt = useMemo(() => Date.now(), [entry.value, entry.live?.label, entry.live?.detail]);
  const entryRef = useRef(entry);
  entryRef.current = entry;

  // The live line hands over to its receipt with a short fade (CSS, motion-safe only).
  const [arriving] = useState(() => !live && (settledFromLive.get(runKey) ?? 0) > Date.now() - 1_500);
  useEffect(() => {
    if (!live) { settledFromLive.delete(runKey); return; }
    return () => { settledFromLive.set(runKey, Date.now()); };
  }, [live, runKey]);

  // First-token diagnostics fire from this row exactly as from the old live line.
  const writing = live && entry.live?.category === "writing";
  useLayoutEffect(() => { if (writing) noteWritingStatusRendered(entry.turnId); }, [writing, entry.turnId]);
  const thinkingShown = live && entry.live?.category === "thinking" && Boolean(entry.live.detail);
  const workShown = live && (Boolean(entry.live?.detail)
    || entry.value.some((item) => item.kind !== "activity" || (item.value.kind !== "warning" && item.value.kind !== "compaction")));
  useLayoutEffect(() => { if (thinkingShown) noteThinkingRendered(entry.turnId); }, [thinkingShown, entry.turnId]);
  useLayoutEffect(() => { if (workShown) noteLiveActivityRendered(entry.turnId); }, [workShown, entry.turnId]);

  const taskError = useTimelineTask((snapshot) => latest && state === "failed" && snapshot.activeThreadId
    ? snapshot.tasks[snapshot.activeThreadId]?.error : undefined);

  const skillOnly = entry.skillCount !== undefined;
  const lead = skillOnly ? plural(entry.skillCount!, "skill") + " used"
    : parentLabel ? parentLabel.label
    : live ? entry.live?.label || (waiting ? "Waiting for approval" : "Working")
      : workLead(state, duration, entry.unconfirmed, entry.completionUnconfirmed);
  const liveDetail = live && !waiting ? entry.live?.detail : undefined;
  const thought = category === "thinking";
  const parts = skillOnly ? [] : factParts(facts);
  // A failed run already leads with "Failed"; one failed step needs no count.
  const failedPart = !live && facts.failed && !(state === "failed" && facts.failed === 1) ? `${facts.failed} failed` : "";
  // A run that completed with failed steps is not a clean "done": it leads
  // with the attention glyph in the warning tone, never a green check.
  const attention = !live && !skillOnly && state === "completed" && facts.failed > 0 && !entry.unconfirmed && !entry.completionUnconfirmed;
  const Icon = live ? null : entry.unconfirmed || entry.completionUnconfirmed ? CircleDashed
    : attention ? TriangleAlert : STATE_ICONS[state as Exclude<CompactWorkState, "running">];
  const matchText = matches.length ? plural(matches.length, "match", "matches") : "";
  const summaryText = [lead, liveDetail, ...parts, facts.added || facts.removed ? `${facts.added} added, ${facts.removed} removed` : "", failedPart, matchText].filter(Boolean).join(", ");
  // Tools › Changes shows the files as they are now, so only the newest run offers it here.
  const canReview = latest && !live && Boolean(root) && facts.files > 0 && state !== "interrupted";
  const hasFacts = parts.length > 0 || Boolean(failedPart) || facts.added > 0 || facts.removed > 0 || facts.warnings > 0 || Boolean(matchText);

  return <section className={`worklog state-${state}${live ? " is-live" : ""}${attention ? " is-attention" : ""}${waiting ? " is-waiting" : ""}${entry.unconfirmed || entry.completionUnconfirmed ? " is-unconfirmed" : ""}${query ? " is-search-hit" : ""}${arriving ? " is-arriving" : ""}`}
    aria-label={`${providerLabel} work`}>
    {/* Real operations are announced; thinking text changes every delta and is not. */}
    {live && <span className="sr-only" role="status">{waiting ? lead : `${entry.live?.label ?? "Working"}${liveDetail && !thought ? ` ${liveDetail}` : ""}`}</span>}
    <div className="worklog-head">
      <button type="button" className="worklog-toggle" data-activity-run={entry.runKey}
        aria-haspopup="dialog" aria-expanded={dialogOpen} aria-label={`${summaryText}. View activity`}
        onClick={(event) => {
          // WebKit does not focus buttons on pointer activation; the window
          // needs a consistent return target for pointer and keyboard users.
          event.currentTarget.focus({ preventScroll: true });
          onOpenActivity(entryRef.current, event.currentTarget, matches[0]);
        }}>
        <span className="worklog-mark" aria-hidden="true">{Icon ? <Icon size={14} /> : <PixelStatus state={waiting ? "needs-you" : "working"} size="md" tone={waiting ? undefined : "current"} />}</span>
        <span className="worklog-lead" aria-hidden="true">{lead}</span>
        {liveDetail && (thought
          ? <span className="worklog-live-detail thought" aria-hidden="true">{liveThought(liveDetail) ?? liveDetail}</span>
          : <code className="worklog-live-detail" aria-hidden="true" title={liveDetail}>{liveDetail}</code>)}
        {!live && hasFacts && <span className="worklog-facts" aria-hidden="true">
          {failedPart && <span className="worklog-fact-bad">{failedPart}</span>}
          {parts.map((part) => <span key={part}>{part}</span>)}
          {(facts.added || facts.removed) ? <DiffCounts added={facts.added} removed={facts.removed} /> : null}
          {facts.warnings > 0 && <span className="worklog-fact-warn">{plural(facts.warnings, "warning")}</span>}
          {matchText && <b className="worklog-fact-match">{matchText}</b>}
        </span>}
        {live && <LiveMeta startedAt={startedAt} quietSince={lastChangeAt} steps={facts.steps}
          // While the answer streams, its text is the output.
          watchQuiet={!waiting && category !== "writing"} />}
        <span className="worklog-open" aria-hidden="true">View activity<ChevronRight size={12} /></span>
      </button>
      {canReview && <Button variant="ghost" size="sm" className="worklog-review" iconAfter={ChevronRight} onClick={() => openInChanges()}
        title="Open Tools › Changes. It shows the files as they are now, which can include later edits.">Review changes</Button>}
    </div>
    {(entry.unconfirmed || entry.completionUnconfirmed) && <p className="worklog-quiet">The provider went quiet without confirming the turn ended. Check the result before continuing.</p>}
    {state === "failed" && !live && <TurnError providerLabel={providerLabel} taskError={taskError} entries={entry.value}
      onRetry={onRetry && latest && retryId ? () => onRetry(retryId) : undefined} />}
  </section>;
}, (previous, next) => previous.dialogOpen === next.dialogOpen && previous.searchQuery === next.searchQuery && previous.latest === next.latest
  && previous.providerLabel === next.providerLabel && previous.onOpenActivity === next.onOpenActivity && previous.onRetry === next.onRetry
  && previous.entry.state === next.entry.state && previous.entry.turnId === next.entry.turnId && previous.entry.runKey === next.entry.runKey
  && previous.entry.unconfirmed === next.entry.unconfirmed && previous.entry.completionUnconfirmed === next.entry.completionUnconfirmed
  && previous.entry.skillCount === next.entry.skillCount
  && previous.entry.live?.label === next.entry.live?.label && previous.entry.live?.detail === next.entry.live?.detail
  && previous.entry.live?.category === next.entry.live?.category
  && previous.entry.value.length === next.entry.value.length && previous.entry.value.every((item, index) => sameEntry(item, next.entry.value[index])));

function sameEntry(left: CompactWorkEntry, right: CompactWorkEntry): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  if (left.kind === "message" || left.kind === "activity") return left.value === right.value;
  const values = right.value as Activity[];
  return left.value.length === values.length && left.value.every((activity, index) => activity === values[index]);
}

/** A failed turn ends with its error, in the turn (P14). */
function TurnError({ providerLabel, taskError, entries, onRetry }: {
  providerLabel: string; taskError?: string; entries: readonly CompactWorkEntry[]; onRetry?: () => void;
}) {
  const failedStep = useMemo(() => runActivities(entries).filter(stepFailed).at(-1), [entries]);
  const [copied, setCopied] = useState(false);
  const message = taskError?.trim();
  // While this turn shows the error, the composer's banner leaves it out.
  useEffect(() => message ? showTurnError(message) : undefined, [message]);
  const title = message ? `${providerLabel} stopped: ${message.split("\n")[0].replace(/\.$/, "")}`
    : failedStep ? `${describeStep(failedStep).verb} ${describeStep(failedStep).object}`.trim() + " failed" : `${providerLabel} couldn’t finish this turn`;
  const body = message ? message.split("\n").slice(1).join("\n").trim() : failedStep?.detail ? failedStep.detail.trim().split("\n").slice(-3).join("\n") : "";
  const details = [message, failedStep && `${failedStep.title}\n${failedStep.detail ?? ""}`].filter(Boolean).join("\n\n");
  return <div className="turn-error" role="group" aria-label="Error">
    <TriangleAlert className="turn-error-icon" size={14} aria-hidden="true" />
    <div className="turn-error-copy">
      <strong>{title.length > 200 ? `${title.slice(0, 199)}…` : title}</strong>
      {body && <p>{body}</p>}
    </div>
    <div className="turn-error-actions">
      {details && <Button variant="ghost" size="sm" icon={copied ? Check : Copy} onClick={() => void navigator.clipboard.writeText(details).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => {})}>
        {copied ? "Copied" : "Copy details"}
      </Button>}
      {onRetry && <Button variant="secondary" size="sm" icon={RotateCcw} onClick={onRetry}>Retry</Button>}
    </div>
  </div>;
}

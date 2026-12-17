import { createContext, memo, type ComponentType, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowUpRight, Check, ChevronRight, CircleDashed, CircleDot, Copy, Ellipsis, FileDiff, FilePen, FilePlus, FileText, FileX, FoldVertical, Gauge, GitCommitHorizontal, GitPullRequest, Globe,
  ListChecks, Maximize2, MessageSquareText, RotateCcw, Search, Sparkles, Square, SquareTerminal, TriangleAlert, UsersRound, Wrench,
  type LucideIcon,
} from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Activity, ChatMessage } from "../types";
import type { CompactWorkEntry, CompactWorkState } from "../lib/compactActivity";
import { presentManagedAgentActivities } from "../lib/managedAgentActivity";
import { describeStep, exitCode, stepFailed, stepRunning, type StepKind } from "../lib/stepKinds";
import { filePatches, patchTotals, readableToolInput, type FilePatch } from "../lib/fileEditPatch";
import { clockDuration, shortDuration } from "../lib/turnMeta";
import { markdownUrlTransform } from "../lib/markdownImageSource";
import { noteLiveActivityRendered, noteThinkingRendered, noteWritingStatusRendered } from "../lib/firstTokenTiming";
import { splitChangePath } from "../lib/gitChanges";
import { showTurnError } from "../lib/shownTurnError";
import { liveThought, type ActivityStatusCategory, type LiveActivityDescriptor } from "./ActivityStatus";
import { DiffText } from "./DiffView";
import { Button, IconButton, Menu, MenuItem, PixelStatus } from "./ui";
import { TimelineProjectRoot, projectRelativePath } from "./TimelineProjectRoot";
import { TimelineRunReview } from "./TimelineRunReview";
import { TimelineParentTurnLabel, useTimelineEnvironment, useTimelineTask } from "./TimelineEnvironment";
import "../styles/lumen/worklog.css";

/**
 * The work log (P8): one row per run, in place in the conversation. Live, it
 * names the current step with the working mark and a clock, and shows the
 * newest steps under it. Settled, it is a one-line receipt ("Worked for 1m
 * 12s · 4 commands · 2 files +38 −6") that opens in place into every step:
 * reads, searches, commands with their output, real diffs and thinking. The
 * full Activity window stays one click away for long runs. Steps render only
 * while the log is open, so a long history costs nothing extra.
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

export type StepItem =
  | { id: string; type: "activity"; activity: Activity }
  | { id: string; type: "message"; message: ChatMessage }
  | { id: string; type: "spawns"; activities: Activity[] }
  | { id: string; type: "reads"; activities: Activity[] }
  | { id: string; type: "edits"; path: string; activities: Activity[] };

const READ_GROUP_MIN = 3;

/** Flatten the folded entries into readable steps; three or more reads in a row fold into one. */
export function workSteps(entries: readonly CompactWorkEntry[]): StepItem[] {
  const flat: StepItem[] = [];
  const activities = entries.flatMap((entry) => entry.kind === "message" ? [] : entry.kind === "activity" ? [entry.value] : entry.value);
  const shown = new Map(presentManagedAgentActivities(activities).map((activity) => [activity.id, activity]));
  const push = (activity: Activity) => {
    const value = shown.get(activity.id);
    if (value) flat.push({ id: value.id, type: "activity", activity: value });
  };
  for (const entry of entries) {
    if (entry.kind === "message") flat.push({ id: entry.value.id, type: "message", message: entry.value });
    else if (entry.kind === "spawns" || (entry.kind === "activity" && entry.value.kind === "agent" && entry.value.agent?.action === "spawn")) {
      const values = (entry.kind === "spawns" ? entry.value : [entry.value]).flatMap((activity) => shown.has(activity.id) ? [shown.get(activity.id)!] : []);
      if (values[0]) flat.push({ id: values[0].id, type: "spawns", activities: values });
    } else if (entry.kind === "activity") push(entry.value);
    else for (const activity of entry.value) push(activity);
  }
  const steps: StepItem[] = [];
  const editPath = (step: StepItem | undefined) => {
    if (step?.type !== "activity" || step.activity.kind !== "file" || stepFailed(step.activity)) return "";
    const described = describeStep(step.activity);
    return described.kind === "edit" && described.objectStyle === "path" ? described.object : "";
  };
  for (let index = 0; index < flat.length;) {
    const item = flat[index];
    const path = editPath(item);
    if (path) {
      let end = index + 1;
      while (end < flat.length && editPath(flat[end]) === path) end += 1;
      if (end - index > 1) {
        const group = flat.slice(index, end).map((step) => (step as { activity: Activity }).activity);
        steps.push({ id: `edits-${group[0].id}`, type: "edits", path, activities: group });
        index = end;
        continue;
      }
    }
    if (item.type === "activity" && describeStep(item.activity).kind === "read") {
      let end = index;
      while (end < flat.length && flat[end].type === "activity" && describeStep((flat[end] as { activity: Activity }).activity).kind === "read") end += 1;
      if (end - index >= READ_GROUP_MIN) {
        const group = flat.slice(index, end).map((step) => (step as { activity: Activity }).activity);
        steps.push({ id: `reads-${group[0].id}`, type: "reads", activities: group });
        index = end;
        continue;
      }
    }
    steps.push(item);
    index += 1;
  }
  return steps;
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

/** One plain line for the Activity window header and accessible names. */
export function workSummaryText(entries: readonly CompactWorkEntry[], state: CompactWorkState, unconfirmed = false, completionUnconfirmed = false,
  durationMs = workDuration(entries)): string {
  const facts = workFacts(entries);
  const parts = [workLead(state, durationMs, unconfirmed, completionUnconfirmed), ...factParts(facts)];
  if (facts.added || facts.removed) parts.push(`+${facts.added} −${facts.removed}`);
  if (facts.failed && state !== "running") parts.push(`${facts.failed} failed`);
  return parts.join(" · ");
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

/** Expanded logs remember their state per run, across the live → settled remount. */
const expandedRuns = new Map<string, boolean>();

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

/** The live clock alone re-renders each second, never the row around it. */
function LiveClock({ since }: { since: number }) {
  const now = useNow(true);
  return <span className="worklog-clock ui-num">{clockDuration(now - since)}</span>;
}

/** "No output for 24s · still running", after 20 quiet seconds. Static text, no animation. */
function QuietNote({ since }: { since: number }) {
  const now = useNow(true);
  const quiet = now - since;
  if (quiet < 20_000) return null;
  return <p className="worklog-quiet">No output for {shortDuration(quiet)} · still running</p>;
}

function PathText({ path }: { path: string }) {
  const root = useContext(TimelineProjectRoot);
  const { name, directory } = splitChangePath(projectRelativePath(path, root));
  return <span className="worklog-path" title={path}>
    {directory && <span className="worklog-path-dir"><bdi dir="ltr">{directory}/</bdi></span>}
    <span className="worklog-path-name">{name}</span>
  </span>;
}

function openInChanges(path?: string) {
  window.dispatchEvent(new CustomEvent("mythra:open-changes", { detail: { path } }));
}

function DiffCounts({ added, removed }: { added: number; removed: number }) {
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

function outputTail(detail: string): string {
  const text = detail.length > 1_200 ? `…${detail.slice(-1_200)}` : detail;
  return text.replace(/\s+$/, "");
}

export interface StepContext {
  live: boolean;
  canOpenFiles: boolean;
  renderMessage: (message: ChatMessage) => ReactNode;
  renderSubAgents: (activities: Activity[]) => ReactNode;
  openFull: (opener: HTMLElement | null, focusId?: string) => void;
  /** The Activity window: whole output (through the environment's detail
   * reader, which fetches a shortened remote record) instead of a tail. */
  fullOutput?: boolean;
  DetailWrapper?: ComponentType<{ activity: Activity; children: ReactNode }>;
}

export const StepRow = memo(function StepRow({ step, match, context, defaultOpen = false, flags = "" }: {
  step: StepItem;
  match: boolean;
  context: StepContext;
  defaultOpen?: boolean;
  /** Extra classes from the Activity window (current match, target). */
  flags?: string;
}) {
  // Warnings are short and are why the run needs a look: they stay open.
  const [open, setOpen] = useState(match || defaultOpen || (step.type === "activity" && step.activity.kind === "warning"));
  useEffect(() => { if (match) setOpen(true); }, [match]);
  const detailId = useId();

  if (step.type === "spawns") {
    return <li className={`worklog-step kind-agent${match ? " is-match" : ""}`} data-step-id={step.id}>
      <span className="worklog-step-icon" aria-hidden="true"><UsersRound size={14} /></span>
      <div className="worklog-step-card">{context.renderSubAgents(step.activities)}</div>
    </li>;
  }

  if (step.type === "message") {
    const preview = step.message.text.replace(/\s+/g, " ").trim();
    return <li className={`worklog-step kind-message${open ? " is-open" : ""}${match ? " is-match" : ""}`} data-step-id={step.id}>
      <button type="button" className="worklog-step-row" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>
        <span className="worklog-step-icon" aria-hidden="true"><MessageSquareText size={14} /></span>
        <span className="worklog-step-verb">Update</span>
        <span className="worklog-step-object prose">{preview || "(empty)"}</span>
        <ChevronRight className="worklog-step-chevron" size={12} aria-hidden="true" />
      </button>
      {open && <div className="worklog-step-detail worklog-message" id={detailId}>{context.renderMessage(step.message)}</div>}
    </li>;
  }

  if (step.type === "edits") {
    const patches = step.activities.flatMap((activity) => filePatches(activity) ?? []);
    const added = patches.reduce((total, patch) => total + patch.added, 0);
    const removed = patches.reduce((total, patch) => total + patch.removed, 0);
    return <li className={`worklog-step kind-edit${open ? " is-open" : ""}${match ? " is-match" : ""}`} data-step-id={step.id}>
      <button type="button" className="worklog-step-row" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>
        <span className="worklog-step-icon" aria-hidden="true"><FilePen size={14} /></span>
        <span className="worklog-step-verb">Edited</span>
        <PathText path={step.path} />
        <span className="worklog-step-meta"><span className="worklog-step-times ui-num">×{step.activities.length}</span><DiffCounts added={added} removed={removed} /></span>
        <ChevronRight className="worklog-step-chevron" size={12} aria-hidden="true" />
      </button>
      {open && <div className="worklog-step-detail worklog-diffs" id={detailId}>
        {patches.length ? patches.map((patch, index) => <StepDiff key={index} patch={patch} canOpen={context.canOpenFiles} />)
          : <p className="worklog-note">No diff was recorded for these edits.</p>}
      </div>}
    </li>;
  }

  if (step.type === "reads") {
    return <li className={`worklog-step kind-read${open ? " is-open" : ""}${match ? " is-match" : ""}`} data-step-id={step.id}>
      <button type="button" className="worklog-step-row" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>
        <span className="worklog-step-icon" aria-hidden="true"><FileText size={14} /></span>
        <span className="worklog-step-verb">Read</span>
        <span className="worklog-step-object prose">{step.activities.length} files</span>
        <ChevronRight className="worklog-step-chevron" size={12} aria-hidden="true" />
      </button>
      {open && <ul className="worklog-step-detail worklog-read-list" id={detailId}>
        {step.activities.map((activity) => <li key={activity.id}><PathText path={describeStep(activity).object} /></li>)}
      </ul>}
    </li>;
  }

  const activity = step.activity;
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
  let body: ReactNode = null;
  if (open && hasDetail) {
    if (described.kind === "thought") body = <ThoughtBody text={detail} running={running} />;
    else if (patches?.length) body = <div className="worklog-diffs">{patches.map((patch) => <StepDiff key={patch.path} patch={patch} canOpen={context.canOpenFiles} />)}</div>;
    else if (activity.kind === "file" && pathLines(detail)) body = <ul className="worklog-read-list">{pathLines(detail)!.map((path) => <li key={path}>
      {context.canOpenFiles ? <button type="button" className="worklog-path-button" onClick={() => openInChanges(path)} title={`View current diff of ${path}`}><PathText path={path} /></button> : <PathText path={path} />}
    </li>)}</ul>;
    else if (activity.kind === "file") body = <details className="worklog-raw"><summary>Raw tool input</summary><pre>{readableToolInput(detail)}</pre></details>;
    else if (activity.kind === "warning") body = <p className="worklog-note">{detail}</p>;
    else if (context.fullOutput) {
      const full = <div className="worklog-output is-full"><pre>{readableToolInput(detail)}</pre></div>;
      const Wrapper = context.DetailWrapper;
      body = Wrapper ? <Wrapper activity={activity}>{full}</Wrapper> : full;
    } else body = <div className="worklog-output">
      <pre>{outputTail(readableToolInput(detail))}</pre>
      {detail.length > 1_200 && <Button variant="ghost" size="sm" className="worklog-more" iconAfter={Maximize2} onClick={(event) => context.openFull(event.currentTarget, activity.id)}>
        Show full output
      </Button>}
    </div>;
    // In the Activity window a shortened file record (paths or raw input)
    // can be read in full from another computer, like command output.
    if (activity.kind === "file" && !patches?.length && context.fullOutput && context.DetailWrapper && body) {
      const Wrapper = context.DetailWrapper;
      body = <Wrapper activity={activity}>{body}</Wrapper>;
    }
  }
  return <li className={`worklog-step kind-${described.kind}${failed ? " is-failed" : ""}${open && hasDetail ? " is-open" : ""}${match ? " is-match" : ""}${flags}`} data-step-id={step.id}>
    {hasDetail
      ? <button type="button" className="worklog-step-row" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>{head}</button>
      : <div className="worklog-step-row">{head}</div>}
    {body && <div className="worklog-step-detail" id={detailId}>{body}</div>}
  </li>;
}, (previous, next) => previous.match === next.match && previous.context === next.context && previous.flags === next.flags
  && sameStep(previous.step, next.step));

function sameStep(left: StepItem, right: StepItem): boolean {
  if (left.type !== right.type) return false;
  if (left.type === "message") return left.message === (right as typeof left).message;
  if (left.type === "activity") return left.activity === (right as typeof left).activity;
  const values = (right as typeof left).activities;
  return left.activities.length === values.length && left.activities.every((activity, index) => activity === values[index]);
}

function stepSearchText(step: StepItem): string {
  if (step.type === "message") return step.message.text;
  const activities = step.type === "activity" ? [step.activity] : step.activities;
  return activities.map((activity) => `${activity.title} ${activity.detail ?? ""}`).join(" ");
}

/** Steps mounted in an open log; longer runs continue in the Activity window. */
export const WORK_LOG_STEP_WINDOW = 60;
const STEP_WINDOW = WORK_LOG_STEP_WINDOW;
const LIVE_PREVIEW = 3;

export interface WorkLogProps {
  entry: WorkLogEntry;
  /** The Activity window is open on this run. */
  dialogOpen: boolean;
  /** Set only while this row is the current search hit. */
  searchQuery?: string;
  /** The newest work row in the thread: the only one that may show the task's error. */
  latest: boolean;
  providerLabel: string;
  onOpenActivity: (entry: WorkLogEntry, opener: HTMLElement | null, focusId?: string) => void;
  /** Sends the run's prompt row again, by id, with its images (local conversations only). */
  onRetry?: (promptId: string) => void;
  renderMessage: (message: ChatMessage) => ReactNode;
  renderSubAgents: (activities: Activity[]) => ReactNode;
}

export const WorkLog = memo(function WorkLog({
  entry, dialogOpen, searchQuery = "", latest, providerLabel, onOpenActivity, onRetry, renderMessage, renderSubAgents,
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
  const [expanded, setExpandedState] = useState(() => expandedRuns.get(runKey) ?? false);
  const setExpanded = useCallback((next: boolean) => {
    // The live run's key is shared by every run while it streams: its
    // open state must not carry over to the next one.
    if (runKey !== "live") expandedRuns.set(runKey, next);
    setExpandedState(next);
  }, [runKey]);
  const query = searchQuery.trim().toLowerCase();
  const open = expanded || Boolean(query);
  const bodyId = useId();
  const facts = useMemo(() => workFacts(entry.value), [entry.value]);
  // The turn's duration is stamped on its answer, which sits outside the log.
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
  const showSteps = open || live;
  const steps = useMemo(() => showSteps ? workSteps(entry.value) : [], [showSteps, entry.value]);
  const matches = useMemo(() => query ? new Set(steps.filter((step) => stepSearchText(step).toLowerCase().includes(query)).map((step) => step.id)) : null, [query, steps]);
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const openFull = useCallback((opener: HTMLElement | null, focusId?: string) => onOpenActivity(entryRef.current, opener, focusId), [onOpenActivity]);
  const context = useMemo<StepContext>(() => ({ live, canOpenFiles: Boolean(root), renderMessage, renderSubAgents, openFull }),
    [live, root, renderMessage, renderSubAgents, openFull]);

  // The live row hands over to its receipt with a short fade (CSS, motion-safe only).
  const [arriving] = useState(() => !live && (settledFromLive.get(runKey) ?? 0) > Date.now() - 1_500);
  useEffect(() => {
    if (!live) { settledFromLive.delete(runKey); return; }
    return () => { settledFromLive.set(runKey, Date.now()); };
  }, [live, runKey]);

  // A search hit inside the log scrolls its first matching step into view.
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!matches?.size) return;
    const frame = requestAnimationFrame(() => sectionRef.current?.querySelector(".worklog-step.is-match")?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [matches]);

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

  // ---- The row ----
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
  const summaryText = [lead, liveDetail, ...parts, facts.added || facts.removed ? `${facts.added} added, ${facts.removed} removed` : "", failedPart].filter(Boolean).join(", ");
  const canReview = !live && Boolean(root) && facts.files > 0 && state !== "interrupted";

  const toggle = () => {
    if (skillOnly || (!entry.value.length && !live)) { openFull(null); return; }
    setExpanded(!open);
  };

  // The head already names the step in progress; the preview shows what came before it.
  const preview = live && !open ? steps.filter((step) => step.type !== "spawns"
    && !(liveDetail && step.type === "activity" && stepRunning(step.activity))).slice(-LIVE_PREVIEW) : [];
  const liveSpawns = live && !open ? steps.flatMap((step) => step.type === "spawns" ? step.activities : []) : [];
  const mounted = steps.length > STEP_WINDOW ? steps.slice(-STEP_WINDOW) : steps;

  return <section ref={sectionRef} className={`worklog state-${state}${live ? " is-live" : ""}${attention ? " is-attention" : ""}${waiting ? " is-waiting" : ""}${open ? " is-open" : ""}${entry.unconfirmed || entry.completionUnconfirmed ? " is-unconfirmed" : ""}${query ? " is-search-hit" : ""}${arriving ? " is-arriving" : ""}`}
    aria-label={`${providerLabel} work`}>
    {/* Real operations are announced; thinking text changes every delta and is not. */}
    {live && <span className="sr-only" role="status">{waiting ? lead : `${entry.live?.label ?? "Working"}${liveDetail && !thought ? ` ${liveDetail}` : ""}`}</span>}
    <div className="worklog-head">
      <button type="button" className="worklog-toggle" data-activity-run={entry.runKey}
        aria-expanded={skillOnly ? dialogOpen : open} aria-controls={open ? bodyId : undefined} aria-haspopup={skillOnly ? "dialog" : undefined}
        aria-label={`${summaryText}. ${skillOnly ? "View activity" : open ? "Hide steps" : "Show steps"}`}
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); toggle(); }}>
        <span className="worklog-mark" aria-hidden="true">{Icon ? <Icon size={14} /> : <PixelStatus state={waiting ? "needs-you" : "working"} size="md" tone={waiting ? undefined : "current"} />}</span>
        <span className="worklog-lead" aria-hidden="true">{lead}</span>
        {liveDetail && (thought
          ? <span className="worklog-live-detail thought" aria-hidden="true">{liveThought(liveDetail) ?? liveDetail}</span>
          : <code className="worklog-live-detail" aria-hidden="true" title={liveDetail}>{liveDetail}</code>)}
        {!live && (parts.length > 0 || failedPart || facts.added || facts.removed || facts.warnings > 0) && <span className="worklog-facts" aria-hidden="true">
          {failedPart && <span className="worklog-fact-bad">{failedPart}</span>}
          {parts.map((part) => <span key={part}>{part}</span>)}
          {(facts.added || facts.removed) ? <DiffCounts added={facts.added} removed={facts.removed} /> : null}
          {facts.warnings > 0 && <span className="worklog-fact-warn">{plural(facts.warnings, "warning")}</span>}
        </span>}
        {live && <span className="worklog-live-meta ui-num" aria-hidden="true">
          {startedAt && <LiveClock since={startedAt} />}
          {facts.steps > 0 && <span>{plural(facts.steps, "step")}</span>}
        </span>}
        <ChevronRight className="worklog-chevron" size={14} aria-hidden="true" />
      </button>
      {canReview && <Button variant="ghost" size="sm" className="worklog-review" iconAfter={ChevronRight} onClick={() => openInChanges()}
        title="Open Tools › Changes. It shows the files as they are now, which can include later edits.">Review changes</Button>}
    </div>

    {/* While the answer streams, its text is the output; the steps are quiet. */}
    {live && !waiting && category !== "writing" && <QuietNote since={lastChangeAt} />}
    {(entry.unconfirmed || entry.completionUnconfirmed) && <p className="worklog-quiet">The provider went quiet without confirming the turn ended. Check the result before continuing.</p>}

    {preview.length > 0 && <ol className="worklog-steps worklog-preview" aria-label="Latest steps">
      {preview.map((step) => <StepRow key={step.id} step={step} match={false} context={context} />)}
    </ol>}
    {liveSpawns.length > 0 && <div className="worklog-live-agents">{renderSubAgents(liveSpawns)}</div>}

    {open && <div className="worklog-body" id={bodyId}>
      {steps.length > mounted.length && <Button variant="ghost" size="sm" className="worklog-earlier" iconAfter={Maximize2} onClick={(event) => openFull(event.currentTarget, steps[0]?.id)}>
        {plural(steps.length - mounted.length, "earlier step")} in the full activity
      </Button>}
      {mounted.length > 0
        ? <ol className="worklog-steps" aria-label="Steps">{mounted.map((step) => <StepRow key={step.id} step={step} match={Boolean(matches?.has(step.id))} context={context} />)}</ol>
        : <p className="worklog-quiet">{live ? "Steps appear here as the agent works." : "No steps were recorded for this run."}</p>}
      <WorkLogFooter entry={entry} live={live} onOpenFull={openFull} />
    </div>}

    {state === "failed" && !live && <TurnError providerLabel={providerLabel} taskError={taskError} entries={entry.value}
      onRetry={onRetry && latest && retryId ? () => onRetry(retryId) : undefined} />}
  </section>;
}, (previous, next) => previous.dialogOpen === next.dialogOpen && previous.searchQuery === next.searchQuery && previous.latest === next.latest
  && previous.providerLabel === next.providerLabel && previous.onOpenActivity === next.onOpenActivity && previous.onRetry === next.onRetry
  && previous.renderMessage === next.renderMessage && previous.renderSubAgents === next.renderSubAgents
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

function costLabel(cost: number) {
  if (cost > 0 && cost < 0.001) return "<$0.001";
  return `$${cost.toFixed(cost < 0.1 ? 3 : 2)}`;
}

/** Facts about the run as a whole: checks, a saved before/after diff, the cost, and the full record. */
function WorkLogFooter({ entry, live, onOpenFull }: {
  entry: WorkLogEntry;
  live: boolean;
  onOpenFull: (opener: HTMLElement) => void;
}) {
  const run = useWorkLogRun(entry.runKey);
  const review = useContext(TimelineRunReview);
  const { SavedRunDiff } = useTimelineEnvironment();
  const { checks, turnId } = useMemo(() => {
    const turnIds = new Set<string>();
    const found: Activity[] = [];
    for (const item of run?.entries ?? entry.value) {
      const values = item.kind === "message" || item.kind === "activity" ? [item.value] : item.value;
      for (const value of values) {
        if (value.turnId) turnIds.add(value.turnId);
        if ("projectCheck" in value && value.projectCheck) found.push(value as Activity);
      }
    }
    // Several provider ids in one run (legacy recovery): never guess which snapshot belongs.
    return { checks: found, turnId: turnIds.size === 1 ? [...turnIds][0] : undefined };
  }, [run, entry.value]);
  const snapshots = useMemo(() => review && turnId
    ? review.checkpoints.filter((item) => item.threadId === review.threadId && item.turnId === turnId
      && item.beforeCommit && item.afterCommit && item.workspacePath && item.status !== "safety")
    : [], [review, turnId]);
  const snapshot = snapshots.length === 1 ? snapshots[0] : null;
  const cost = review?.estimates?.find((estimate) => estimate.turnId === turnId)?.cost;
  return <>
    {SavedRunDiff && turnId && !live && <div className="worklog-saved-diff"><SavedRunDiff key={turnId} turnId={turnId} /></div>}
    {checks.length > 0 && <ul className="worklog-checks" aria-label="Project checks">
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
    <div className="worklog-footer">
      {snapshot && review && !live && <Button variant="ghost" size="sm" icon={FileDiff} disabled={review.busy} onClick={() => review.review(snapshot)}
        title={snapshot.overlappingRun ? "Another task shared this folder. Its changes may be included." : "Open this run’s before-and-after diff and restore options in Checkpoints"}>
        Saved diff{snapshot.changedFiles !== undefined ? ` · ${plural(snapshot.changedFiles, "file")}` : ""}
        {snapshot.additions !== undefined && snapshot.deletions !== undefined ? <DiffCounts added={snapshot.additions} removed={snapshot.deletions} /> : null}
      </Button>}
      {cost != null && !live && <span className="worklog-cost ui-num" title="API-equivalent estimate for usage attributed to this turn. Separately metered sub-agents are excluded.">Main turn · {costLabel(cost)} estimated</span>}
      <Button variant="ghost" size="sm" iconAfter={Maximize2} onClick={(event) => onOpenFull(event.currentTarget)}>Open full activity</Button>
      {/* What the old run summary offered after a run: the next steps. */}
      {review && !live && <Menu label="More for this run" placement="bottom" align="end"
        trigger={(props) => <IconButton {...props} size="sm" icon={Ellipsis} label="More for this run" />}>
        <MenuItem icon={GitCommitHorizontal} onSelect={() => review.open("commit")}>Commit current changes…</MenuItem>
        <MenuItem icon={GitPullRequest} onSelect={() => review.open("pulls")}>Pull request</MenuItem>
        <MenuItem icon={Gauge} onSelect={() => review.open("usage")}>Thread usage</MenuItem>
      </Menu>}
    </div>
  </>;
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

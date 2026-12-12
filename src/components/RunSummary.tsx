import { createContext, useContext, useMemo } from "react";
import { ChevronRight, FileCode2, FileDiff, TerminalSquare } from "lucide-react";
import type { Activity } from "../types";
import { splitChangePath } from "../lib/gitChanges";
import { presentManagedAgentActivities } from "../lib/managedAgentActivity";
import { TimelineProjectRoot, projectRelativePath } from "./TimelineProjectRoot";
import { TimelineRunReview } from "./TimelineRunReview";
import { useTimelineEnvironment } from "./TimelineEnvironment";
import type { TimelineRun, WorkItemEntry } from "./ChatTimeline";

export const SummaryRuns = createContext<ReadonlyMap<string, TimelineRun>>(new Map());

/** Changed paths named by a file step: Codex lists them as detail lines, other providers title the step with its path. */
function fileStepPaths(activity: Activity): string[] {
  if (activity.itemCount !== undefined || /^\d+ file changes?$/.test(activity.title.trim())) {
    return (activity.detail ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  }
  const title = activity.title.trim();
  return title && !/\s/.test(title) ? [title] : [];
}

export const unsuccessfulStep = (activity: Activity) => ["failed", "error", "declined", "cancelled", "interrupted"].includes(activity.status ?? "");

/** Read the same full, chronological run as the details window. An agent's
 * prose and a successful command alone are never evidence of verification. */
function workDigest(entries: WorkItemEntry[]) {
  const turnIds = new Set<string>();
  const rows: Activity[] = [];
  for (const item of entries) {
    if (item.kind === "message") {
      if (item.value.turnId) turnIds.add(item.value.turnId);
    } else if (item.kind === "activity") rows.push(item.value);
    else rows.push(...item.value);
  }
  const files = new Set<string>();
  const agents = new Set<string>();
  const models = new Set<string>();
  const failed: Activity[] = [];
  const checks: Activity[] = [];
  let latest: Activity | undefined;
  for (const activity of rows) if (activity.turnId) turnIds.add(activity.turnId);
  for (const activity of presentManagedAgentActivities(rows)) {
    if (activity.projectCheck) checks.push(activity);
    else if (unsuccessfulStep(activity)) failed.push(activity);
    if (activity.kind === "command" && activity.workType !== "research") latest = activity;
    if (activity.kind === "file" && !unsuccessfulStep(activity)) {
      for (const path of fileStepPaths(activity)) files.add(path);
    }
    if (activity.agent?.action === "spawn" && activity.agent.threadIds?.length) {
      for (const child of activity.agent.threadIds) agents.add(child);
      if (activity.agent.modelSource === "execution" && activity.agent.model) models.add(activity.agent.model);
    }
  }
  // Legacy recovery can put several unrelated provider IDs in one logical
  // run. Never guess which one's snapshot or token receipt to attach.
  const turnId = turnIds.size === 1 ? [...turnIds][0] : undefined;
  return { latest, files: [...files], agents: agents.size, models: [...models], failed, checks, turnId };
}

/** The last few lines of a command's output; a lone folder path is not output. */
function outputTail(detail: string | undefined): string {
  const lines = (detail ?? "").split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
  if (lines.length === 1 && /^(\/|[A-Za-z]:\\)\S*$/.test(lines[0])) return "";
  return lines.slice(-3).join("\n");
}

function openChangedFile(path: string) {
  window.dispatchEvent(new CustomEvent("mythra:open-changes", { detail: { path } }));
}

function costLabel(cost: number) {
  if (cost > 0 && cost < 0.001) return "<$0.001";
  return `$${cost.toFixed(cost < 0.1 ? 3 : 2)}`;
}

/** The run's duration and operation counts stay visible in the opener. */
export function RunSummary({ id, runKey, onFullActivity }: {
  id: string;
  runKey: string;
  onFullActivity: (opener: HTMLButtonElement) => void;
}) {
  const run = useContext(SummaryRuns).get(runKey);
  const digest = useMemo(() => workDigest(run?.entries ?? []), [run]);
  const root = useContext(TimelineProjectRoot);
  const review = useContext(TimelineRunReview);
  const { SavedRunDiff } = useTimelineEnvironment();
  const snapshots = useMemo(() => review && digest.turnId
    ? review.checkpoints.filter((item) => item.threadId === review.threadId && item.turnId === digest.turnId
      && item.beforeCommit && item.afterCommit && item.workspacePath && item.status !== "safety")
    : [], [review?.checkpoints, review?.threadId, digest.turnId]);
  const snapshot = snapshots.length === 1 ? snapshots[0] : null;
  const cost = review?.estimates?.find((entry) => entry.turnId === digest.turnId)?.cost;
  const latest = digest.latest;
  const tail = outputTail(latest?.detail?.slice(-2_000));
  const failed = latest && unsuccessfulStep(latest);
  const failures = digest.failed.filter((item) => item !== latest);
  return <div className="work-digest" id={id} role="region" aria-label="Run summary">
    {SavedRunDiff && digest.turnId && <SavedRunDiff key={digest.turnId} turnId={digest.turnId} />}
    {snapshot && review && <section className="work-digest-section">
      <div className="work-digest-facts">
        <button type="button" className="work-digest-full" onClick={() => review.review(snapshot)}
          disabled={review.busy} title="Open this run’s before-and-after diff and restore options in Checkpoints">
          <FileDiff size={13} aria-hidden="true" />Review saved diff
        </button>
        {snapshot.changedFiles !== undefined && <span>{snapshot.changedFiles} {snapshot.changedFiles === 1 ? "file" : "files"}
          {snapshot.additions !== undefined && snapshot.deletions !== undefined && <> · +{snapshot.additions} −{snapshot.deletions}</>}
        </span>}
      </div>
      <small>{snapshot.overlappingRun ? "Another task shared this folder. Its changes may be included." : "Folder changes between the two snapshots."}</small>
    </section>}
    {(digest.agents > 0 || cost != null) && <div className="work-digest-facts">
      {digest.agents > 0 && <span>{digest.agents} sub-agent{digest.agents === 1 ? "" : "s"}{digest.models.length > 0 && ` · ${digest.models.join(", ")}`}</span>}
      {cost != null && <span title="API-equivalent estimate for usage attributed to this turn. Separately metered sub-agents are excluded.">Main turn · {costLabel(cost)} estimated</span>}
    </div>}
    {digest.checks.length > 0 ? <section className="work-digest-section">
      <h4>Project checks</h4>
      {digest.checks.map((step) => {
        const result = step.projectCheck!;
        return <div className="work-digest-command" key={step.id}>
          <code title={step.detail}>{step.detail}</code>
          <span className={result.status === "passed" ? "work-digest-pass" : "work-digest-chip"}>{result.status}{result.exitCode !== null && ` · exit ${result.exitCode}`}</span>
        </div>;
      })}
    </section> : root && <small>No saved project check result recorded for this run.</small>}
    {failures.length > 0 && <section className="work-digest-section">
      <h4>Unsuccessful steps <span>{failures.length}</span></h4>
      {failures.slice(-3).map((step) => <div className="work-digest-command failed" key={step.id}>
        <code title={step.title}>{step.title}</code><span className="work-digest-chip">{step.status}</span>
      </div>)}
      {failures.length > 3 && <small>Showing the last three. See Full activity for earlier attempts.</small>}
    </section>}
    {latest && <section className="work-digest-section">
      <h4>Latest command</h4>
      <div className={`work-digest-command${failed ? " failed" : ""}`}>
        <TerminalSquare size={12} aria-hidden="true" />
        <code title={latest.title}>{latest.title.split("\n")[0]}</code>
        {failed && <span className="work-digest-chip">{latest.status}</span>}
      </div>
      {tail && <pre className="work-digest-output">{tail}</pre>}
    </section>}
    {digest.files.length > 0 && <section className="work-digest-section">
      {/* The destination is said once, at rest (Sol M13): a file opens its
          diff as it is now, which can include edits made after this run. */}
      <h4>Files reported <span>{digest.files.length}</span>{root && <small className="work-digest-files-hint">Opens the current diff</small>}</h4>
      <ul className="work-digest-files">
        {digest.files.map((path) => {
          // Project-relative, like the Tools panel dock; the absolute path stays in the tooltip.
          const { name, directory } = splitChangePath(projectRelativePath(path, root));
          const label = <>
            <FileCode2 size={12} aria-hidden="true" />
            <span className="work-digest-file-name">{name}</span>
            {directory && <span className="work-digest-file-dir"><bdi dir="ltr">{directory}</bdi></span>}
          </>;
          return <li key={path}>{root ? (
            <button type="button" className="work-digest-file-row" onClick={() => openChangedFile(path)} title={`View current diff of ${path}`} aria-label={`View current diff of ${path}`}>
              {label}<span className="work-digest-file-action" aria-hidden="true">View current diff</span>
            </button>
          ) : <div className="work-digest-file-row" title={path}>{label}</div>}</li>;
        })}
      </ul>
    </section>}
    <div className="work-digest-facts">
      <button type="button" className="work-digest-full" onClick={(event) => onFullActivity(event.currentTarget)}>Full activity<ChevronRight size={12} aria-hidden="true" /></button>
      {review && root && <>
        <button type="button" className="work-digest-full" onClick={() => review.open("commit")} title="Review current changes and open the commit form">Commit current changes…</button>
        <button type="button" className="work-digest-full" onClick={() => review.open("pulls")}>Pull requests</button>
        <button type="button" className="work-digest-full" onClick={() => review.open("usage")}>Thread usage</button>
      </>}
    </div>
  </div>;
}

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { Check, ChevronRight, FolderTree, History, ListTree, RefreshCw, ShieldCheck, Shrink, Sparkles, WrapText } from "lucide-react";
import { DiffFileSections, DiffWrapToolbar, setDiffWrap, useDiffWrap } from "../DiffView";
import { FileBrowser, type FileBrowserSource } from "../FileBrowser";
import { ChecksControl } from "../ChecksControl";
import type { GitPathAction } from "../GitChangesView";
import { GitPanel, type GitPanelAction, type GitPanelDraft } from "../GitPanel";
import { ThreadUsagePanel, threadUsageCanCompact } from "../ThreadUsagePanel";
import { ThreadPullRequestPanel } from "../ThreadPullRequestPanel";
import { useSessionThreadPullRequest } from "../../hooks/useThreadPullRequest";
import { RemotePullRequestActivity } from "./RemotePullRequestActivity";
import { useRemoteCommand } from "./useRemoteCommand";
import { useRemoteDiscovery } from "./useRemoteDiscovery";
import { useRemoteWorkers } from "./useRemoteWorkers";
import { workerRuntime } from "../../lib/remote/workerReads";
import { useRemoteOutbox } from "../../lib/remote/outbox";
import { AgentsPanel, CapabilitiesSummary, CheckpointsView, DockNote, Empty, SectionHeading, StudioDockFrame, TerminalPanelHost, ToolMenu, ToolToolbar, WorktreeSection, type AgentRecord, type McpView, type StudioTab } from "../StudioDock";
import { AgentsTool } from "../tools/AgentsTool";
import { TaskBar, type TaskChip } from "../tools/TaskBar";
import { AppActionMenu } from "../AppActionMenu";
import { Button, IconButton } from "../ui";
import { resolveStudioDestination, type StudioDestination, type StudioSection } from "../../lib/studioTabs";
import { requestStudioSection, useStudioSectionRequests } from "../../lib/studioSections";
import { confirmDialog } from "../../lib/confirmDialog";
import type { CheckpointRecord, CheckpointRestoreTarget } from "../../lib/checkpoints";
import type { ProjectCheckResult } from "../../lib/projectChecks";
import { parseDiffSections } from "../../lib/gitDiff";
import type { GitChangeArea } from "../../lib/gitInspection";
import { joinPath } from "../../lib/paths";
import type { GitRoute, ProjectGitInspection, ProjectPullRequestAccess } from "../../lib/projectGit";
import type { PullRequestTarget } from "../../lib/pullRequests";
import { MAX_THREAD_PULL_REQUESTS, threadArchiveBlockedReason } from "../../lib/threadPullRequests";
import { accessReason, hostProjectWrite, hostRead, hostWrite, writeHostRepository } from "../../lib/remote/remoteActions";
import { expectRemoteRun, remoteTerminal, remoteTerminalKey, useRemoteTerminals, type RemoteTerminalStatus } from "../../lib/remote/remoteTerminal";
import { useRemoteWorkflowLaunch } from "./RemoteWorkflowLaunch";
import { elapsedLabel, HostTerminalSessionList, useHostTerminalSessions, useHostTerminalViewer, useReattachOwnSession } from "./RemoteTerminalSessions";
import { cachedPanel, panelKey, rememberPanel } from "../../lib/remote/panelCache";
import { remotePullRequests } from "../../lib/remote/remotePullRequests";
import { forkRemoteThread, refreshRemoteContext, remoteContextKey, runRemoteRowAction, useRemoteContext } from "../../lib/remote/remoteWork";
import { viewerRequest } from "../../lib/remote/viewerBridge";
import { useRemoteDevices } from "../../lib/remote/devices";
import { machineActions } from "../../lib/remote/activeMachine";
import { openRemoteThread, selectRemoteThread, useRemoteStore } from "../../lib/remote/remoteStore";
import type { CheckpointDiffResult, CheckpointListResult, FilePreviewResult, FilesListResult, GitDiffResult, GitLogResult, GitStatusResult, RepositoryWriteAction, RevertPreviewResult, WireHostProcessPolicy, StudioTarget, WireGitHubAccess, WireCheckpoint, WireGitChange, WorktreeStatusResult } from "../../lib/remote/wire-studio";
import type { HostContextResult } from "../../lib/remote/wire";
import type { WireResourceResult, WireUsageDetail } from "../../lib/remote/wire-resources";
import { addRemoteFeedback } from "../../lib/remote/remoteFeedback";
import type { CommitMessageSuggestion } from "../../lib/commitMessages";
import type { OwnershipLinks } from "../../lib/nativeAgentLinks";
import type { Provider } from "../../types";
import type { GitWorkflowControls, GitWorkspaceSnapshot } from "../../lib/gitWorkspace";
import type { ThreadUsageSummary } from "../../lib/threadUsage";
import type { ThreadWorktreeRecord } from "../../lib/worktrees";

const MAX_LIST_PAGES = 5;
type HostGitAction = "init" | "branch" | "stage" | "unstage" | "commit" | "push" | "pull" | "fetch" | "revert" | "revertAll";
const noop = () => undefined;

/** The host hands out opaque handles. The browser thinks in paths, so this
 * remembers which handle each shown path came from. */
function hostFiles(device: string, target: StudioTarget): FileBrowserSource & { fileId(path: string): string | undefined } {
  const handles = new Map<string, string>();
  return {
    fileId: (path) => handles.get(path),
    async list(path) {
      const parentId = handles.get(path);
      const entries = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
        const result: FilesListResult = await viewerRequest(device, "files.list", { ...target, ...(parentId ? { parentId } : {}), ...(cursor ? { cursor } : {}) });
        for (const entry of Array.isArray(result?.entries) ? result.entries : []) {
          handles.set(joinPath(path, entry.name), entry.id);
          entries.push({ fileName: entry.name, isDirectory: entry.kind === "directory", isFile: entry.kind === "file" });
        }
        cursor = result.cursor;
        if (!cursor) break;
      }
      return { entries };
    },
    async search(query, root) {
      const result = await viewerRequest<{ files: { id: string; name: string; relativePath: string }[] }>(device, "files.search", { ...target, query });
      return { files: (Array.isArray(result?.files) ? result.files : []).map((file) => {
        handles.set(joinPath(root, file.relativePath), file.id);
        return { root, path: file.relativePath, file_name: file.name, score: 0 };
      }) };
    },
    async preview(_root, path) {
      const fileId = handles.get(path);
      if (!fileId) throw new Error("That file is no longer available.");
      const result = await viewerRequest<FilePreviewResult>(device, "files.preview", { ...target, fileId });
      return { text: result.text, truncated: result.truncated, binary: result.binary };
    },
  };
}

/** Reads one thing from the host for an open panel. Nothing here polls. */
function useHostData<T>(load: (() => Promise<T>) | null, key: string): { data: T | null; failed: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(() => (cachedPanel(key) as T | undefined) ?? null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    setData((cachedPanel(key) as T | undefined) ?? null);
    setFailed(false);
    const read = latest.current;
    if (!read) return;
    let current = true;
    read().then((value) => { rememberPanel(key, value); if (current) setData(value); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [key, revision]);
  return { data, failed, reload: useCallback(() => setRevision((value) => value + 1), []) };
}

function Reason({ text }: { text: string | null | undefined }) {
  return text ? <DockNote tone="warning" icon={ShieldCheck} role="status">{text}</DockNote> : null;
}

const REVIEW_BASELINE = { baseline: "HEAD", source: "repository" } as const;
const CHANGE_AREAS: Record<GitPathAction, readonly GitChangeArea[]> = { stage: ["unstaged", "untracked"], unstage: ["staged"], revert: ["unstaged", "staged", "untracked"] };

/** Git changes on the other machine, from the Git tab or Review center alike. */
function useHostGitWrites({ device, name, target, revision, allowed, reason, onResult, onChanged }: {
  device: string; name: string; target: StudioTarget; revision: string; allowed: boolean; reason: string;
  onResult: (message: string) => void; onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const changeIds = useRef(new Map<string, string>());
  const remember = useCallback((changes: readonly WireGitChange[]) => { changeIds.current = new Map(changes.map((change) => [`${change.area}:${change.path}`, change.id])); }, []);
  const write = useCallback(async (action: HostGitAction, extra: Record<string, unknown> = {}) => {
    if (!allowed) { onResult(reason); return false; }
    setBusy(true);
    const outcome = await hostWrite<{ output?: string }>(device, name, "git.write", { ...target, revision, action, ...extra });
    onResult(outcome.ok ? outcome.result?.output ?? "" : outcome.message);
    setBusy(false);
    if (outcome.ok) onChanged?.();
    return outcome.ok;
  }, [allowed, device, name, onChanged, onResult, reason, revision, target]);
  /** The host says what would change first, and the write answers that preview. */
  const revert = useCallback((action: "revert" | "revertAll", question: string, changeId?: string) => {
    if (!allowed) { onResult(reason); return; }
    hostRead<RevertPreviewResult>(device, "git.revert.preview", { ...target, ...(changeId ? { changeId } : {}) }).then(async (preview) => {
      const kept = preview.preservedPaths.length ? `\n\n${preview.preservedPaths.length} staged ${preview.preservedPaths.length === 1 ? "file stays" : "files stay"} as ${preview.preservedPaths.length === 1 ? "it is" : "they are"}.` : "";
      if (await confirmDialog(`${question}\n\n${preview.restorePaths.length} ${preview.restorePaths.length === 1 ? "file goes" : "files go"} back to the last commit. This can't be undone.${kept}`, { tone: "danger" })) void write(action, { resourceId: preview.previewId, confirmed: true });
    }, () => onResult(`Mythra Code couldn't check that change on ${name}. Refresh and try again.`));
  }, [allowed, device, name, onResult, reason, target, write]);
  const pathAction = useCallback((action: GitPathAction, path: string) => {
    const resourceId = CHANGE_AREAS[action].map((area) => changeIds.current.get(`${area}:${path}`)).find(Boolean);
    if (!resourceId) { onResult("That change is no longer available. Refresh and try again."); return; }
    if (action !== "revert") { void write(action, { resourceId }); return; }
    revert("revert", `Undo the changes to “${path}” on ${name}?`, resourceId);
  }, [name, onResult, revert, write]);
  return { busy, changeIds, remember, write, revert, pathAction };
}

/** What the remote Changes tool adds to the shared Git panel: checks, the AI
 *  review, the turn's diff and its notices. The panel itself (list, per-file
 *  preview, Stage all / Unstage all / Revert all, commit and the AI message)
 *  is HostGit on its Changes surface, as locally. */
type HostChangesSlots = Pick<ComponentProps<typeof GitPanel>, "toolbarStart" | "toolbarActions" | "toolbarExtra" | "toolbarMeta" | "diffView" | "diffCount" | "footerNote">;

function HostChanges({ device, name, target, context, views, renderGit }: { device: string; name: string; target: StudioTarget; context: HostContextResult | undefined; views: ReactNode; renderGit: (slots: HostChangesSlots, onChanged: () => void) => ReactNode }) {
  const connected = useRemoteDevices((state) => state.snapshot?.devices.find((entry) => entry.fingerprint === device)?.state === "connected");
  const { handle: checking, latest: lastCheck, set: setChecking } = useRemoteCommand(device, "checks.status", target, connected);
  const revision = context?.revision ?? "";
  const discovery = useRemoteDiscovery(device, name, "check", target, revision);
  // The host's last finished run, in the shape the real control shows.
  const checkResult = useMemo<ProjectCheckResult | null>(() => !lastCheck?.command || !lastCheck.updatedAt ? null : {
    id: lastCheck.id, projectId: target.workspaceId, threadId: target.threadId ?? null, cwd: `On ${name}`, command: lastCheck.command, head: null,
    startedAt: lastCheck.createdAt ?? lastCheck.updatedAt, finishedAt: lastCheck.updatedAt, exitCode: lastCheck.value ?? null, output: lastCheck.text ?? "", outputTruncated: (lastCheck.text?.length ?? 0) >= 12_000,
    status: lastCheck.status === "interrupted" ? "cancelled" : lastCheck.status === "completed" && !lastCheck.value ? "passed" : lastCheck.status === "uncertain" ? "error" : "failed",
  }, [lastCheck, name, target.threadId, target.workspaceId]);
  const [notice, setNotice] = useState("");
  const canCheck = Boolean(context?.capabilities.terminal);
  const canGit = Boolean(context?.capabilities.gitWrite && context.capabilities.terminal);
  const checkRevision = { workspaceId: target.workspaceId, ...(target.threadId ? { threadId: target.threadId } : {}), revision };
  // The status read gives the summary and the ids the turn diff's stage and discard buttons use.
  const { data: status, failed, reload } = useHostData(() => viewerRequest<GitStatusResult>(device, "git.status", target), panelKey(device, "git.status", target));
  const reloadTurnRef = useRef<() => void>(noop);
  const refresh = useCallback(() => { reload(); reloadTurnRef.current(); }, [reload]);
  const { busy: gitBusy, remember, pathAction } = useHostGitWrites({ device, name, target, revision, allowed: canGit, reason: accessReason(name, "change Git", "Git changes and Terminal"), onResult: setNotice, onChanged: refresh });
  const changes = useMemo(() => Array.isArray(status?.changes) ? status.changes : [], [status?.changes]);
  useEffect(() => { remember(changes); }, [changes, remember]);
  // What this turn changed, when the host has that: the Diff view.
  const { data: turn, reload: reloadTurn } = useHostData(target.threadId ? () => hostRead<WireResourceResult>(device, "review.diff", { ...target }) : null, panelKey(device, "review.diff", target));
  reloadTurnRef.current = reloadTurn;
  const turnDiff = turn?.reviewDiff?.text ? turn.reviewDiff : null;
  const sections = useMemo(() => parseDiffSections(turnDiff?.text ?? ""), [turnDiff?.text]);
  const stagedPaths = useMemo(() => changes.filter((change) => change.area === "staged").map((change) => change.path), [changes]);
  const [reviewing, setReviewing] = useState(false);
  const diffWrap = useDiffWrap();
  const review = () => {
    setReviewing(true);
    void hostWrite(device, name, "review.start", { ...checkRevision }).then((outcome) => { setReviewing(false); setNotice(outcome.message); });
  };
  /** Stays on this device until it goes out with the next message. */
  const addCheckNote = (result: ProjectCheckResult) => addRemoteFeedback({
    kind: "check", command: result.command, cwd: result.cwd, checkedAt: result.finishedAt, status: result.status, exitCode: result.exitCode,
    output: result.output, outputTruncated: result.outputTruncated,
  }, result.status === "error" ? "Investigate why this check could not run, fix the cause, and rerun it." : "Investigate and fix this failed check, then rerun it to verify the fix.");
  const readOnlyChecks = canCheck && !context?.processPolicy?.checksBlockedReason && context?.processPolicy?.readOnly;
  const notes = readOnlyChecks || notice || failed ? <>
    {/* Read only still lets checks run, as it does here; it is a warning, not a block. */}
    {readOnlyChecks && <Reason text={context?.processPolicy?.readOnlyReason ?? `This thread is Read only on ${name}. Checks can still run.`} />}
    <Reason text={notice} />
    {failed && <Reason text={`Mythra Code couldn't read changes on ${name}. Try again.`} />}
  </> : undefined;
  return <>{renderGit({
    toolbarStart: <>{views}<span className="diff-summary-meta">{status ? `${status.changedFiles} file${status.changedFiles === 1 ? "" : "s"} changed` : failed ? "Not available" : "Reading changes…"}</span></>,
    toolbarMeta: `On ${name}`,
    toolbarActions: <>
      <IconButton size="sm" icon={Sparkles} onClick={review} disabled={!target.threadId || !context || reviewing} label={target.threadId ? `Ask the model on ${name} to review the working changes` : "Open a thread to request a review"} />
      {sections.length > 0 && <IconButton size="sm" className="diff-wrap-toggle" icon={WrapText} pressed={diffWrap} label={diffWrap ? "Wrap long lines: on" : "Wrap long lines"} onClick={() => setDiffWrap(!diffWrap)} />}
    </>,
    toolbarExtra: <ChecksControl command={context?.check?.command} running={Boolean(checking)} runningCommand={lastCheck?.command} startedAt={checking ? lastCheck?.createdAt ?? null : null} result={checkResult} onAddFeedback={addCheckNote}
      disabledReason={!canCheck ? accessReason(name, "run checks", "Terminal") : context?.processPolicy?.checksBlockedReason ?? undefined}
      discovery={canCheck ? discovery : undefined} discoveryModelNote={`The model saved on ${name}${context?.discovery?.model ? ` · ${context.discovery.model}` : ""}`}
      onRun={() => { void hostWrite<{ processHandle?: string }>(device, name, "checks.start", checkRevision).then((outcome) => { setNotice(outcome.message); if (outcome.ok) setChecking(outcome.result?.processHandle ?? "running"); }); }}
      onStop={() => { if (checking) void hostWrite(device, name, "checks.stop", { ...checkRevision, processHandle: checking }).then((outcome) => { setNotice(outcome.message); if (outcome.ok) setChecking(null); }); }}
      onSave={(command) => { void hostProjectWrite(device, name, target.workspaceId, "projects.check.set", { command }).then((outcome) => { setNotice(outcome.message); if (outcome.ok) void refreshRemoteContext(device, target.workspaceId, target.threadId); }); }} />,
    ...(sections.length ? {
      diffCount: sections.length,
      diffView: <DiffWrapToolbar.Provider value>
        <p className="tool-section-heading panel-label">{turnDiff?.source === "runtime" ? "Working changes" : "Repository changes"}</p>
        <DiffFileSections sections={sections} readOnly={!canGit || gitBusy} readOnlyReason={canGit ? "Mythra Code is finishing the last change." : accessReason(name, "change Git", "Git changes and Terminal")}
          stagedPaths={stagedPaths} feedbackDiff={turnDiff ? { baseline: turnDiff.baseline, source: turnDiff.source } : REVIEW_BASELINE} onPathAction={pathAction} onUnstage={(path) => pathAction("unstage", path)} />
        {turnDiff?.truncated && <Reason text="This turn's diff is shortened here. Pick a file in the list to read it in full." />}
      </DiffWrapToolbar.Provider>,
    } : {}),
    footerNote: notes,
  }, refresh)}</>;
}

function HostTerminal({ device, name, target, allowed, policy, taskBar }: { device: string; name: string; target: StudioTarget; allowed: boolean; policy: WireHostProcessPolicy | undefined; taskBar?: ReactNode }) {
  const session = useMemo(() => remoteTerminal(device, target.workspaceId), [device, target.workspaceId]);
  const view = useRemoteTerminals((state) => state.views[remoteTerminalKey(device, target.workspaceId)]);
  const platform = useRemoteDevices((state) => state.snapshot?.devices.find((entry) => entry.fingerprint === device)?.platform);
  const connectionState = useRemoteDevices((state) => state.snapshot?.devices.find((entry) => entry.fingerprint === device)?.state);
  // Each time the link comes back is a new chance to reconnect a command started here.
  const [connection, setConnection] = useState(0);
  const lastState = useRef(connectionState);
  useEffect(() => { if (lastState.current !== "connected" && connectionState === "connected") setConnection((value) => value + 1); lastState.current = connectionState; }, [connectionState]);
  const connected = connectionState === "connected";
  const { list: sessions, error: listError, reload: reloadSessions } = useHostTerminalSessions(device, target.workspaceId, allowed && connected);
  const { failure: reattachFailure, retry: retryReattach } = useReattachOwnSession(device, target.workspaceId, allowed && connected, String(connection));
  // A session picked from the list: reattached when the host allows it, otherwise shown read-only.
  const [watching, setWatching] = useState<string | null>(null);
  const viewer = useHostTerminalViewer(device, target.workspaceId, watching);
  const busy = Boolean(view?.running || view?.opening);
  useEffect(() => { if (!busy) reloadSessions(); }, [busy, reloadSessions]);
  const select = (entry: RemoteTerminalStatus) => {
    if (watching === entry.terminalId) { setWatching(null); return; }
    if (entry.attachable && entry.running && !busy) { setWatching(null); void session.attach(entry.terminalId).catch(() => reloadSessions()); return; }
    setWatching(entry.terminalId);
  };
  // Starting, typing and stopping need Terminal access and a command this device may control.
  // Read only (the sandbox) still allows safe commands, so it is only a warning.
  const observer = Boolean(view?.readOnly);
  const canRunHere = allowed && connected;
  const canControl = canRunHere && !observer && !watching;
  const controlReason = !allowed ? accessReason(name, "run commands", "Terminal")
    : !connected ? `${name} isn't connected right now.`
    : watching ? "This is a read-only view of that command. Choose it again to go back."
    : observer ? `This command was started on ${name}, so only it can type into it or stop it. You can watch it here.` : undefined;
  const reason = !allowed ? accessReason(name, "run commands", "Terminal")
    : watching ? viewer.status?.notice || (viewer.status ? viewer.status.running ? `Watching a command on ${name}. Choose it again to go back.` : `That command has ended${viewer.status.exitCode === null ? "" : ` · exit ${viewer.status.exitCode}`} · ${elapsedLabel(viewer.status.elapsedMs)}.` : `Reading that command's output from ${name}…`)
    : observer ? `This command was started on ${name}. You can watch it here.`
    : policy?.processPolicyReason ?? (policy?.terminalBusy && !busy ? `A terminal command is already running on ${name}.` : null)
    ?? (view?.notice || (view && !view.running && typeof view.exitCode === "number" && view.exitCode !== 0 ? `Stopped · exit ${view.exitCode}.` : ""));
  const onInput = useCallback((data: string) => session.write(name, data), [name, session]);
  const onResize = useCallback((columns: number, rows: number) => session.resize(name, columns, rows), [name, session]);
  const onRun = useCallback(async (command: string) => {
    await session.run(name, target.threadId, command);
    const after = useRemoteTerminals.getState().views[remoteTerminalKey(device, target.workspaceId)];
    reloadSessions();
    return Boolean(after?.running || after?.terminalId);
  }, [device, name, reloadSessions, session, target.threadId, target.workspaceId]);
  const onStop = useCallback(() => session.stop(name), [name, session]);
  const onClear = useCallback(() => session.clear(), [session]);
  return <>
    <Reason text={reason} />
    {reattachFailure && <DockNote tone="error" icon={ShieldCheck} role="alert">{reattachFailure}{" "}
      <button type="button" className="secondary-button" onClick={retryReattach}>Retry</button></DockNote>}
    <TerminalPanelHost outputStore={watching ? viewer.store : session.store} scope={`${device}/${target.workspaceId}${watching ? `/${watching}` : ""}`} scopeLabel={name} shell={platform === "windows" ? "Command Prompt" : platform === "macos" ? "zsh" : "shell"}
      running={watching ? Boolean(viewer.status?.running) : busy}
      runningCommand={watching ? viewer.status?.command ?? "" : view?.command ?? ""} runningElsewhere={NO_ELSEWHERE} readOnly={Boolean(policy?.readOnly)}
      canRun={canRunHere && !watching} canControl={canControl} {...(controlReason ? { controlReason } : {})}
      taskBar={taskBar}
      sessionList={<HostTerminalSessionList sessions={sessions} name={name} selected={watching} ownId={view?.terminalId} error={listError} onSelect={select} />}
      onRun={onRun} onStop={onStop} onClear={onClear} onInput={onInput} onResize={onResize} />
  </>;
}
const NO_ELSEWHERE: { scope: string; command: string }[] = [];

const AREA_MARK: Partial<Record<GitChangeArea, string>> = { staged: "M ", unstaged: " M", untracked: "??" };
const PUBLISH_RECHECK_MS = 15_000;
const MOST_DIFF_FILES = 40;
const MOST_DIFF_CHARS = 256 * 1024;
const NO_LINKS = {};
const NO_MANAGED_LINKS: OwnershipLinks = {};
const NOT_HERE_YET = (what: string, name: string) => `${what} on ${name} isn't available from here yet.`;
/** Which of the host's listed changes a path action means. */
/** The host keeps a checkpoint's commits and folder. Their presence is all the panel needs. */
const HOST_ONLY = "host";
const checkpointRecord = ({ restorable, status, ...checkpoint }: WireCheckpoint): CheckpointRecord => ({ ...checkpoint, status: status as CheckpointRecord["status"],
  ...(restorable.before ? { workspacePath: HOST_ONLY, beforeCommit: HOST_ONLY } : {}), ...(restorable.after ? { afterCommit: HOST_ONLY } : {}) });
function HostGit({ device, name, target, revision, allowed, canWork, threadBusy, surface, route, draft, worktreeSection, changesSlots, onChanged, onDraft, onTab }: {
  device: string; name: string; target: StudioTarget; revision: string; allowed: boolean; canWork: boolean; threadBusy: boolean; surface: "changes" | "repository" | "pulls"; route: GitRoute | null;
  draft: GitPanelDraft | undefined; worktreeSection?: ReactNode; onDraft: (draft: GitPanelDraft) => void;
  /** Changes surface: what HostChanges adds (checks, review, the turn's diff). */
  changesSlots?: HostChangesSlots;
  /** Called after a Git write here, so the caller's own reads catch up. */
  onChanged?: () => void;
  onTab: (tab: StudioDestination) => void;
}) {
  const [output, setOutput] = useState("");
  const reason = accessReason(name, "change Git", "Git changes and Terminal");
  const { data: checkout, reload: reloadCheckout } = useHostData(() => hostRead<WireResourceResult>(device, "git.context", { ...target }), panelKey(device, "git.context", target));
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const afterWrite = useCallback(() => { reloadCheckout(); onChangedRef.current?.(); }, [reloadCheckout]);
  const { busy, changeIds, remember, write, revert, pathAction } = useHostGitWrites({ device, name, target, revision, allowed, reason, onResult: setOutput, onChanged: afterWrite });
  const inspection = useMemo<ProjectGitInspection>(() => ({
    cwd: `${device}/${target.workspaceId}/${target.threadId ?? ""}`,
    getChanges: async () => {
      const status = await viewerRequest<GitStatusResult>(device, "git.status", target);
      const changes = Array.isArray(status?.changes) ? status.changes : [];
      remember(changes);
      return { rootPath: "", rows: changes.map(({ path, originalPath, area, status: state }) => ({ path, originalPath, area, status: state })),
        stagedFiles: status.stagedFiles, unstagedFiles: status.unstagedFiles, untrackedFiles: status.untrackedFiles, changedFiles: status.changedFiles, truncated: status.truncated };
    },
    getFileDiff: async (_cwd, path, area: GitChangeArea) => {
      const changeId = changeIds.current.get(`${area}:${path}`);
      if (!changeId) throw new Error("That change is no longer available.");
      const diff = await viewerRequest<GitDiffResult>(device, "git.diff", { ...target, changeId });
      return { path: diff.path, area: diff.area, text: diff.text, binary: diff.binary, truncated: diff.truncated };
    },
    getHistory: (_cwd, offset, limit, headOid) => hostRead<GitLogResult>(device, "git.log", { ...target, offset, limit, ...(headOid ? { headOid } : {}) }),
  }), [changeIds, device, remember, target]);
  const { data: repository, reload: reloadRepository } = useHostData(() => hostRead<GitLogResult>(device, "git.log", { ...target, limit: 1 }), panelKey(device, "git.log", target));
  const label = `remote:${device}/${target.workspaceId}/${target.threadId ?? ""}`;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const pullRequests = useMemo(() => remotePullRequests({ device, name, target, revision: () => revisionRef.current }), [device, name, target]);
  const { data: github, reload: reloadGitHub } = useHostData<WireGitHubAccess>(() => pullRequests.access(), panelKey(device, "github", target));
  const blocked = allowed ? null : reason;
  const threadId = target.threadId;
  // A host from before linked lists reports only its one saved link.
  const listHost = Array.isArray(github?.savedLinks);
  // The host's list on each answer; null until it has answered.
  const savedLinks = useMemo(() => github ? github.savedLinks ?? (github.savedLink ? [github.savedLink] : []) : null, [github]);
  /** The links belong to the thread on the host, so they outlast this session. */
  const saving = useRef(new Set<string>());
  const saveLink = useCallback((reference: string | null, mode?: "add" | "remove") => {
    const key = `${mode ?? "set"}\0${reference ?? ""}`;
    if (saving.current.has(key)) return;
    saving.current.add(key);
    void hostWrite(device, name, "thread.pullRequest.set", { ...target, revision: revisionRef.current, reference, ...(mode ? { change: mode } : {}) }).then((outcome) => {
      if (outcome.ok) reloadGitHub(); else setOutput(outcome.message);
    }).finally(() => { saving.current.delete(key); });
  }, [device, name, reloadGitHub, target]);
  // Only the user's own attach or create here adds a link on the host. A link
  // missing from the host's answer was removed there and is never sent back.
  const onLinked = useCallback((_id: string, linkedNow: PullRequestTarget & { url: string }) => {
    const reference = linkedNow.url || `#${linkedNow.number}`;
    if (listHost) saveLink(reference, "add");
    // An older host keeps one link: fill it only when it has none.
    else if (!github?.savedLink) saveLink(reference);
  }, [github?.savedLink, listHost, saveLink]);
  const threadPullRequest = useSessionThreadPullRequest({
    threadId: target.threadId ? `${device}/${target.threadId}` : null, cwd: label, projectPath: label, isolated: github?.isolated === true,
    enabled: Boolean(target.threadId && github?.authenticated && github.repository), visible: true,
    mutationBlockedReason: blocked, checkMutationAllowed: () => null, backend: pullRequests, onChanged: reloadGitHub, onLinked,
    // Offered once the host can really do it, so a merge never ends in a half-finished archive.
    ...(threadId && github?.canArchive ? { archiveThread: async () => {
      // The host's list, read now, decides: a link this session never loaded still counts.
      const fresh = await pullRequests.access();
      const hostLinks = (fresh.savedLinks ?? (fresh.savedLink ? [fresh.savedLink] : [])).slice(0, MAX_THREAD_PULL_REQUESTS);
      // Links from an earlier remote can't be read through this project; the host's saved state counts.
      const elsewhere = (fresh.openElsewhere ?? []).slice(0, MAX_THREAD_PULL_REQUESTS);
      if (elsewhere.length) {
        const names = elsewhere.map((entry) => `${entry.repository}#${entry.number}`).join(", ");
        throw new Error(`The thread was not archived. ${names} ${elsewhere.length === 1 ? "is" : "are"} still open. Archive the thread once every linked pull request is merged or closed.`);
      }
      const states = await Promise.all(hostLinks.map((entry) => pullRequests.view(label, entry.repository, entry.number)));
      const block = threadArchiveBlockedReason(states);
      if (block) throw new Error(`The thread was not archived. ${block}`);
      const failure = await runRemoteRowAction(device, name, "thread.archive", { threadId });
      if (failure) throw new Error(`The pull request merged, but ${failure.charAt(0).toLowerCase()}${failure.slice(1)}`);
    } } : {}),
  }, savedLinks);
  /** The shared project on that machine moves to the merged branch, as Update local does here. */
  const updateLocal = useCallback(async (base: string) => {
    if (!allowed) throw new Error(reason);
    if (!await confirmDialog(`Update the shared project on ${name} to ${base} from GitHub?\n\nIt needs no uncommitted changes. An isolated thread stays in its own folder.`)) return;
    await viewerRequest<GitStatusResult>(device, "git.status", target).catch(() => undefined);
    const outcome = await hostWrite(device, name, "git.write", { ...target, revision: revisionRef.current, action: "update", base, confirmed: true });
    setOutput(outcome.ok ? `The shared project on ${name} is updated to ${base}.` : outcome.message);
    if (!outcome.ok) throw new Error(outcome.message);
  }, [allowed, device, name, reason, target]);
  const { onAttach: attachHere, onDetach: detachHere, linked, pullRequest, pullRequests: linkedPullRequests } = threadPullRequest;
  const onAttach = attachHere;
  const onDetach = useCallback((removed?: PullRequestTarget) => {
    const gone = removed ? linkedPullRequests.find((entry) => entry.number === removed.number && entry.repository.toLowerCase() === removed.repository.toLowerCase()) : linkedPullRequests[0];
    detachHere(removed);
    if (!gone) return;
    if (listHost) saveLink(gone.url || `#${gone.number}`, "remove");
    // An older host keeps one link: clear it only when that is the one removed.
    else if (github?.savedLink?.number === gone.number) saveLink(null);
  }, [detachHere, github?.savedLink?.number, linkedPullRequests, listHost, saveLink]);
  const threadLinks = useMemo(() => linkedPullRequests.map((entry) => ({ repository: entry.repository, number: entry.number })), [linkedPullRequests]);
  const projectAccess = useMemo<ProjectPullRequestAccess>(() => ({
    ...pullRequests, cwd: label, projectPath: label, repository: github?.repository ?? null, authenticated: github?.authenticated === true,
    threadActive: Boolean(target.threadId), isolated: github?.isolated === true, mutationBlockedReason: blocked, checkMutationAllowed: () => null,
    list: (_cwd, _repository, query) => pullRequests.list(query),
    ...(target.threadId ? { attachToThread: onAttach } : {}),
    threadLinks,
    onUpdateLocal: (_repository, base) => updateLocal(base),
    onChanged: reloadGitHub,
  }), [blocked, github, label, onAttach, pullRequests, reloadGitHub, target.threadId, threadLinks, updateLocal]);
  const signInHere = () => setOutput(`GitHub sign-in stays on ${name}. Connect it there in Settings → GitHub.`);
  /** The same Connect form as here. The host runs Git and GitHub in its own checkout, with its own sign-in. */
  const [repositoryBusy, setRepositoryBusy] = useState(false);
  /** A create whose answer never came back, or a repository made but not attached. Either is
   * recovered by checking or attaching, never by creating again. */
  const [recovery, setRecovery] = useState<{ kind: "unknown" } | { kind: "unattached"; url: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const changeRepository = useCallback(async (action: RepositoryWriteAction, success: string) => {
    if (!allowed) { setOutput(reason); return; }
    setRepositoryBusy(true); setOutput("");
    const outcome = await writeHostRepository(device, name, target.workspaceId, action, target.threadId);
    setRepositoryBusy(false);
    const made = outcome.result?.repository;
    if (action.action === "createRepository" && outcome.unknown) {
      setRecovery({ kind: "unknown" });
      setOutput(`We couldn't confirm whether the repository was created on ${name}. Check before trying again.`);
      return;
    }
    if (outcome.ok && made && made.attached === false && made.url) {
      setRecovery({ kind: "unattached", url: made.url });
      setOutput(made.message || `The repository was created at ${made.url}, but ${name} couldn't attach it to this project.`);
      reloadGitHub();
      return;
    }
    setOutput(outcome.ok ? outcome.message || success : outcome.message);
    if (outcome.ok) { setRecovery(null); reloadGitHub(); reloadCheckout(); reloadRepository(); }
  }, [allowed, device, name, reason, reloadCheckout, reloadGitHub, reloadRepository, target.threadId, target.workspaceId]);
  // The project now names a repository: whatever was in doubt is settled.
  useEffect(() => { if (github?.repository && recovery) { setRecovery(null); setOutput(`This project is connected to ${github.repository} on ${name}.`); } }, [github?.repository, name, recovery]);
  const checkRepository = () => {
    setChecking(true);
    reloadGitHub(); reloadCheckout();
    void refreshRemoteContext(device, target.workspaceId, target.threadId).finally(() => setChecking(false));
  };
  /** The host's latest suggestion. It changes when a turn on that machine writes a new one. */
  const threadScoped = Boolean(target.threadId);
  const { data: suggested, reload: reloadSuggestion } = useHostData(threadScoped ? () => hostRead<WireResourceResult>(device, "git.suggestion.read", { ...target }) : null, panelKey(device, "git.suggestion", target));
  useEffect(() => { if (threadScoped && !threadBusy) reloadSuggestion(); }, [reloadSuggestion, threadBusy, threadScoped]);
  const hostSuggestion = suggested?.suggestion;
  const commitSuggestion = useMemo<CommitMessageSuggestion | undefined>(() => hostSuggestion && !hostSuggestion.stale ? { id: hostSuggestion.id, message: hostSuggestion.message, ...(hostSuggestion.stagedMessage ? { stagedMessage: hostSuggestion.stagedMessage } : {}),
    context: { rootPath: "", headOid: null, branch: null, token: hostSuggestion.token, stagedToken: hostSuggestion.token, changesToken: hostSuggestion.token } } : undefined, [hostSuggestion]);
  // A suggestion fills an untouched message, as it does locally. Typing always wins.
  const emptyDraft = useRef<GitPanelDraft>({ commitMessage: "", remoteInput: "", repositoryName: "", visibility: "private" });
  const currentDraft = draft ?? emptyDraft.current;
  useEffect(() => {
    if (!commitSuggestion || currentDraft.commitMessageEdited || currentDraft.commitMessage && !currentDraft.commitMessageSuggestionId || currentDraft.commitMessageSuggestionId === commitSuggestion.id) return;
    onDraft({ ...currentDraft, commitMessage: commitSuggestion.message, commitMessageSuggestionId: commitSuggestion.id, commitMessageToken: commitSuggestion.context.changesToken });
  }, [commitSuggestion, currentDraft, onDraft]);
  const readCommitContext = useCallback(async () => {
    const latest = await hostRead<WireResourceResult>(device, "git.suggestion.read", { ...target });
    const token = latest.suggestion && !latest.suggestion.stale ? latest.suggestion.token : "";
    return { stagedToken: token, changesToken: token };
  }, [device, target]);
  const regenerate = () => { void hostWrite(device, name, "git.suggestCommit", { ...target, revision }).then((outcome) => setOutput(outcome.message)); };
  /** Branches come from the host, and a switch answers what it last reported. */
  const hostCheckout = checkout?.git;
  const snapshot = useMemo<GitWorkspaceSnapshot | null>(() => hostCheckout ? { branch: hostCheckout.branch, headOid: hostCheckout.headOid, upstream: github?.upstream ?? null, upstreamRemote: github?.upstream ? "origin" : null,
    ahead: github?.ahead ?? null, behind: github?.behind ?? null, branches: hostCheckout.branches.map((branch) => ({ ...branch, worktreePath: null })), stagedFiles: hostCheckout.stagedFiles, unstagedFiles: hostCheckout.unstagedFiles,
    changedFiles: hostCheckout.changedFiles, stagedPaths: [], rootPath: "", isRoot: true } : null, [github?.ahead, github?.behind, github?.upstream, hostCheckout]);
  const switchBranch = useCallback(async (branch: string, create: boolean) => {
    await viewerRequest<GitStatusResult>(device, "git.status", target).catch(() => undefined);
    return await write("branch", { name: branch, create });
  }, [device, target, write]);
  /** Publishing belongs to the project on that machine, and keeps running without this view. */
  const { data: publishing, reload: reloadPublishing } = useHostData(() => hostRead<WireResourceResult>(device, "git.autoPublish.read", { ...target }), panelKey(device, "git.autoPublish", target));
  const publishState = publishing?.autoPublish;
  useEffect(() => {
    if (!publishState?.enabled) return;
    const timer = setInterval(reloadPublishing, PUBLISH_RECHECK_MS);
    return () => clearInterval(timer);
  }, [publishState?.enabled, reloadPublishing]);
  const repositoryName = github?.repository;
  // Status only. Turning publishing on can push code, so that stays on the machine itself.
  const autoPublish = useMemo<GitWorkflowControls["autoPublish"]>(() => publishState && (repositoryName || publishState.repository) ? { enabled: publishState.enabled, status: publishState.status, message: publishState.message,
    repository: publishState.repository ?? repositoryName ?? undefined, hostOnly: `Change this on ${name}.` } : undefined, [name, publishState, repositoryName]);
  const workflow = useMemo<GitWorkflowControls | undefined>(() => snapshot ? { snapshot, busy, isolated: github?.isolated === true, onBranch: switchBranch, onRefresh: reloadCheckout, ...(output ? { notice: output } : {}), ...(autoPublish ? { autoPublish } : {}) } : undefined,
    [autoPublish, busy, github?.isolated, output, reloadCheckout, snapshot, switchBranch]);
  /** The same answers as local `git status` and `git diff`, built from what the host reads. */
  const fullStatus = async () => {
    try {
      const status = await viewerRequest<GitStatusResult>(device, "git.status", target);
      const heading = hostCheckout?.branch ? `## ${hostCheckout.branch}${github?.upstream ? `...${github.upstream}` : ""}` : "";
      const rows = (Array.isArray(status?.changes) ? status.changes : []).map((change) => `${AREA_MARK[change.area] ?? "  "} ${change.originalPath ? `${change.originalPath} -> ` : ""}${change.path}`);
      setOutput([heading, ...rows, ...(status.truncated ? ["… List shortened."] : [])].filter(Boolean).join("\n") || "Nothing to commit.");
    } catch { setOutput(`Mythra Code couldn't read the status on ${name}. Try again.`); }
  };
  const fullDiff = async () => {
    try {
      const status = await viewerRequest<GitStatusResult>(device, "git.status", target);
      const changes = (Array.isArray(status?.changes) ? status.changes : []).slice(0, MOST_DIFF_FILES);
      let text = "";
      for (const change of changes) {
        if (text.length >= MOST_DIFF_CHARS) break;
        const diff = await viewerRequest<GitDiffResult>(device, "git.diff", { ...target, changeId: change.id });
        text += `${diff.binary ? `Binary file: ${change.path}` : diff.text}\n`;
      }
      const shortened = text.length >= MOST_DIFF_CHARS || status.truncated || (status.changes?.length ?? 0) > MOST_DIFF_FILES;
      setOutput(`${text.slice(0, MOST_DIFF_CHARS)}${shortened ? "\n… Diff shortened." : ""}`.trim() || "No changes.");
    } catch { setOutput(`Mythra Code couldn't read the diff on ${name}. Try again.`); }
  };
  const panelAction = (action: GitPanelAction, message?: string) => {
    switch (action) {
      case "stage": case "unstage": case "fetch": case "pull": case "push": void write(action); return;
      case "revert":
        revert("revertAll", `Undo every uncommitted change on ${name}?`);
        return;
      case "commit": case "commitStaged": case "commitPush": case "commitStagedPush": {
        const stagedOnly = action === "commitStaged" || action === "commitStagedPush";
        void write("commit", { ...(message ? { message } : {}), stagedOnly }).then((saved) => { if (saved && action.endsWith("Push")) void write("push"); });
        return;
      }
      case "comments": case "ci": case "pr": onTab("pulls"); return;
      case "status": void fullStatus(); return;
      case "diff": void fullDiff(); return;
      default: setOutput(NOT_HERE_YET("That", name));
    }
  };
  return <>
    {surface !== "changes" && <ToolToolbar label={surface === "pulls" ? "Pull request" : "Git"} meta={`On ${name}`} />}
    {recovery && <div className="worktree-note" role="alert"><ShieldCheck size={14} aria-hidden="true" />
      {recovery.kind === "unknown"
        ? <><span>We couldn't confirm whether the GitHub repository was created on {name}. Check this project before trying anything else.</span>
          <button type="button" className="secondary-button" disabled={checking} onClick={checkRepository}>{checking ? "Checking…" : "Check again"}</button>
          <button type="button" className="secondary-button" onClick={() => { setRecovery(null); setOutput(""); }} title="Only if you've checked on GitHub that it wasn't created">It wasn't created</button></>
        : <><span>The repository <code>{recovery.url}</code> exists but isn't attached to this project on {name}.</span>
          <button type="button" className="secondary-button" disabled={repositoryBusy} onClick={() => void changeRepository({ action: "attachRemote", url: recovery.url }, `GitHub repository attached on ${name}.`)}>Attach it</button></>}
    </div>}
    <GitPanel surface={surface} repositoryState={repository?.repository === false ? "absent" : "ready"} worktreeSection={repository?.repository === false ? undefined : worktreeSection} gitInitializing={busy} gitOutput={output} gitCommitSuccess="" gitCommitBusy={busy} githubAuthenticated={github?.authenticated === true}
      githubRepoStatus={github ? { isRepo: true, repository: github.repository, branch: github.branch, upstream: github.upstream, ahead: github.ahead, behind: github.behind } : null}
      hasPullRequestWorkflow pullRequests={projectAccess}
      pullRequestPanel={target.threadId && github?.repository && github.authenticated ? <>
        <ThreadPullRequestPanel {...threadPullRequest} onDetach={onDetach} threadId={`${device}/${target.threadId}`} isolated={github.isolated} mutationBlockedReason={blocked}
          onUpdateLocal={(merged) => updateLocal(merged.baseRefName)}
          onOpenWorktrees={() => onTab("worktrees")} onOpenGitHubSettings={signInHere} />
        {linked && pullRequest && <RemotePullRequestActivity pullRequests={pullRequests} pullRequest={pullRequest} allowed={allowed} reason={reason} name={name} />}
      </> : undefined}
      readOnly={!allowed} readOnlyReason={reason} gitOperationBusy={busy} defaultRepositoryName="" inspection={inspection} workflow={workflow} draft={currentDraft} onDraftChange={onDraft}
      commitSuggestion={commitSuggestion} commitSuggestionBusy={threadBusy} readCommitContext={readCommitContext} onRegenerateCommitMessage={target.threadId && canWork ? regenerate : undefined} focusRequest={route}
      onOpenTool={onTab} onPathAction={pathAction} onAction={panelAction}
      onInitializeGit={() => { void write("init").then((done) => { if (done) reloadRepository(); }); }} githubBusy={repositoryBusy || recovery?.kind === "unknown"}
      onGitHubAttach={(url) => { if (url.trim()) void changeRepository({ action: "attachRemote", url: url.trim() }, `GitHub repository attached on ${name}.`); }}
      onGitHubCreate={(repository, visibility) => { if (recovery) { setOutput("Finish checking the last repository first."); return; } if (repository.trim()) void changeRepository({ action: "createRepository", name: repository.trim(), visibility }, `${visibility === "private" ? "Private" : "Public"} GitHub repository created on ${name}.`); }} onOpenGitHubSettings={signInHere}
      {...changesSlots} />
  </>;
}

function HostCheckpoints({ device, name, target, revision, threadOpen, allowed, onFork }: {
  device: string; name: string; target: StudioTarget; revision: string; threadOpen: boolean; allowed: boolean; onFork: () => void;
}) {
  const { data, failed, reload } = useHostData(() => hostRead<CheckpointListResult>(device, "checkpoint.list", { ...target }), panelKey(device, "checkpoint.list", target));
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; diff: string } | null>(null);
  const [notice, setNotice] = useState("");
  const checkpoints = useMemo(() => (Array.isArray(data?.checkpoints) ? data.checkpoints : []).map(checkpointRecord), [data?.checkpoints]);
  const run = (id: string, op: string, args: Record<string, unknown>) => {
    setBusy(id);
    setNotice("");
    void hostWrite(device, name, op, { ...target, revision, ...args }).then((outcome) => {
      setBusy(null);
      setNotice(outcome.message);
      if (outcome.ok) reload();
    });
  };
  return <>
    <Reason text={failed ? `Mythra Code couldn't read checkpoints on ${name}. Try again.` : notice} />
    <CheckpointsView activeThread={threadOpen} checkpoints={checkpoints} checkpointHead={data?.head} checkpointBusyId={busy} checkpointPreview={preview}
      onCheckpoint={() => run("manual", "checkpoint.create", { checkpointId: crypto.randomUUID(), label: "Manual checkpoint" })}
      forkSavedCheckpoints
      onFork={(checkpoint) => {
        if (!checkpoint) { onFork(); return; }
        // From the chosen checkpoint's own conversation, as here. A refusal never falls back to the latest turn.
        const fromThread = checkpoint.threadId, workspaceId = target.workspaceId, shownThread = target.threadId;
        if (!fromThread) return;
        setBusy(checkpoint.id); setNotice("");
        void forkRemoteThread(device, name, fromThread, checkpoint.id).then(async (result) => {
          setBusy(null);
          if ("failure" in result) { setNotice(result.failure); return; }
          // Opened once the host lists it, and only if the person is still where they started.
          const stillHere = () => { const view = useRemoteStore.getState().devices[device]; return view?.workspaceId === workspaceId && (view.threadId ?? undefined) === shownThread; };
          await openRemoteThread(device, workspaceId, result.threadId, stillHere);
        });
      }}
      onCheckpointRestore={(checkpoint, restore: CheckpointRestoreTarget) => {
        if (!allowed) { setNotice(accessReason(name, "restore checkpoints", "Restore checkpoints and Terminal")); return; }
        void confirmDialog(`Restore “${checkpoint.label}” on ${name}?\n\nA safety copy is saved first.`).then((confirmed) => { if (confirmed) run(checkpoint.id, "checkpoint.restore", { checkpointId: checkpoint.id, target: restore, confirmed: true }); });
      }}
      onCheckpointAccept={(checkpoint) => run(checkpoint.id, "checkpoint.accept", { checkpointId: checkpoint.id })}
      onCheckpointPreview={(checkpoint) => {
        if (preview?.id === checkpoint.id) { setPreview(null); return; }
        hostRead<CheckpointDiffResult>(device, "checkpoint.diff", { ...target, checkpointId: checkpoint.id }).then(
          (result) => setPreview({ id: checkpoint.id, diff: result.text }), () => setNotice(`Mythra Code couldn't read that checkpoint on ${name}.`));
      }}
      onCheckpointDelete={(checkpoint) => {
        void confirmDialog(`Delete “${checkpoint.label}” on ${name}?\n\nThis can't be undone.`, { tone: "danger" }).then((confirmed) => { if (confirmed) run(checkpoint.id, "checkpoint.delete", { checkpointId: checkpoint.id, confirmed: true }); });
      }}
      onRollback={() => {
        void confirmDialog(`Undo the last turn on ${name}?\n\nThis permanently removes the latest exchange from the conversation.`, { tone: "danger" }).then((confirmed) => { if (confirmed) run("rollback", "thread.rollback", { confirmed: true }); });
      }} />
  </>;
}

function HostWorktrees({ device, name, target, revision, allowed, focusRequest, onFocusHandled, onReview, onFiles }: { device: string; name: string; target: StudioTarget; revision: string; allowed: boolean; focusRequest: number; onFocusHandled: () => void; onReview: () => void; onFiles: () => void }) {
  const { data, failed, reload } = useHostData(target.threadId ? () => hostRead<WorktreeStatusResult>(device, "worktree.status", { ...target }) : null,
    panelKey(device, "worktree.status", target));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const worktree = useMemo<ThreadWorktreeRecord | undefined>(() => data?.worktree ? { ...data.worktree, status: data.worktree.status as ThreadWorktreeRecord["status"], projectId: "", projectPath: "", gitDir: "" } : undefined, [data?.worktree]);
  const run = (op: "worktree.apply" | "worktree.merge" | "worktree.remove" | "worktree.recreate" | "worktree.continueShared" | "worktree.returnShared", confirmText: string | null, extra: Record<string, unknown> = {}) => {
    void (confirmText ? confirmDialog(confirmText, op === "worktree.remove" || op === "worktree.returnShared" ? { tone: "danger" } : undefined) : Promise.resolve(true)).then((confirmed) => {
      if (!confirmed) return;
      setBusy(true);
      void hostWrite(device, name, op, { ...target, revision, ...extra, ...(op === "worktree.recreate" ? { label: worktree?.branch ?? "" } : { confirmed: true }) }).then((outcome) => { setBusy(false); setNotice(outcome.message); if (outcome.ok) reload(); });
    });
  };
  /** The same choice as local: what would be lost is read fresh and named, then confirmed. */
  const remove = (returnToShared: boolean) => {
    setBusy(true);
    hostRead<WorktreeStatusResult>(device, "worktree.status", { ...target }).then((latest) => {
      setBusy(false);
      const status = latest?.status;
      if (!status) { setNotice(`Mythra Code couldn't check this worktree on ${name}. Refresh and try again.`); return; }
      const destructive = !status.clean || status.ignoredFileCount > 0 || status.ahead > 0;
      const details = [
        status.changedFiles ? `${status.changedFiles} changed or untracked file${status.changedFiles === 1 ? "" : "s"}` : "",
        status.ahead ? `${status.ahead} unmerged commit${status.ahead === 1 ? "" : "s"}` : "",
        status.ignoredFileCount ? `${status.ignoredFileCount} ignored file${status.ignoredFileCount === 1 ? "" : "s"}` : "",
      ].filter(Boolean).join(", ");
      const question = returnToShared ? `Remove the finished worktree and return to the shared project on ${name}?` : `Remove this isolated worktree and delete its branch on ${name}?`;
      run(returnToShared ? "worktree.returnShared" : "worktree.remove", destructive
        ? `${question}\n\nIt contains ${details}. Those worktree-only files and commits will be permanently deleted. The shared project and GitHub are not changed.`
        : `${question}\n\nThe shared project, GitHub repository, and conversation remain available.`, { force: destructive });
    }, () => { setBusy(false); setNotice(`Mythra Code couldn't check this worktree on ${name}. Refresh and try again.`); });
  };
  return <>
    <Reason text={failed ? `Mythra Code couldn't read worktrees on ${name}. Try again.` : !allowed && worktree ? accessReason(name, "copy or merge worktree changes", "Terminal") : notice} />
    <WorktreeSection worktree={worktree} worktreeStatus={data?.status ?? undefined} worktreeBusy={busy} gitActionsReadOnly={!allowed} revealLabel="Show folder" focusRequest={focusRequest} onFocusHandled={onFocusHandled}
      onWorktreeReview={onReview} onWorktreeApply={() => run("worktree.apply", `Copy this worktree's changes into the shared project on ${name}?`)} onWorktreeMerge={() => run("worktree.merge", `Merge this branch into the shared project on ${name}?`)}
      // A window opened over there would be seen by nobody. Files shows this same folder here.
      onWorktreeReveal={onFiles}
      onWorktreeRefresh={reload} onWorktreeRemove={() => remove(false)} onWorktreeRecreate={() => run("worktree.recreate", null)}
      onWorktreeContinueShared={() => run("worktree.continueShared", `Continue this conversation in the shared project on ${name}?\n\nThe worktree's folder and branch stay as they are.`)}
      onWorktreeReturnShared={() => remove(true)} />
  </>;
}

function HostAgents({ device, name, target, revision, running }: { device: string; name: string; target: StudioTarget; revision: string; running: boolean }) {
  const threadScoped = Boolean(target.threadId);
  const { rows, act } = useRemoteWorkers(device, name, target, revision, running);
  const { data: mail, reload: reloadMail } = useHostData(threadScoped ? () => hostRead<WireResourceResult>(device, "mail.read", { ...target }) : null, panelKey(device, "mail.read", target));
  const [notice, setNotice] = useState("");
  const agents = useMemo<AgentRecord[]>(() => rows.map((worker) => ({ id: worker.id, prompt: worker.title, status: worker.status, ...(worker.provider ? { provider: worker.provider as Provider } : {}), ...(worker.model ? { model: worker.model } : {}),
    runtime: worker.kind === "native" ? workerRuntime(worker) : "codex", task: worker.task, progress: worker.progress, result: worker.result, canOpen: worker.canOpen, canStop: worker.canStop, canAccept: worker.canAccept })), [rows]);
  const run = (op: "agents.stop" | "agents.accept", id: string) => { void act(op, id).then((message) => { setNotice(message); reloadMail(); }); };
  const detail = (id: string) => {
    const messages = mail?.mailboxes?.find((entry) => entry.agentId === id)?.messages;
    return <>
      {messages?.length ? <details><summary className="lm-summary"><ChevronRight size={12} aria-hidden="true" className="lm-chevron" />Messages</summary>{messages.map((message) => <div key={message.id}>
        <small>{message.direction === "toParent" ? `From this agent · ${message.kind}` : "To this agent"}</small>
        <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</p>
        {message.textTruncated && <small>Message preview shortened.</small>}
      </div>)}</details> : null}
    </>;
  };
  return <>
    <Reason text={notice} />
    <AgentsPanel agents={agents} onOpenAgent={(id) => selectRemoteThread(device, id)} agentDetail={detail}
      onStopAgent={(id) => run("agents.stop", id)} onAcceptAgent={(id) => run("agents.accept", id)} />
  </>;
}

const usageSummary = (detail: WireUsageDetail): ThreadUsageSummary => ({ ...detail, own: detail.own as ThreadUsageSummary["own"], subagents: detail.subagents as ThreadUsageSummary["subagents"], total: detail.total as ThreadUsageSummary["total"],
  descendants: detail.descendants as ThreadUsageSummary["descendants"] });

function HostUsage({ device, target, context, name, provider, title, busy }: { device: string; target: StudioTarget | null; context: HostContextResult | undefined; name: string; provider?: Provider; title?: string; busy: boolean }) {
  const [notice, setNotice] = useState("");
  const threadTarget = target?.threadId ? target : null;
  const { data, failed, reload } = useHostData(threadTarget ? () => hostRead<WireResourceResult>(device, "usage.thread.read", { ...threadTarget }) : null, threadTarget ? panelKey(device, "usage.thread.read", threadTarget) : "usage:none");
  // New numbers land when a turn ends, so that's when this asks again.
  useEffect(() => { if (threadTarget && !busy) reload(); }, [busy, reload, threadTarget]);
  const summary = useMemo(() => data?.usage ? usageSummary(data.usage) : null, [data?.usage]);
  const usage = context?.usage;
  const refreshPrices = () => {
    if (!target) return;
    hostRead<WireResourceResult>(device, "usage.prices.refresh", { ...target }).then((result) => {
      setNotice(result.pricing?.available === false ? `${name} couldn't update prices right now.` : "");
      reload();
    }, () => setNotice(`${name} couldn't update prices right now.`));
  };
  const compact = () => {
    if (!target) return;
    setNotice("");
    void hostWrite(device, name, "thread.compact", { ...target, revision: context?.revision ?? "" }).then((outcome) => setNotice(outcome.message));
  };
  return <section className="agents-section" data-agents-section="context" aria-labelledby="remote-agents-context-heading">
    <SectionHeading id="remote-agents-context-heading" action={threadTarget ? <span className="tool-section-actions">
      <IconButton size="sm" icon={RefreshCw} label="Refresh prices" onClick={refreshPrices} />
      <Button size="sm" variant="ghost" icon={Shrink} onClick={busy ? noop : compact} disabled={busy || !threadUsageCanCompact(provider)} title={threadUsageCanCompact(provider) ? "Summarize older turns to free context" : "This provider manages its own context compaction"}>Compact now</Button>
    </span> : undefined}>Context &amp; cost</SectionHeading>
    <Reason text={notice || (failed ? `Mythra Code couldn't read usage on ${name}. Try again.` : "")} />
    <ThreadUsagePanel activeThread={Boolean(threadTarget)} threadId={target?.threadId} provider={provider} threadTitle={title} nativeLinks={NO_LINKS} managedLinks={NO_MANAGED_LINKS} hostSummary={summary}
      context={usage?.contextTokens !== undefined ? { totalTokens: usage.totalTokens, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens, reasoningOutputTokens: usage.reasoningOutputTokens, contextTokens: usage.contextTokens, contextWindow: usage.contextWindow } : null}
      hideToolbar onRefresh={threadTarget ? refreshPrices : undefined} onCompact={busy ? noop : compact} />
  </section>;
}

/** Terminal's task bar (quick actions and workflows), read from the host. */
function HostTaskBar({ device, name, target, context, rescan, onOpenThread }: { device: string; name: string; target: StudioTarget | null; context: HostContextResult | undefined; rescan: number; onOpenThread: (id: string) => void }) {
  const [notice, setNotice] = useState("");
  const { data: workflows, reload: reloadWorkflows } = useHostData(target ? () => hostRead<WireResourceResult>(device, "workflows.view", { ...target }) : null, target ? panelKey(device, "workflows.view", target) : "tools:none");
  const { data: actions, reload: reloadActions } = useHostData(target ? () => hostRead<WireResourceResult>(device, "actions.list", { ...target }) : null, target ? panelKey(device, "actions.list", target) : "actions:none");
  useRescan(rescan, () => { reloadWorkflows(); reloadActions(); });
  const revision = context?.revision ?? "";
  const canRun = Boolean(context?.capabilities.terminal);
  const finish = (outcome: { ok: boolean; message: string }) => { setNotice(outcome.message); if (outcome.ok) reloadWorkflows(); };
  const scoped = target ? { ...target, revision } : null;
  // The same reviewed launch as the palette and composer: inputs first, then the host starts it.
  const projectList = useRemoteStore((state) => state.devices[device]?.workspaces);
  const projects = useMemo(() => projectList?.filter((entry) => !entry.isChat) ?? [], [projectList]);
  const { review, dialog } = useRemoteWorkflowLaunch({ device, name, workspaceId: target?.workspaceId, threadId: target?.threadId, revision, projects, onNotice: setNotice });
  const chips: TaskChip[] = [
    ...(actions?.actions ?? []).map((action): TaskChip => ({
      id: `action-${action.id}`, label: action.name, icon: "action", disabled: !canRun,
      title: canRun ? `${action.command} · runs on ${name}` : accessReason(name, "run actions", "Terminal") ?? undefined,
      onRun: () => {
        if (!scoped || !target) return;
        void hostWrite<{ processHandle?: string }>(device, name, "actions.run", { ...scoped, actionId: action.id }).then((outcome) => { setNotice(outcome.message); if (outcome.ok && outcome.result?.processHandle) expectRemoteRun(device, target.workspaceId, outcome.result.processHandle); });
      },
    })),
    ...(workflows?.workflows ?? []).map((workflow): TaskChip => {
      const latest = workflow.runs[workflow.runs.length - 1];
      const running = latest?.status === "running";
      const asks = workflow.variables.some((variable) => variable.promptOnRun);
      return {
        id: `workflow-${workflow.id}`, label: workflow.name, icon: "workflow", running,
        title: asks ? "Review this workflow's inputs, then run it" : `${workflow.steps.length} step${workflow.steps.length === 1 ? "" : "s"} · ${latest?.status ?? "ready"}`,
        onRun: () => { void review(workflow.id).then((started) => { if (started) reloadWorkflows(); }); },
        onStop: () => { if (scoped && latest) void hostWrite(device, name, "workflows.stop", { ...scoped, workflowId: workflow.id, runId: latest.id }).then(finish); },
        onOpen: latest?.threadId ? () => onOpenThread(latest.threadId!) : undefined,
      };
    }),
  ];
  return <>
    {dialog}
    <Reason text={notice} />
    <TaskBar remote projectLabel={name} commandsReadOnly={false} projectActions={[]} workflows={[]} workflowRuns={[]} extraChips={chips} />
  </>;
}

/** Agents › Skills & MCP, read from the host. Switches stay on the other device. */
function HostCapabilities({ device, name, target, context, rescan }: { device: string; name: string; target: StudioTarget | null; context: HostContextResult | undefined; rescan: number }) {
  const { data: inventory, reload: reloadInventory } = useHostData(target ? () => hostRead<WireResourceResult>(device, "tools.mcp.list", { ...target }) : null, target ? panelKey(device, "tools.mcp.list", target) : "mcp:none");
  const skills = useMemo(() => (context?.skills ?? []).map((skill) => ({ name: skill.name, description: skill.description, path: skill.id, enabled: skill.enabled })), [context?.skills]);
  const servers = useMemo<McpView[]>(() => (inventory?.tools ?? []).map((server) => ({ name: server.name, status: server.status, tools: server.tools })), [inventory?.tools]);
  useRescan(rescan, reloadInventory);
  return <CapabilitiesSummary skills={skills} mcpServers={servers} readOnlyReason={`Change this on ${name}.`} />;
}

/** Reloads once each time the dock's "Rescan" bumps `rescan` (not on mount). */
function useRescan(rescan: number, reload: () => void) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const seen = useRef(rescan);
  useEffect(() => {
    if (rescan === seen.current) return;
    seen.current = rescan;
    reloadRef.current();
  }, [rescan]);
}

/** The real dock and panels, reading this machine's project through the host. */
export function RemoteStudio({ device, open, covered, rootRef, onResizeStart, onResizeKeyDown, resizeValue, resizeMax, tab, gitRoute, onTab, onClose, onFork }: {
  device: string;
  open: boolean;
  /** A modal (Settings, onboarding, voice input) covers the app. */
  covered?: boolean;
  rootRef?: Ref<HTMLElement>;
  onResizeStart?: (event: PointerEvent) => void;
  onResizeKeyDown?: (event: KeyboardEvent) => void;
  resizeValue?: number;
  resizeMax?: number;
  tab: StudioTab;
  gitRoute: GitRoute | null;
  onTab: (tab: StudioTab) => void;
  onClose: () => void;
  onFork: () => void;
}) {
  // A new draft owns the panels too, as it does locally, not the thread it was opened from.
  const compose = useRemoteOutbox((state) => state.compose[device]);
  const selectedWorkspaceId = useRemoteStore((state) => state.devices[device]?.workspaceId ?? null);
  const selectedThreadId = useRemoteStore((state) => state.devices[device]?.threadId ?? undefined);
  const workspaceId = compose?.workspaceId ?? selectedWorkspaceId;
  const threadId = compose ? undefined : selectedThreadId;
  const workspaceName = useRemoteStore((state) => state.devices[device]?.workspaces.find((entry) => entry.id === workspaceId)?.name);
  const threadProvider = useRemoteStore((state) => state.devices[device]?.lists.get(workspaceId ?? "")?.threads.find((entry) => entry.id === threadId)?.provider);
  const threadTitle = useRemoteStore((state) => { const entry = state.devices[device]?.lists.get(workspaceId ?? "")?.threads.find((row) => row.id === threadId); return entry?.title || entry?.preview; });
  const threadBusy = useRemoteStore((state) => { const status = state.devices[device]?.timelines.get(threadId ?? "")?.status; return status === "running" || status === "starting"; });
  const name = useRemoteDevices((state) => state.snapshot?.devices.find((entry) => entry.fingerprint === device)?.name) ?? "the other device";
  const context = useRemoteContext((state) => workspaceId ? state.contexts[device]?.get(remoteContextKey(workspaceId, threadId)) ?? state.contexts[device]?.get(remoteContextKey(workspaceId)) : undefined);
  const target = useMemo<StudioTarget | null>(() => workspaceId ? { workspaceId, ...(threadId ? { threadId } : {}) } : null, [threadId, workspaceId]);
  const files = useMemo(() => target ? hostFiles(device, target) : null, [device, target]);
  // Open details belong to one thread, so a panel starts over when the thread changes.
  const targetKey = `${device}:${workspaceId ?? ""}:${threadId ?? ""}`;
  // A half-written commit message outlives a trip to another tab, as it does locally.
  const [gitDrafts, setGitDrafts] = useState<Record<string, GitPanelDraft>>({});
  const saveGitDraft = useCallback((draft: GitPanelDraft) => setGitDrafts((current) => ({ ...current, [targetKey]: draft })), [targetKey]);
  // Changes holds Files and Checkpoints; Git holds the worktree, as locally.
  const [changesView, setChangesView] = useState<"files" | "checkpoints">("files");
  const [worktreeFocus, setWorktreeFocus] = useState(0);
  const clearWorktreeFocus = useCallback(() => setWorktreeFocus(0), []);
  const [agentsSection, setAgentsSection] = useState<{ section: StudioSection; nonce: number } | null>(null);
  useStudioSectionRequests((section, nonce) => {
    if (section === "checkpoints") setChangesView("checkpoints");
    else if (section === "worktree") setWorktreeFocus(nonce);
    else if (section === "subagents" || section === "context" || section === "capabilities") setAgentsSection({ section, nonce });
  });
  const openDestination = (destination: StudioDestination) => {
    const resolved = resolveStudioDestination(destination);
    if (!resolved) return;
    if (resolved.section) requestStudioSection(resolved.section);
    onTab(resolved.tab);
  };
  const changesViews = <AppActionMenu
    className="diff-scope-menu"
    label={changesView === "files" ? "Changes" : "Checkpoints"}
    ariaLabel={`Showing ${changesView === "files" ? "changes" : "checkpoints"} on ${name}. Change what Changes shows`}
    align="start"
    items={[
      { id: "files", label: "Changes", description: `Changed files and their diffs on ${name}`, icon: changesView === "files" ? <Check size={14} aria-hidden="true" /> : <ListTree size={14} aria-hidden="true" />, onSelect: () => setChangesView("files") },
      { id: "checkpoints", label: "Checkpoints", description: `The project's files as each model run left them on ${name}`, icon: changesView === "checkpoints" ? <Check size={14} aria-hidden="true" /> : <History size={14} aria-hidden="true" />, separatorBefore: true, onSelect: () => setChangesView("checkpoints") },
    ]}
  />;
  const capabilities = context?.capabilities;
  const revision = context?.revision ?? "";
  // Rescan rereads quick actions, workflows and MCP servers, and the host's context (skills).
  const [rescan, setRescan] = useState(0);
  const rescanItem = (label: string) => ({ id: "rescan", label, icon: <RefreshCw size={14} aria-hidden="true" />, onSelect: () => {
    setRescan((value) => value + 1);
    if (workspaceId) void refreshRemoteContext(device, workspaceId, threadId);
  } });
  const empty = <Empty icon={FolderTree} title="No project selected" text={`Choose a project on ${name}.`} />;
  const onOpenThread = (id: string) => selectRemoteThread(device, id);
  const gitPanel = (surface: "changes" | "repository" | "pulls", changesSlots?: HostChangesSlots, onChanged?: () => void) => target && <HostGit key={`${targetKey}:${surface}`} device={device} name={name} target={target} revision={revision} allowed={Boolean(capabilities?.gitWrite && capabilities.terminal)} canWork={Boolean(capabilities)} threadBusy={threadBusy} draft={gitDrafts[targetKey]} onDraft={saveGitDraft} surface={surface} route={gitRoute} onTab={openDestination} changesSlots={changesSlots} onChanged={onChanged}
    // Copy, merge and clean-up are gated by the host's Terminal permission.
    worktreeSection={surface === "repository" && target.threadId ? <HostWorktrees key={targetKey} device={device} name={name} target={target} revision={revision} allowed={Boolean(capabilities?.terminal)}
      focusRequest={worktreeFocus} onFocusHandled={clearWorktreeFocus} onReview={() => { setChangesView("files"); onTab("changes"); }} onFiles={() => onTab("files")} /> : undefined} />;
  return <StudioDockFrame open={open} covered={covered} rootRef={rootRef} onResizeStart={onResizeStart} onResizeKeyDown={onResizeKeyDown} resizeValue={resizeValue} resizeMax={resizeMax} tab={tab} onTab={onTab} onClose={onClose}>
    {tab === "files" && (files
      ? <FileBrowser key={targetKey} root={`/${workspaceName ?? name}`} source={files} onAttach={(path) => { const fileId = files.fileId(path); if (fileId) machineActions()?.attachHostFile(fileId); }} />
      : <><ToolToolbar label="Files" meta={`On ${name}`} /><div className="tool-body">{empty}</div></>)}
    {!target && tab !== "files" && tab !== "agents" && <><ToolToolbar label="Tools" meta={`On ${name}`} /><div className="tool-body">{empty}</div></>}
    {target && tab === "changes" && changesView === "files" && <HostChanges key={targetKey} device={device} name={name} target={target} context={context} views={changesViews} renderGit={(slots, onChanged) => gitPanel("changes", slots, onChanged)} />}
    {target && tab === "changes" && changesView === "checkpoints" && <>
      <ToolToolbar label="Changes" start={changesViews} meta={`On ${name}`} />
      {/* Restoring is gated by the host's Restore checkpoints and Terminal permissions. */}
      <div className="tool-body"><HostCheckpoints key={targetKey} device={device} name={name} target={target} revision={revision} threadOpen={Boolean(threadId)} allowed={Boolean(capabilities?.checkpointRestore && capabilities.terminal)} onFork={onFork} /></div>
    </>}
    {target && tab === "terminal" && <HostTerminal key={`${device}:${target.workspaceId}`} device={device} name={name} target={target} allowed={Boolean(capabilities?.terminal)} policy={context?.processPolicy}
      taskBar={<><ToolMenu label="More terminal actions" items={[rescanItem("Rescan quick actions and workflows")]} />
        <HostTaskBar device={device} name={name} target={target} context={context} rescan={rescan} onOpenThread={onOpenThread} /></>} />}
    {tab === "git" && gitPanel("repository")}
    {tab === "pulls" && gitPanel("pulls")}
    {tab === "agents" && <AgentsTool summary={threadTitle || (target?.threadId ? "This thread" : "No thread open")} meta={`On ${name}`} section={agentsSection?.section} sectionNonce={agentsSection?.nonce}>
      {target && <HostAgents key={targetKey} device={device} name={name} target={target} revision={revision} running={threadBusy} />}
      <HostUsage device={device} target={target} context={context} name={name} provider={threadProvider} title={threadTitle} busy={threadBusy} />
      <ToolMenu label="More agent actions" items={[rescanItem("Rescan skills and MCP servers")]} />
      <HostCapabilities device={device} name={name} target={target} context={context} rescan={rescan} />
    </AgentsTool>}
  </StudioDockFrame>;
}

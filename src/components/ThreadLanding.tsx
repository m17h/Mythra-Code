// The chat side's two landings, written once: the welcome screen (no project
// or Chats open) and the new-thread landing (a project or Chats with no
// thread yet). App.tsx fills them with live state; the hidden theme preview
// (src/themePreview) fills them with sample state, so a theme preview of a
// new thread or chat draws this exact markup and behaviour. `data-ct-control`
// opts a button in to bounded theme hover/focus motion (previewScenes.ts).

import { useEffect, useState, type ReactNode } from "react";
import { Check, Code2, Folder, FolderOpen, GitBranch, MessageSquare, ShieldAlert } from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { AnimatedMythraLogo } from "./AnimatedMythraLogo";
import { formatShortcut, type ShortcutId } from "../lib/shortcuts";
import { homeRelativePath } from "../lib/paths";
import { useTaskStore } from "../lib/taskStore";
import type { WorkspaceGitInfo } from "../lib/worktrees";

export function WelcomeLanding({ banner, onOpenProject, onOpenChats }: { banner?: ReactNode; onOpenProject: () => void; onOpenChats: () => void }) {
  return <section className="welcome-screen">
    {banner}
    <div className="welcome-orbit">
      <Code2 size={34} />
    </div>
    <h1>Choose how to work</h1>
    <p>Open a project folder for coding, or chat without one.</p>
    <div className="welcome-actions">
      <button className="primary-button large" data-ct-control="primary" onClick={onOpenProject}>
        <FolderOpen size={16} /> Open project
      </button>
      <button
        className="secondary-button"
        data-ct-control="secondary"
        onClick={onOpenChats}
      >
        <MessageSquare size={16} /> Open Chats
      </button>
    </div>
  </section>;
}

/** Where a new project thread works: shared checkout or an isolated worktree. */
export interface ThreadIsolationChoice {
  isolated: boolean;
  onChange: (isolated: boolean) => void;
  /** null while the project's Git status is being read. */
  git: WorkspaceGitInfo | null;
  initializing: boolean;
  onInitializeGit: () => void;
}

/** A shortcut on the landing's key row (03 P6): Commands, Tools, Model, Shortcuts. */
export interface LandingShortcut { id: ShortcutId; label: string; run: () => void }

/** A thread the landing offers to pick back up (06 wireframe 1). */
export interface LandingThread { id: string; title: string }

/**
 * The new-thread landing (03 P6, 06 wireframe 1).
 *
 *   (spacer: 22% of the stage, so the logo sits at the same height in a
 *    project, in Chats and in a worktree)
 *   AnimatedMythraLogo            unchanged
 *   What should we build?         .thread-empty-state h1 (theme hook)
 *   project · branch · path       quiet chips: branch opens Tools › Git,
 *                                 the path copies itself
 *   ⌘K Commands  ⌘B Tools …       .empty-state-actions (landing-action)
 *   ─ pinned to the bottom, aligned with the composer ─
 *   Continue where you left off   ≤3 working / waiting / new-result threads
 *   Work in [This checkout | New worktree]  caption
 */
export function ThreadLanding({ isChat, project, unavailable, notice, banner, isolation, branch, onOpenGit, shortcuts, recent, onOpenThread, logoMotionSnapshot }: {
  isChat: boolean;
  /** The open project (unused for Chats). */
  project?: { name: string; path: string };
  /** A thread failed to open: the landing is labelled as a separate new thread. */
  unavailable?: boolean;
  /** Shown first, e.g. the unavailable-thread recovery panel. */
  notice?: ReactNode;
  /** Shown above the logo, e.g. a provider handoff draft. */
  banner?: ReactNode;
  /** Only for a project with no thread yet. */
  isolation?: ThreadIsolationChoice;
  /** The checkout's branch, when known. */
  branch?: string | null;
  /** Opens Tools › Git. Absent for Chats. */
  onOpenGit?: () => void;
  shortcuts?: LandingShortcut[];
  /** This workspace's threads, newest first; the landing keeps those that need you. */
  recent?: LandingThread[];
  onOpenThread?: (threadId: string) => void;
  /** An assembled pose used by the hidden theme capture. */
  logoMotionSnapshot?: "idle" | "still";
}) {
  const workspaceName = isChat ? "Chats" : project?.name;
  const git = isolation?.git ?? null;
  const shownBranch = branch ?? git?.branch ?? null;
  return <div className={`thread-empty-state${unavailable ? " after-unavailable" : ""}`}>
    {notice}
    {banner}
    <div className="landing-hero">
      <AnimatedMythraLogo motionSnapshot={logoMotionSnapshot} />
      <h1>{unavailable ? "Or start a separate thread" : isChat ? "What should we talk about?" : "What should we build?"}</h1>
      {unavailable
        ? <p className="landing-context-note">A new thread in <span className="thread-empty-project" title={isChat ? undefined : project?.path}>{workspaceName}</span>; the one above stays in the sidebar.</p>
        : isChat
        ? <p className="landing-context-note">A chat with no project folder.</p>
        : project && <LandingContext project={project} branch={shownBranch} onOpenGit={onOpenGit} />}
      {!unavailable && shortcuts && shortcuts.length > 0 && (
        <div className="empty-state-actions landing-shortcuts" role="group" aria-label="Shortcuts">
          {shortcuts.map((shortcut) => (
            <button key={shortcut.id} type="button" data-ct-control="landing-action" onClick={shortcut.run} title={`${shortcut.label} (${formatShortcut(shortcut.id)})`}>
              <kbd>{formatShortcut(shortcut.id)}</kbd><span>{shortcut.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
    <div className="landing-foot">
      {!unavailable && recent && onOpenThread && <ContinueList threads={recent} onOpen={onOpenThread} />}
      {!isChat && isolation && <WorkIn isolation={isolation} projectName={project?.name ?? "this project"} />}
    </div>
  </div>;
}

function LandingContext({ project, branch, onOpenGit }: { project: { name: string; path: string }; branch: string | null; onOpenGit?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const shortPath = homeRelativePath(project.path);
  return <div className="landing-context">
    <span className="landing-chip landing-chip-project" title={project.path}><Folder size={12} aria-hidden="true" />{project.name}</span>
    {branch && (onOpenGit
      ? <button type="button" className="landing-chip" onClick={onOpenGit} title="Open Git in Tools"><GitBranch size={12} aria-hidden="true" /><span>{branch}</span></button>
      : <span className="landing-chip"><GitBranch size={12} aria-hidden="true" /><span>{branch}</span></span>)}
    <button
      type="button"
      className={`landing-chip landing-chip-path${copied ? " copied" : ""}`}
      title={`${project.path}. Click to copy`}
      aria-label={copied ? "Path copied" : `Copy path ${project.path}`}
      onClick={() => { void navigator.clipboard?.writeText(project.path).then(() => setCopied(true), () => undefined); }}
    >
      {copied ? <><Check size={12} aria-hidden="true" /><span>Copied</span></> : <span className="landing-path-text">{middleTruncate(shortPath, 44)}</span>}
    </button>
  </div>;
}

function middleTruncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.ceil((max - 1) * 0.4);
  return `${text.slice(0, head)}…${text.slice(text.length - (max - 1 - head))}`;
}

type ContinueState = "approval" | "working" | "unread";
const CONTINUE_WORDS: Record<ContinueState, string> = { approval: "Needs approval", working: "Working", unread: "New result" };

/** At most three threads that are working, waiting on you or finished with a result you haven't read; hidden when none. */
function ContinueList({ threads, onOpen }: { threads: LandingThread[]; onOpen: (threadId: string) => void }) {
  const ids = threads.map((thread) => thread.id);
  const key = useTaskStore((state) => ids.map((id) => {
    const task = state.tasks[id];
    if (task?.approvals.some((approval) => !(approval.method === "item/tool/requestUserInput" && approval.params.isBlocking === false))) return "approval";
    const status = state.statuses[id];
    if (status === "starting" || status === "running") return "working";
    return task?.unread ? "unread" : "";
  }).join(","));
  const states = key.split(",");
  const rank: Record<string, number> = { approval: 0, working: 1, unread: 2 };
  const shown = threads
    .map((thread, index) => ({ thread, state: states[index] as ContinueState | "", index }))
    .filter((entry): entry is { thread: LandingThread; state: ContinueState; index: number } => Boolean(entry.state))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.index - b.index)
    .slice(0, 3);
  if (!shown.length) return null;
  return <section className="landing-continue" aria-labelledby="landing-continue-title">
    <h2 id="landing-continue-title">Continue where you left off</h2>
    <ul>
      {shown.map(({ thread, state }) => <li key={thread.id}>
        <button type="button" className={`landing-continue-row ${state}`} onClick={() => onOpen(thread.id)}>
          <span className="landing-continue-mark" aria-hidden="true">
            {state === "working" ? <PixelWorkingMark size="sm" /> : state === "approval" ? <ShieldAlert size={14} /> : <span className="landing-continue-dot" />}
          </span>
          <span className="landing-continue-title">{thread.title}</span>
          <span className="landing-continue-state">{CONTINUE_WORDS[state]}</span>
        </button>
      </li>)}
    </ul>
  </section>;
}

/** Where the new thread works. It decides what Send does, so it sits right above the composer. */
function WorkIn({ isolation, projectName }: { isolation: ThreadIsolationChoice; projectName: string }) {
  const git = isolation.git;
  const ready = Boolean(git?.isRepo && git.isRoot && git.hasCommit);
  return <div className="landing-work-in">
    <span className="landing-work-in-label" id="landing-work-in-label">Work in</span>
    <div className="isolation-choice" role="group" aria-labelledby="landing-work-in-label">
      <button type="button" className={!isolation.isolated ? "active" : ""} data-ct-control="isolation-choice" aria-pressed={!isolation.isolated} onClick={() => isolation.onChange(false)} title={`Work directly in ${projectName}`}>
        <Folder size={14} aria-hidden="true" />
        <span><strong>This checkout</strong></span>
      </button>
      {git && !git.error && (
        (!git.isRepo || (git.isRoot && !git.hasCommit)) ? (
          <button
            type="button"
            className="git-initialize-choice"
            onClick={isolation.onInitializeGit}
            disabled={isolation.initializing}
            aria-busy={isolation.initializing}
            title="Create a local Git repository and initial snapshot. Nothing is pushed."
          >
            {isolation.initializing ? <PixelWorkingMark size="sm" /> : <GitBranch size={14} aria-hidden="true" />}
            <span><strong>{isolation.initializing ? "Preparing Git…" : git.isRepo ? "Create initial Git snapshot" : "Initialize Git"}</strong></span>
          </button>
        ) : (
          <button
            type="button"
            className={isolation.isolated ? "active" : ""}
            data-ct-control="isolation-choice"
            aria-pressed={isolation.isolated}
            onClick={() => isolation.onChange(true)}
            disabled={!git.isRoot || !git.hasCommit}
            title={!git.isRoot ? "Open the Git repository root to use a new worktree" : !git.hasCommit ? "Requires at least one Git commit" : "A private branch and worktree; apply or merge when ready"}
          >
            <GitBranch size={14} aria-hidden="true" />
            <span><strong className="isolated-worktree-title">New worktree</strong></span>
          </button>
        )
      )}
      {!git && (
        <button type="button" disabled title="Checking this project's Git status">
          <PixelWorkingMark size="sm" />
          <span><strong>Checking Git…</strong></span>
        </button>
      )}
      {git?.error && (
        <button type="button" disabled title={`${git.error}. Check that the project folder still exists.`}>
          <GitBranch size={14} aria-hidden="true" />
          <span><strong>Git unavailable</strong></span>
        </button>
      )}
    </div>
    {ready && (
      <small className="isolation-caption" aria-live="polite">{isolation.isolated ? "Works on a private branch; apply or merge when ready." : `Edits go straight into ${projectName}.`}</small>
    )}
  </div>;
}

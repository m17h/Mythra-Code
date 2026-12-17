import { EmptyState } from "./EmptyState";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownToLine, Command, Folder, GitBranch, GitCommitHorizontal, GitPullRequest, History, MessageSquare, Plus, RefreshCw, Search, Settings, TextSearch, Upload, Workflow as WorkflowIcon, X } from "lucide-react";
import type { WorkflowDefinition } from "../lib/workflows";
import type { Project, Provider, SettingsSection, Thread } from "../types";
import { PixelStatus, ProviderMark, type PixelState } from "./ui";
import { timeAgo } from "../lib/timeAgo";
import { STUDIO_DESTINATIONS, type StudioDestination } from "../lib/studioTabs";
import type { GitRoute } from "../lib/projectGit";
import { formatKeys } from "../lib/shortcuts";
import { toolShortcutFor } from "../lib/toolShortcuts";
import { useModalFocus } from "../hooks/useModalFocus";
import { searchWords } from "../lib/searchMatch";
import { SETTINGS_PANE_ICONS } from "./settingsPaneIcons";
import { studioDestinationMeta } from "./studioTabMeta";

/** A command the app adds to the palette (thread actions, toggles, stop). */
export interface PaletteCommand {
  id: string;
  label: string;
  /** Shown only on the highlighted row. */
  detail?: string;
  /** Heading the command is listed under; defaults to "Commands". */
  group?: string;
  icon?: typeof Command;
  /** Already formatted for this platform (see `formatShortcut`). */
  shortcut?: string;
  /** Extra words that should find this command. */
  keywords?: string;
  /** Says why it can't run; the row stays listed but can't be chosen. */
  disabledReason?: string;
  run: () => void;
}

/** What the palette shows beside a thread (01 P17): its mark, project and state. */
export interface PaletteThreadInfo {
  provider?: Provider;
  project?: { id: string; name: string };
  /** A live or waiting state, drawn with the dot-matrix glyph. */
  state?: PixelState;
  /** Waiting on the person: listed under "Needs you" when nothing is typed. */
  needsYou?: boolean;
}

/** Content matches for the current query (the open workspace's conversations). */
export interface PaletteContentMatches {
  query: string;
  threads: Thread[];
  status: "searching" | "complete" | "partial" | "unavailable";
}

interface PaletteAction extends PaletteCommand {
  group: string; icon: typeof Command; aliases?: string[]; order: number;
  thread?: { info: PaletteThreadInfo; updatedAt: number };
  project?: Project;
}

// Word matching is shared with the shortcuts sheet (src/lib/searchMatch.ts).

/**
 * What each Tools tab is for. The name and icon come from the rail's own
 * metadata (STUDIO_TAB_META) so the two can't drift apart; only this
 * description is the palette's.
 */
export const TOOL_DESCRIPTIONS: Record<StudioDestination, string> = {
  changes: "Stage, commit, diff, checkpoints, AI review and checks",
  pulls: "This branch's pull request, the pull request list and new pull requests",
  git: "Branch, fetch, pull, push, worktree and history",
  checkpoints: "In Changes: restore, reapply, accept and preview saved project states",
  worktrees: "In Git: review, apply, merge and clean up the isolated branch",
  files: "Browse, preview, search and attach project files",
  terminal: "Run commands in the project folder",
  actions: "In Terminal: run command, checks, quick actions and workflows",
  agents: "Sub-agents, context & cost, and this thread's skills and MCP",
  usage: "In Agents: cost, tokens and context for this thread",
  skills: "In Agents: skills and MCP servers this thread can use",
};

/**
 * The palette's Tools entries: the six tools in strip order (⌥⌘1–6), then
 * the sections that open inside them (Checkpoints, Worktree, Tasks, …).
 */
export const TOOL_ACTIONS: Array<[StudioDestination, string, string, typeof Command]> = STUDIO_DESTINATIONS.map((id) =>
  [id, studioDestinationMeta(id).label, TOOL_DESCRIPTIONS[id], studioDestinationMeta(id).icon]);

/**
 * Git destinations. Each one opens a view and focuses a control; none of them
 * runs Git. "Push" lands on the Push button, which still has to be pressed.
 * Labels match the Git panel's buttons; an ellipsis only where the next step
 * asks for more input (a commit message, a branch name), as in menus.
 */
const GIT_ROUTES: Array<[string, string, string, Omit<GitRoute, "nonce">, typeof Command]> = [
  ["git-commit", "Commit…", "Write a message; nothing is committed until you press Commit", { view: "changes", focus: "commit" }, GitCommitHorizontal],
  ["git-branch", "Switch or create branch…", "Checkout or start a new branch", { view: "changes", focus: "branch" }, GitBranch],
  ["git-fetch", "Fetch", "Goes to Fetch; nothing downloads until you press it", { view: "changes", focus: "fetch" }, RefreshCw],
  ["git-pull", "Pull", "Goes to Pull (fast-forward); nothing changes until you press it", { view: "changes", focus: "pull" }, ArrowDownToLine],
  ["git-push", "Push", "Goes to Push; nothing uploads until you press it", { view: "changes", focus: "push" }, Upload],
  ["git-pulls", "Pull requests", "Browse, search, checks, reviews and merge", { view: "pulls", focus: "pullRequestSearch" }, GitPullRequest],
  ["git-history", "Commit history", "Commit log for the current branch", { view: "history" }, History],
];

/** Settings panes, by the names the Settings rail uses. */
const SETTINGS_PANES: Array<[SettingsSection, string, string]> = [
  ["general", "General", "behavior notifications menu bar"],
  ["appearance", "Appearance", "theme font size dark light"],
  ["models", "Models & accounts", "provider sign in api key account"],
  ["voice", "Voice input", "dictation microphone transcription"],
  ["prompts", "Instructions & memory", "system prompt agents.md claude.md instructions memory learning preferences"],
  ["agents", "Sub-agents", "delegate crew"],
  ["skills", "Skills & MCP", "markdown skills mcp servers language tools lsp servers"],
  ["workflows", "Automations", "library workflows recipes quick actions"],
  ["scheduled-tasks", "Automations › Schedules", "automations scheduled tasks prompts workflows schedule timer recurring"],
  ["projects", "Projects", "project folders overrides"],
  ["github", "GitHub", "clone repository"],
  ["devices", "Devices", "remote pair network"],
  ["usage", "Usage", "quota cost pricing spending limits prices"],
  ["updates", "Updates", "version upgrade"],
  ["system", "Advanced", "terminal diagnostics privacy"],
];

const GROUP_ORDER = ["Best match", "Suggested", "Needs you", "Recent threads", "Go to", "Threads", "Projects", "Commands", "Thread", "Project", "Tools", "Git", "Window", "Appearance", "Settings", "Workflows", "In conversations", "New thread"];
/** With nothing typed, these are listed under "Go to". */
const GO_TO_IDS = ["activity-inbox", "usage", "settings"];
/** Groups that list things rather than commands; `>` hides them. */
const THING_GROUPS = new Set(["Threads", "Projects", "Recent threads", "Needs you", "In conversations"]);

/** Keeps a long thread list from burying every command when nothing is typed. */
const EMPTY_QUERY_THREAD_LIMIT = 5;
/** With nothing typed, what the moment calls for leads: stop a run, answer an
 * approval, or start something new. */
const SUGGESTED_IDS = ["focus-approval", "stop", "new"];

/** 0 = the label is the query, 1 = the label starts with it, 2 = every word
 * is in the label, 3 = found only in detail or keywords. */
function matchRank(action: { label: string }, terms: string[], canonical: string): number {
  const words = searchWords(action.label);
  if (words.join(" ") === canonical || [...words].sort().join(" ") === [...terms].sort().join(" ")) return 0;
  if (words.join(" ").startsWith(canonical)) return 1;
  if (terms.every((term) => words.some((word) => word.includes(term)))) return 2;
  return 3;
}

function highlight(text: string, terms: string[]): ReactNode {
  if (!terms.length) return text;
  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    let from = 0;
    while (term && (from = lower.indexOf(term, from)) !== -1) {
      ranges.push([from, from + term.length]);
      from += term.length;
    }
  }
  if (!ranges.length) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range] as [number, number]);
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  merged.forEach(([start, end], index) => {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<mark key={index}>{text.slice(start, end)}</mark>);
    cursor = end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

export function CommandPalette({ open, projects, threads, workflows, projectActive, commands = [], onClose, onProject, onThread, onWorkflow, onNewThread, onSettings, onTool, onGitRoute,
  threadInfo, initialQuery = "", onQueryChange, contentMatches, onNewThreadWithText }: {
  open: boolean;
  projects: Project[];
  /** Ranked by the caller: the open project's threads first, then recent. */
  threads: Thread[];
  threadInfo?: (thread: Thread) => PaletteThreadInfo;
  /** Text to start with (typing on the sidebar's Search). */
  initialQuery?: string;
  /** The typed query (without a `>` or scope), for conversation-content search. */
  onQueryChange?: (query: string) => void;
  contentMatches?: PaletteContentMatches | null;
  /** "New thread: “…”": fills the composer, never sends. */
  onNewThreadWithText?: (text: string) => void;
  workflows: WorkflowDefinition[];
  projectActive: boolean;
  /** Everyday actions the app owns: stop, toggles, thread "…" menu actions. */
  commands?: PaletteCommand[];
  onClose: () => void;
  onProject: (project: Project) => void;
  onThread: (thread: Thread) => void;
  onWorkflow: (workflow: WorkflowDefinition) => void;
  onNewThread: () => void;
  onSettings: (section?: SettingsSection) => void;
  onTool: (tab: StudioDestination) => void;
  /** Opens a Git view and focuses a control. Never runs a Git action. */
  onGitRoute?: (route: Omit<GitRoute, "nonce">) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<{ id: string; name: string } | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  useModalFocus(dialogRef, open);
  // `>` lists commands only; `in:name` scopes threads to a project.
  const commandMode = query.trimStart().startsWith(">");
  const inMatch = /^\s*in:(\S+)\s*/i.exec(query);
  const typedScope = inMatch ? projects.find((project) => project.name.toLowerCase().startsWith(inMatch[1].toLowerCase())) : undefined;
  const effectiveScope = scope ?? (typedScope ? { id: typedScope.id, name: typedScope.name } : null);
  const searchText = (commandMode ? query.trimStart().slice(1) : inMatch && typedScope ? query.slice(inMatch[0].length) : query);
  const terms = useMemo(() => searchWords(searchText), [searchText]);
  const onQueryChangeRef = useRef(onQueryChange);
  onQueryChangeRef.current = onQueryChange;
  useEffect(() => { onQueryChangeRef.current?.(commandMode ? "" : searchText.trim()); }, [commandMode, searchText]);
  const actions = useMemo<PaletteAction[]>(() => {
    let order = 0;
    const next = () => order++;
    const allActions: PaletteAction[] = [
      { id: "new", label: "New thread", detail: "Start in the active project or Chats", group: "Commands", icon: Plus, shortcut: formatKeys(["Mod", "N"]), run: onNewThread, order: next() },
      ...commands.map((command) => ({ ...command, group: command.group ?? "Commands", icon: command.icon ?? Command, order: next() })),
      ...(projectActive ? TOOL_ACTIONS.map(([id, label, detail, icon]) => ({
        id: `tool-${id}`, label, detail, icon, group: "Tools", keywords: `open tools panel workspace ${id}${id === "changes" ? " git diff stage" : ""}`,
        ...(id === "changes" ? { aliases: ["git changes"] } : {}),
        shortcut: toolShortcutFor(id) || undefined, run: () => onTool(id), order: next(),
      })) : []),
      ...(projectActive && onGitRoute ? GIT_ROUTES.map(([id, label, detail, route, icon]) => ({
        id, label, detail, icon, group: "Git", keywords: "git",
        aliases: [id.replaceAll("-", " "), `git ${label}`, ...(id === "git-pulls" ? ["git pr", "git pull requests"] : [])],
        ...(id === "git-pulls" ? { shortcut: toolShortcutFor("pulls") } : {}),
        run: () => onGitRoute(route), order: next(),
      })) : []),
      { id: "settings", label: "Open Settings", detail: "All settings", group: "Settings", icon: Settings, shortcut: formatKeys(["Mod", ","]), run: () => onSettings(), order: next() },
      ...SETTINGS_PANES.map(([section, label, keywords]) => ({
        id: `settings-${section}`, label, detail: `Settings · ${label}`, group: "Settings", icon: SETTINGS_PANE_ICONS[section], keywords: `settings ${keywords}`,
        run: () => onSettings(section), order: next(),
      })),
      ...workflows.filter((workflow) => workflow.enabled).map((workflow) => ({
        id: `workflow-${workflow.id}`,
        label: workflow.name,
        // A workflow on another device names that device; its steps aren't listed here.
        detail: (workflow as WorkflowDefinition & { paletteDetail?: string }).paletteDetail ?? `${projects.find((project) => project.id === workflow.projectId)?.name ?? (workflow.projectId ? "Choose a project" : "Any project")} · ${workflow.steps.length} step${workflow.steps.length === 1 ? "" : "s"}`,
        group: "Workflows",
        icon: WorkflowIcon,
        keywords: "run workflow",
        run: () => onWorkflow(workflow),
        order: next(),
      })),
      ...projects.map((project) => ({ id: `project-${project.id}`, label: project.name, detail: project.path, group: "Projects", icon: Folder, run: () => onProject(project), order: next(), project })),
      ...threads.flatMap((thread) => {
        const info = threadInfo?.(thread) ?? {};
        if (effectiveScope && info.project?.id !== effectiveScope.id) return [];
        return [{ id: `thread-${thread.id}`, label: thread.name || thread.preview || "Untitled thread", detail: thread.name && thread.preview ? thread.preview : undefined,
          keywords: info.project?.name, group: "Threads", icon: MessageSquare, run: () => onThread(thread), order: next(), thread: { info, updatedAt: thread.updatedAt } }];
      }),
    ];
    const canonicalQuery = [...terms].sort().join(" ");
    const matchesAlias = (action: PaletteAction) => action.aliases?.some((alias) => searchWords(alias).sort().join(" ") === canonicalQuery);
    // An explicit Git destination must win over incidental words such as
    // "press" matching "PR" or the generic Open Git workspace command.
    const exactDestination = canonicalQuery && allActions.some(matchesAlias);
    let threadCount = 0;
    let needsYouCount = 0;
    const typed = terms.join(" ");
    const filtered = allActions.filter((action) => {
      if (commandMode && THING_GROUPS.has(action.group)) return false;
      if (effectiveScope && action.group !== "Threads") return false;
      if (exactDestination) return matchesAlias(action);
      if (!terms.length) {
        // Settings panes and Git destinations are found by typing; the empty
        // palette leads with what needs you, recent threads and everyday commands.
        if (action.group === "Settings" && action.id !== "settings") return false;
        if (action.group === "Git") return false;
        if (action.group === "Projects" && !commandMode) return false;
        if (action.group === "Threads") {
          if (effectiveScope) return true;
          if (action.thread?.info.needsYou) return needsYouCount++ < EMPTY_QUERY_THREAD_LIMIT;
          return threadCount++ < EMPTY_QUERY_THREAD_LIMIT;
        }
        return true;
      }
      const words = searchWords(`${action.label} ${action.detail ?? ""} ${action.group} ${action.keywords ?? ""}`);
      return terms.every((term) => words.some((word) => word.includes(term)));
    });
    const placed = filtered.map((action) => {
      if (!terms.length) {
        if (SUGGESTED_IDS.includes(action.id)) return { ...action, group: "Suggested", rank: SUGGESTED_IDS.indexOf(action.id) };
        if (GO_TO_IDS.includes(action.id)) return { ...action, group: "Go to", rank: GO_TO_IDS.indexOf(action.id) };
        if (action.group === "Threads" && !effectiveScope) return { ...action, group: action.thread?.info.needsYou ? "Needs you" : "Recent threads", rank: 0 };
        return { ...action, rank: 0 };
      }
      const rank = matchRank(action, terms, typed);
      // A command whose name is exactly what was typed comes first, ahead of
      // every incidental match, and is not listed a second time below.
      return rank === 0 ? { ...action, group: "Best match", rank } : { ...action, rank };
    });
    // Conversation content found by the app's search, after name matches.
    const listed = new Set(placed.map((action) => action.id));
    if (!commandMode && terms.length && contentMatches && contentMatches.query === searchText.trim()) {
      for (const thread of contentMatches.threads) {
        const id = `thread-${thread.id}`;
        if (listed.has(id)) continue;
        const info = threadInfo?.(thread) ?? {};
        if (effectiveScope && info.project && info.project.id !== effectiveScope.id) continue;
        placed.push({ id: `content-${thread.id}`, label: thread.name || thread.preview || "Untitled thread", group: "In conversations", icon: TextSearch,
          run: () => onThread(thread), order: next(), thread: { info, updatedAt: thread.updatedAt }, rank: 0 });
      }
    }
    // Always last: start a thread with what was typed (fills the composer).
    const text = searchText.trim();
    if (!commandMode && text && onNewThreadWithText) {
      placed.push({ id: "new-with-text", label: `New thread: “${text.length > 60 ? `${text.slice(0, 59)}…` : text}”`, group: "New thread", icon: Plus,
        shortcut: formatKeys(["Mod", "Enter"]), detail: "Puts this text in the message box; nothing is sent", run: () => onNewThreadWithText(text), order: next(), rank: 0 });
    }
    // Group order is fixed so arrowing never jumps between kinds of result;
    // inside a group, closer name matches come first.
    return placed.sort((a, b) => {
      const groupA = GROUP_ORDER.indexOf(a.group);
      const groupB = GROUP_ORDER.indexOf(b.group);
      return (groupA === -1 ? 99 : groupA) - (groupB === -1 ? 99 : groupB) || a.rank - b.rank || a.order - b.order;
    });
  }, [commandMode, commands, contentMatches, effectiveScope, onGitRoute, onNewThread, onNewThreadWithText, onProject, onSettings, onThread, onTool, onWorkflow, projectActive, projects, searchText, terms, threadInfo, threads, workflows]);

  const groups = useMemo(() => {
    const order: string[] = [];
    const buckets = new Map<string, Array<{ action: PaletteAction; index: number }>>();
    actions.forEach((action, index) => {
      if (!buckets.has(action.group)) {
        buckets.set(action.group, []);
        order.push(action.group);
      }
      buckets.get(action.group)!.push({ action, index });
    });
    return order.map((label) => ({ label, items: buckets.get(label)! }));
  }, [actions]);

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setScope(null);
    setActive(0);
    pointerRef.current = null;
    // useModalFocus already focuses the input during this commit. A later
    // queued focus would steal focus back after the user's first Tab.
  }, [open]);

  // Keyboard selection has to stay visible when the list scrolls past the fold.
  // Guarded because non-browser DOM implementations omit scrollIntoView.
  useEffect(() => {
    const selected = resultsRef.current?.querySelector<HTMLElement>("[role='option'].active");
    selected?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  if (!open) return null;
  const choose = (action: PaletteAction | undefined) => {
    if (!action || action.disabledReason) return;
    onClose();
    action.run();
  };
  const move = (delta: number) => setActive((value) => {
    if (!actions.length) return 0;
    return (value + delta + actions.length) % actions.length;
  });
  const activeAction = actions[active];
  const contentStatus = !commandMode && terms.length && contentMatches && contentMatches.query === searchText.trim() ? contentMatches.status : null;
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div ref={dialogRef} className="command-palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}>
        <div className="palette-search">
          <Search size={16} aria-hidden="true" />
          {effectiveScope && <span className="palette-scope" aria-label={`Searching threads in ${effectiveScope.name}`}>in {effectiveScope.name}
            {scope && <button type="button" tabIndex={-1} aria-label="Search everywhere" onClick={() => { setScope(null); inputRef.current?.focus(); }}><X size={12} /></button>}
          </span>}
          <input
            role="combobox"
            aria-expanded="true"
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-label="Search commands, projects and threads"
            aria-controls="command-palette-results"
            aria-activedescendant={activeAction ? `command-${activeAction.id}` : undefined}
            ref={inputRef}
            value={query}
            onChange={(event) => {
              const value = event.target.value;
              // "in:name " (with the space) turns into the scope chip.
              const typed = !scope && /^\s*in:(\S+)\s/i.exec(value);
              const match = typed ? projects.find((project) => project.name.toLowerCase().startsWith(typed[1].toLowerCase())) : undefined;
              if (typed && match) { setScope({ id: match.id, name: match.name }); setQuery(value.slice(typed[0].length)); }
              else setQuery(value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
              else if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
              else if (event.key === "PageDown") { event.preventDefault(); setActive((value) => Math.min(actions.length - 1, value + 8)); }
              else if (event.key === "PageUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 8)); }
              else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                const text = searchText.trim();
                if (text && onNewThreadWithText) { onClose(); onNewThreadWithText(text); }
              }
              else if (event.key === "Enter") { event.preventDefault(); choose(activeAction); }
              else if (event.key === "Tab" && !event.shiftKey && activeAction?.project) {
                // Tab on a project scopes the search to its threads.
                event.preventDefault();
                setScope({ id: activeAction.project.id, name: activeAction.project.name });
                setQuery("");
                setActive(0);
              }
              else if (event.key === "Backspace" && !query && scope) { event.preventDefault(); setScope(null); }
            }}
            placeholder={effectiveScope ? `Search threads in ${effectiveScope.name}…` : "Search threads, projects and commands…"}
          />
        </div>
        <div className="palette-results" id="command-palette-results" role="listbox" aria-label="Results" ref={resultsRef}>
          {groups.map((group) => (
            <div className="palette-group" key={group.label} role="group" aria-label={group.label}>
              <span className="palette-group-label" aria-hidden>{group.label}</span>
              {group.items.map(({ action, index }) => {
                const isActive = active === index;
                return (
                  <div
                    id={`command-${action.id}`}
                    role="option"
                    aria-selected={isActive}
                    aria-disabled={action.disabledReason ? true : undefined}
                    key={action.id}
                    className={`palette-row ${isActive ? "active" : ""} ${action.disabledReason ? "disabled" : ""}`}
                    title={action.disabledReason}
                    // Only real pointer movement moves the selection, so a list
                    // scrolling under a still pointer never steals it.
                    onPointerMove={(event) => {
                      const last = pointerRef.current;
                      pointerRef.current = { x: event.clientX, y: event.clientY };
                      if (!last || (last.x === event.clientX && last.y === event.clientY)) return;
                      if (!isActive) setActive(index);
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(action)}
                  >
                    <span className="palette-row-icon" aria-hidden="true">{action.thread?.info.provider
                      ? <ProviderMark provider={action.thread.info.provider} size={14} />
                      : <action.icon size={14} />}</span>
                    <span className="palette-row-text">
                      <span className="palette-row-label">{highlight(action.label, terms)}</span>
                      {!action.thread && isActive && (action.disabledReason || action.detail) && <span className="palette-row-detail">{action.disabledReason ?? action.detail}</span>}
                    </span>
                    {action.thread ? <span className="palette-row-meta">
                      {action.thread.info.state && <PixelStatus state={action.thread.info.state} size="sm" live={action.thread.info.state === "working"} />}
                      <span className="ui-truncate">{[action.thread.info.project?.name, timeAgo(action.thread.updatedAt)].filter(Boolean).join(" · ")}</span>
                    </span>
                      : action.project ? <span className="palette-row-meta"><kbd className="palette-row-keys">Tab</kbd> to search in it</span>
                      : action.shortcut && <kbd className="palette-row-keys" aria-label={`Shortcut ${action.shortcut}`}>{action.shortcut}</kbd>}
                  </div>
                );
              })}
            </div>
          ))}
          {contentStatus && contentStatus !== "complete" && <p className="palette-note" role="status">
            {contentStatus === "searching" ? "Searching conversation content…"
              : contentStatus === "partial" ? "Content search is partial. More conversations may match."
              : "Conversation content search is unavailable. Only names are searched."}
          </p>}
          {!actions.length && <EmptyState variant="compact" className="palette-empty" icon={Search} role="status" title="No results" text={<>Nothing matches “{searchText.trim()}”. Try a command, project or thread name.</>} />}
        </div>
        <div className="palette-footer" aria-hidden="true">
          <span><kbd>↑↓</kbd> Navigate</span>
          <span><kbd>↩</kbd> Open</span>
          {onNewThreadWithText && <span><kbd>{formatKeys(["Mod", "Enter"])}</kbd> New thread with this text</span>}
          <span><kbd>&gt;</kbd> Commands</span>
          <span><kbd>Esc</kbd> Close</span>
        </div>
      </div>
    </div>
  );
}

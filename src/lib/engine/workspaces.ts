import type { AppSettings, Project, ThreadSubagentSettings, WorkspaceMode } from "../../types";
import { sanitizeChildAgentPolicies, type ChildAgentPolicy } from "../childAgents";
import { sanitizeThreadSubagentSettings } from "../threadSubagentSettings";
import { friendlyError } from "../errors";
import { normalizedProjectPath } from "../paths";
import { forgetProjectNotes } from "../projectKnowledge";
import { rebasePersistedIntent } from "../persistedIntent";
import { deferUntilRemoteStateAdopted, isRemoteStateFenced, loadStored, storeValue, subscribeRemoteStateAdoption } from "../storage";
import type { EngineHost } from "./host";
import { normalizeProjects, normalizeWorkspaceSettings } from "./workspaceSettings";
import { THREAD_REGISTRY_KEYS, type ThreadRegistry } from "./threadRegistry";

const keys = {
  projects: "kiwi.projects",
  settings: "kiwi.settings",
  workspaceMode: "kiwi.workspaceMode",
  childAgentPolicies: "kiwi.childAgentPolicies",
  threadSubagentSettings: "kiwi.threadSubagentSettings",
};
const dataFields = ["projects", "settings", "childAgentPolicies", "threadSubagentSettings"] as const;
type StoredField = typeof dataFields[number];
type Update<T> = T | ((current: T) => T);
interface WorkspaceData {
  projects: Project[];
  settings: AppSettings;
  childAgentPolicies: Record<string, ChildAgentPolicy>;
  threadSubagentSettings: Record<string, ThreadSubagentSettings>;
  workspaceMode: WorkspaceMode;
  activeProjectId: string | null;
  chatWorkspace: Project | null;
}

function derive(data: WorkspaceData) {
  const selected = data.projects.find((entry) => entry.id === data.activeProjectId) ?? data.projects[0];
  const workspaceMode: WorkspaceMode = selected && data.workspaceMode === "project" ? "project" : "chat";
  const activeProject = workspaceMode === "project" ? selected ?? null : null;
  const activeWorkspace = workspaceMode === "chat" ? data.chatWorkspace : activeProject;
  return {
    ...data, workspaceMode, activeProjectId: selected?.id ?? null,
    activeProject, activeWorkspace, activeWorkspacePath: activeWorkspace ? normalizedProjectPath(activeWorkspace.path) : null,
  };
}

/** Created once per hydrated engine. Only the desktop selects a workspace.
 * Jobs and remote requests resolve an explicit ID or logical thread binding. */
export function createWorkspaces(host: EngineHost, threads: ThreadRegistry) {
  const projects = normalizeProjects(loadStored<Project[]>(keys.projects, []));
  let state = derive({
    projects,
    settings: normalizeWorkspaceSettings(loadStored<Partial<AppSettings>>(keys.settings, {})),
    childAgentPolicies: sanitizeChildAgentPolicies(loadStored(keys.childAgentPolicies, {})),
    threadSubagentSettings: sanitizeThreadSubagentSettings(loadStored(keys.threadSubagentSettings, {})),
    workspaceMode: loadStored<WorkspaceMode>(keys.workspaceMode, projects.length ? "project" : "chat"),
    activeProjectId: projects[0]?.id ?? null,
    chatWorkspace: null,
  });
  const subscribers = new Set<() => void>();
  let selectionRevision = 0;
  let chatRequest: Promise<void> | undefined;

  function publish(patch: Partial<WorkspaceData>, persist?: StoredField) {
    const next = derive({ ...state, ...patch });
    const changedMode = next.workspaceMode !== state.workspaceMode;
    if (!persist && !changedMode && next.activeProjectId === state.activeProjectId
      && dataFields.every((field) => next[field] === state[field]) && next.chatWorkspace === state.chatWorkspace) return;
    state = next;
    if (persist) storeValue(keys[persist], next[persist]);
    if (changedMode && patch.workspaceMode === undefined) storeValue(keys.workspaceMode, next.workspaceMode);
    for (const notify of subscribers) notify();
  }

  function setter<K extends StoredField>(field: K) {
    type Value = WorkspaceData[K];
    function set(update: Update<Value>) {
      const base = state[field];
      // A paired device can be midway through a stamped SQLite commit.
      // Replay the local edit over its result and preserve unrelated fields.
      if (deferUntilRemoteStateAdopted(keys[field], () => set(typeof update === "function" ? update
        : rebasePersistedIntent(base, update, state[field]) as Value))) return;
      const next = typeof update === "function" ? (update as (current: Value) => Value)(base) : update;
      if (!Object.is(next, base)) publish({ [field]: next }, field);
    }
    return set;
  }

  const setProjects = setter("projects");

  // Both local confirmation and a paired request can outlive the project
  // they refer to. Re-read its ownership before clearing any associated data.
  function removeProject(expected: Project, disablePublishing: (id: string) => void) {
    const current = state.projects.find((project) => project.id === expected.id);
    if (!current || normalizedProjectPath(current.path) !== normalizedProjectPath(expected.path)) {
      return { code: "thread_unavailable", message: "This project changed. Select it again before removing it." } as const;
    }
    if (isRemoteStateFenced(keys.projects) || isRemoteStateFenced(THREAD_REGISTRY_KEYS.threadWorktrees)) {
      return { code: "busy", message: "A connected device is updating this workspace. Try again when it finishes." } as const;
    }
    if (Object.values(threads.getState().threadWorktrees).some((record) => record.status !== "removed"
      && normalizedProjectPath(record.projectPath) === normalizedProjectPath(current.path))) {
      return { code: "busy", message: "Remove this project’s isolated worktrees before removing it from Mythra Code." } as const;
    }
    try { forgetProjectNotes(current); }
    catch { return { code: "host_unavailable", message: "Project knowledge could not be cleared. The project is still in Mythra Code." } as const; }
    disablePublishing(current.id);
    setProjects((entries) => entries.filter((entry) => entry.id !== current.id));
    return null;
  }

  function select(mode: WorkspaceMode, id: string | null, revision: number) {
    if (revision !== selectionRevision) return;
    const retry = () => select(mode, id, revision);
    // A project added in this same commit may not have been published yet.
    if (mode === "project" && !state.projects.some((project) => project.id === id)) {
      deferUntilRemoteStateAdopted(keys.projects, retry);
      return;
    }
    if (deferUntilRemoteStateAdopted(keys.workspaceMode, retry)) return;
    if (mode !== state.workspaceMode) storeValue(keys.workspaceMode, mode);
    publish({ workspaceMode: mode, activeProjectId: mode === "project" ? id : state.activeProjectId });
  }

  function start(onError: (message: string) => void) {
    const stopData = dataFields.map((field) => subscribeRemoteStateAdoption(keys[field], (value) => {
      if (!value || typeof value !== "object" || Array.isArray(value) !== (field === "projects")) return;
      publish({ [field]: value });
    }));
    const stopMode = subscribeRemoteStateAdoption(keys.workspaceMode, (mode) => {
      if (mode === "project" || mode === "chat") publish({ workspaceMode: mode });
    });
    let disposed = false;
    if (!state.chatWorkspace) {
      chatRequest ??= host.invoke<string>("normal_chat_workspace").then((path) => {
        if (path) publish({ chatWorkspace: { id: "openkiwi-normal-chats", name: "Chats", isChat: true, path } });
      }).finally(() => { chatRequest = undefined; });
      void chatRequest.catch((reason) => { if (!disposed) onError(friendlyError(reason)); });
    }
    return () => { disposed = true; stopMode(); for (const stop of stopData) stop(); };
  }

  function projectForPath(path?: string) {
    if (!path) return undefined;
    const target = normalizedProjectPath(path);
    return state.projects.find((project) => normalizedProjectPath(project.path) === target);
  }

  function workspaceForPath(path?: string) {
    const project = projectForPath(path);
    if (project) return project;
    const chat = state.chatWorkspace;
    return chat && path && normalizedProjectPath(chat.path) === normalizedProjectPath(path) ? chat : undefined;
  }

  const getThreadProjectPath = (id: string) => threads.getState().threadProjects[id];
  return {
    start,
    getSnapshot: () => state,
    subscribe(notify: () => void) {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    setProjects, removeProject,
    persistSettings: setter("settings"),
    persistChildAgentPolicies: setter("childAgentPolicies"),
    persistThreadSubagentSettings: setter("threadSubagentSettings"),
    selectProject: (id: string) => select("project", id, ++selectionRevision),
    setWorkspaceMode: (mode: WorkspaceMode) => select(mode, state.activeProjectId, ++selectionRevision),
    getSettings: () => state.settings,
    getProjects: () => state.projects,
    getChatWorkspace: () => state.chatWorkspace,
    getWorkspaces: () => state.chatWorkspace ? [...state.projects, state.chatWorkspace] : state.projects,
    getThreadProjectPath,
    getThreadWorktree: (id: string) => threads.getState().threadWorktrees[id],
    projectForPath, workspaceForPath,
    projectForThread: (id: string) => projectForPath(getThreadProjectPath(id)),
    workspaceForThread: (id: string) => workspaceForPath(getThreadProjectPath(id)),
    // Compatibility for consumers still expecting a stable ref-shaped port.
    projectsRef: { get current() { return state.projects; } },
    settingsRef: { get current() { return state.settings; } },
    childAgentPoliciesRef: { get current() { return state.childAgentPolicies; } },
    threadSubagentSettingsRef: { get current() { return state.threadSubagentSettings; } },
    activeProjectIdRef: { get current() { return state.activeProjectId; } },
    activeWorkspacePathRef: { get current() { return state.activeWorkspacePath; } },
  };
}

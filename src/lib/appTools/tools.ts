// Names of the project control tools on the mythra_agents bridge. The Rust
// catalog (src-tauri/src/agent_app_tools.rs) is the authority on what a
// registration exposes; this list only routes relayed calls.

export const APP_TOOLS = [
  "start_project_run",
  "stop_project_run",
  "read_project_run",
  "capture_project_preview",
  "start_project_checks",
  "read_project_checks",
  "read_thread_worktree",
  "read_project_git_status",
  "read_thread_pull_requests",
  "read_pull_request_checks",
  "create_thread_pull_request",
  "link_thread_pull_request",
] as const;

export type AppTool = (typeof APP_TOOLS)[number];

/** Tools that start or stop a process or change the thread's pull requests; Read-only registrations never have them. */
export const APP_ACTION_TOOLS: readonly AppTool[] = ["start_project_run", "stop_project_run", "capture_project_preview", "start_project_checks", "create_thread_pull_request", "link_thread_pull_request"];

/** Starts that ask the user first in Ask mode. Stopping and linking never need approval. */
export const APP_START_TOOLS: readonly AppTool[] = ["start_project_run", "start_project_checks"];

/** Publishes to GitHub, so it asks the user first in Ask to act and in Full access. */
export const APP_PUBLISH_TOOLS: readonly AppTool[] = ["create_thread_pull_request"];

/** The app-owned approval card a start waits on in Ask to act (approval.ts). */
export const APP_TOOL_APPROVAL_METHOD = "openkiwi/app-tools/start";

export function isAppTool(tool: string): tool is AppTool {
  return (APP_TOOLS as readonly string[]).includes(tool);
}

/** What the model is told, given the tools its bridge really carries. */
export interface AppToolsPromptState {
  /** The read tools are registered. */
  available: boolean;
  /** The start/stop tools are registered (Ask or Full access). */
  canAct: boolean;
  canPreview?: boolean;
  /** The pull request tools are registered. */
  pullRequests: boolean;
}

export function appToolsPromptState(toolNames: readonly string[] | undefined): AppToolsPromptState {
  const names = toolNames ?? [];
  return {
    available: names.includes("read_project_run"),
    canAct: names.includes("start_project_run"),
    canPreview: names.includes("capture_project_preview"),
    pullRequests: names.includes("read_thread_pull_requests"),
  };
}

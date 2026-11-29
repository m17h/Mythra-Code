// Names of the project control tools on the mythra_agents bridge. The Rust
// catalog (src-tauri/src/agent_app_tools.rs) is the authority on what a
// registration exposes; this list only routes relayed calls.

export const APP_TOOLS = [
  "start_project_run",
  "stop_project_run",
  "read_project_run",
  "start_project_checks",
  "read_project_checks",
  "read_thread_worktree",
  "read_project_git_status",
] as const;

export type AppTool = (typeof APP_TOOLS)[number];

/** Tools that start or stop a process; Read-only registrations never have them. */
export const APP_ACTION_TOOLS: readonly AppTool[] = ["start_project_run", "stop_project_run", "start_project_checks"];

/** Starts that ask the user first in Ask mode. Stopping never needs approval. */
export const APP_START_TOOLS: readonly AppTool[] = ["start_project_run", "start_project_checks"];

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
}

export function appToolsPromptState(toolNames: readonly string[] | undefined): AppToolsPromptState {
  const names = toolNames ?? [];
  return {
    available: names.includes("read_project_run"),
    canAct: names.includes("start_project_run"),
  };
}

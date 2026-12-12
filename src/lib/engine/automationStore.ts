import type { ScheduledTask, ScheduleRunRecord } from "../../types";
import { rebasePersistedIntent } from "../persistedIntent";
import { deferUntilRemoteStateAdopted, loadStored, storeValue, subscribeRemoteStateAdoption } from "../storage";
import { compactWorkflowRun, normalizeWorkflows, type WorkflowDefinition, type WorkflowRunRecord } from "../workflows";
import type { SchedulerDeps } from "./scheduler";
import type { WorkflowEngineDeps } from "./workflowEngine";
import type { createWorkspaces } from "./workspaces";

interface AutomationData {
  scheduledTasks: ScheduledTask[];
  scheduleRuns: ScheduleRunRecord[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRunRecord[];
}

type Field = keyof AutomationData;
type Edit<T> = T | ((current: T) => T);
export type ScheduleInputs = Omit<SchedulerDeps, "schedules" | "projects" | "settings" | "chatWorkspace" | "updateSchedule" | "recordRun">;
export type WorkflowInputs = Omit<WorkflowEngineDeps, "workflows" | "projects" | "updateWorkflow" | "recordRun">;

/** Load once, before admitting work. A renderer can display a compacted
 * history but is never responsible for writing a live step or deadline. */
export function createAutomationStore(
  workspaces: ReturnType<typeof createWorkspaces>,
  restoreHistory: (rows: WorkflowRunRecord[]) => WorkflowRunRecord[],
) {
  let state: AutomationData = {
    scheduledTasks: loadStored("kiwi.scheduledTasks", []),
    scheduleRuns: loadStored("kiwi.scheduleRuns", []),
    workflows: normalizeWorkflows(loadStored("kiwi.workflows", [])),
    workflowRuns: restoreHistory(loadStored("kiwi.workflowRuns", [])),
  };
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };

  function writer<K extends Field>(field: K) {
    type Value = AutomationData[K];
    const key = `kiwi.${field}`;
    function set(change: Edit<Value>) {
      const current = state[field];
      if (deferUntilRemoteStateAdopted(key, () => set(typeof change === "function" ? change
        : rebasePersistedIntent(current, change, state[field]) as Value))) return;
      const next = typeof change === "function" ? change(current) : change;
      if (next === current) return;
      state = { ...state, [field]: next };
      storeValue(key, field === "workflowRuns" ? state.workflowRuns.map((run) => compactWorkflowRun(run)) : next);
      notify();
    }
    return set;
  }
  const setScheduledTasks = writer("scheduledTasks");
  const setScheduleRuns = writer("scheduleRuns");
  const setWorkflows = writer("workflows");
  const setWorkflowRuns = writer("workflowRuns");

  function scheduleInputs(inputs: ScheduleInputs): SchedulerDeps {
    return {
      ...inputs,
      get schedules() { return state.scheduledTasks; },
      get projects() { return workspaces.getProjects(); },
      get settings() { return workspaces.getSettings(); },
      get chatWorkspace() { return workspaces.getChatWorkspace(); },
      updateSchedule: (id, patch) => setScheduledTasks((rows) => rows.map((row) => row.id === id ? patch(row) : row)),
      recordRun: (run) => setScheduleRuns((rows) => [run, ...rows].slice(0, 100)),
    };
  }

  function workflowInputs(inputs: WorkflowInputs): WorkflowEngineDeps {
    return {
      ...inputs,
      get workflows() { return state.workflows; },
      get projects() { return workspaces.getProjects(); },
      updateWorkflow: (id, patch) => setWorkflows((rows) => rows.map((row) => row.id === id ? patch(row) : row)),
      recordRun: (run) => setWorkflowRuns((rows) => {
        const next = rows.some((row) => row.id === run.id)
          ? rows.map((row) => row.id === run.id ? run : row) : [run, ...rows];
        // Never evict the only record of a still-running workflow.
        return next.filter((row, index) => index < 100 || row.status === "running");
      }),
    };
  }

  return {
    start() {
      const stops = Object.keys(state).map((field) => subscribeRemoteStateAdoption(`kiwi.${field}`, (value) => {
        if (!Array.isArray(value)) return;
        state = { ...state, [field]: value };
        notify();
      }));
      return () => { for (const stop of stops) stop(); };
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    workflowsRef: { get current() { return state.workflows; } },
    scheduleInputs, workflowInputs, setScheduledTasks, setWorkflows,
  };
}

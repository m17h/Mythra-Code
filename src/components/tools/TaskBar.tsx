import type { ReactNode } from "react";
import { ExternalLink, Play, Plus, Settings2, Square, Workflow as WorkflowIcon, Zap } from "lucide-react";
import type { ProjectAction, ProjectRunCommand, SettingsSection } from "../../types";
import type { WorkflowDefinition, WorkflowRunRecord } from "../../lib/workflows";
import { EDIT_CHECKS_EVENT } from "../ChecksControl";
import { requestEditRunCommand } from "../ProjectRunControl";
import { AppActionMenu, type AppActionMenuItem } from "../AppActionMenu";

export const COMMAND_READ_ONLY_REASON = "Read only: commands run without permission to write in this project. Switch the thread to Ask to act or Full access first.";

/** A task the bar shows when it comes from somewhere else (another device's actions). */
export interface TaskChip {
  id: string;
  label: string;
  title?: string;
  running?: boolean;
  disabled?: boolean;
  icon?: "run" | "action" | "workflow";
  onRun: () => void;
  onStop?: () => void;
  /** Opens the thread a workflow run writes into. */
  onOpen?: () => void;
}

function Chip({ chip }: { chip: TaskChip }) {
  const Icon = chip.running ? Square : chip.icon === "workflow" ? WorkflowIcon : chip.icon === "action" ? Zap : Play;
  return <span className={`task-chip${chip.running ? " running" : ""}`}>
    <button
      type="button"
      className="task-chip-main"
      onClick={chip.running ? chip.onStop : chip.onRun}
      disabled={chip.running ? !chip.onStop : chip.disabled}
      title={chip.title}
      aria-label={chip.running ? `Stop ${chip.label}` : `Run ${chip.label}`}
    >
      {chip.running && <span className="task-chip-dot" aria-hidden="true" />}
      <Icon size={12} aria-hidden="true" fill={chip.running ? "currentColor" : "none"} />
      <span className="task-chip-label">{chip.label}</span>
    </button>
    {chip.onOpen && <button type="button" className="task-chip-open" onClick={chip.onOpen} aria-label={`Open ${chip.label} thread`} title="Open the workflow's thread"><ExternalLink size={12} aria-hidden="true" /></button>}
  </span>;
}

/**
 * Terminal › tasks (the former Actions tab): one row of chips for the run
 * command, checks, every quick action and every workflow, and a menu that
 * sets them up. With nothing set up it is one "Add a task" menu.
 */
export function TaskBar(props: {
  projectLabel: string;
  commandsReadOnly: boolean;
  projectRun?: ProjectRunCommand;
  projectRunRunning?: boolean;
  onProjectRun?: () => void;
  onProjectRunStop?: () => void;
  checksControl?: ReactNode;
  projectActions: ProjectAction[];
  onProjectAction?: (action: ProjectAction) => void;
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRunRecord[];
  onRunWorkflow?: (workflow: WorkflowDefinition) => void;
  onStopWorkflow?: (workflowId: string) => void;
  onOpenWorkflowRun?: (threadId: string) => void;
  onOpenSettings?: (section: SettingsSection, row?: string) => void;
  /** Chips supplied whole (another device's view). */
  extraChips?: TaskChip[];
  /** Hide the run and check command setup items (another device's view). */
  remote?: boolean;
}) {
  const readOnlyTitle = props.commandsReadOnly ? COMMAND_READ_ONLY_REASON : undefined;
  const chips: TaskChip[] = [];
  if (props.projectRun) {
    const label = props.projectRun.label || "Run";
    chips.push({
      id: "run",
      label,
      icon: "run",
      running: props.projectRunRunning,
      disabled: !props.onProjectRun || props.commandsReadOnly,
      title: readOnlyTitle ?? `${props.projectRunRunning ? "Stop" : "Run"} ${props.projectRun.command} in ${props.projectLabel}`,
      onRun: () => props.onProjectRun?.(),
      onStop: props.onProjectRunStop,
    });
  }
  for (const action of props.projectActions) {
    chips.push({
      id: `action-${action.id}`,
      label: action.name,
      icon: "action",
      disabled: !props.onProjectAction,
      title: readOnlyTitle ?? `${action.command} · runs in ${props.projectLabel}`,
      onRun: () => props.onProjectAction?.(action),
    });
  }
  for (const workflow of props.workflows) {
    const latest = props.workflowRuns.find((run) => run.workflowId === workflow.id);
    const running = latest?.status === "running";
    chips.push({
      id: `workflow-${workflow.id}`,
      label: running ? `${workflow.name} · step ${latest.currentStep} of ${latest.stepCount}` : workflow.name,
      icon: "workflow",
      running,
      disabled: !props.onRunWorkflow,
      title: `${workflow.steps.length} step${workflow.steps.length === 1 ? "" : "s"} · ${running ? "running" : latest?.status ?? "ready"}`,
      onRun: () => props.onRunWorkflow?.(workflow),
      onStop: props.onStopWorkflow ? () => props.onStopWorkflow!(workflow.id) : undefined,
      onOpen: latest?.threadId && props.onOpenWorkflowRun ? () => props.onOpenWorkflowRun!(latest.threadId!) : undefined,
    });
  }
  chips.push(...(props.extraChips ?? []));
  const settings = props.onOpenSettings;
  const menu: AppActionMenuItem[] = [
    ...(!props.remote ? [{ id: "run", label: props.projectRun ? "Edit run command…" : "Set up a run command…", icon: <Play size={14} aria-hidden="true" />, onSelect: requestEditRunCommand }] : []),
    ...(!props.remote && props.checksControl ? [{ id: "checks", label: "Check command…", icon: <Settings2 size={14} aria-hidden="true" />, onSelect: () => window.dispatchEvent(new CustomEvent(EDIT_CHECKS_EVENT)) }] : []),
    ...(settings ? [
      { id: "actions", label: "Add a quick action…", description: "In Settings › Automations", icon: <Zap size={14} aria-hidden="true" />, separatorBefore: !props.remote, onSelect: () => settings("workflows", "workflows.quick-actions") },
      { id: "workflows", label: "Manage workflows…", description: "In Settings › Automations", icon: <WorkflowIcon size={14} aria-hidden="true" />, onSelect: () => settings("workflows", "workflows.agent-workflows") },
    ] : []),
  ];
  const empty = chips.length === 0 && !props.checksControl;
  return <div className="task-bar" role="group" aria-label="Tasks" data-studio-section="tasks">
    <div className="task-bar-chips">
      {chips.slice(0, props.projectRun ? 1 : 0).map((chip) => <Chip key={chip.id} chip={chip} />)}
      {props.checksControl && <span className="task-bar-checks studio-actions">{props.checksControl}</span>}
      {chips.slice(props.projectRun ? 1 : 0).map((chip) => <Chip key={chip.id} chip={chip} />)}
    </div>
    {menu.length > 0 && <AppActionMenu
      className="task-bar-menu"
      compact={!empty}
      icon={empty ? <Plus size={12} aria-hidden="true" /> : undefined}
      label={empty ? "Add a task" : "Set up tasks"}
      ariaLabel="Set up tasks"
      triggerTitle="Set up the run command, checks, quick actions and workflows"
      items={menu}
      align="end"
    />}
  </div>;
}

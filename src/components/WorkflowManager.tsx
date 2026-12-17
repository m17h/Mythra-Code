import "./WorkflowManager.css";
import { automationFolderChanged } from "../lib/schedules";
import { useMemo, useRef, useState } from "react";
import { EmptyState, SettingInfo, Switch } from "./SettingsBits";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  CircleStop,
  Clock3,
  Eye,
  Download,
  Upload,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  TerminalSquare,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { downloadDir, join } from "@tauri-apps/api/path";
import { friendlyError } from "../lib/errors";
import { exportTextFile } from "../lib/codex";
import { exportWorkflowRecipe, importWorkflowRecipe, MAX_RECIPE_BYTES } from "../lib/workflowRecipes";
import { useModalFocus } from "../hooks/useModalFocus";
import { confirmDialog } from "../lib/confirmDialog";
import { scheduleRunSnapshot } from "../lib/turnConfig";
import {
  nextWorkflowRunAt,
  validateWorkflow,
  workflowStepCondition,
  workflowStepRetries,
  workflowTriggerLabel,
  type WorkflowDefinition,
  type WorkflowRunRecord,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../lib/workflows";
import type { LocalSkill } from "../lib/skills";
import type { AppSettings, Project } from "../types";
import { WorkflowRunDialog } from "./WorkflowRunDialog";
import { ScheduledTasksSettings, type ScheduleViewProps } from "./ScheduledTasksSettings";
import { AppSelectMenu, type AppSelectOption } from "./AppSelectMenu";

const TRIGGER_OPTIONS: AppSelectOption[] = [
  { value: "manual", label: "Manual" },
  { value: "interval", label: "Interval" },
  { value: "app-start", label: "When Mythra Code starts" },
];

const CONDITION_OPTIONS: AppSelectOption[] = [
  { value: "always", label: "Always" },
  { value: "previous-succeeded", label: "Previous step succeeded" },
  { value: "previous-failed", label: "Previous step failed" },
  { value: "variable-equals", label: "Variable equals value" },
];

function newWorkflow(settings: AppSettings, projectId: string): WorkflowDefinition {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    name: "",
    description: "",
    projectId,
    enabled: true,
    trigger: { type: "manual" },
    steps: [{
      id: crypto.randomUUID(),
      type: "agent",
      name: "Agent task",
      prompt: "",
      continueOnError: false,
      condition: { type: "always" },
      retryCount: 0,
      retryDelaySeconds: 0,
    }],
    skillNames: [],
    variables: [],
    run: scheduleRunSnapshot(settings),
    createdAt: now,
    updatedAt: now,
  };
}

function newStep(type: WorkflowStep["type"]): WorkflowStep {
  return type === "agent"
    ? { id: crypto.randomUUID(), type, name: "Agent task", prompt: "", continueOnError: false, condition: { type: "always" }, retryCount: 0, retryDelaySeconds: 0 }
    : { id: crypto.randomUUID(), type, name: "Run command", command: "", continueOnError: false, condition: { type: "always" }, retryCount: 0, retryDelaySeconds: 0 };
}

function triggerFor(type: WorkflowTrigger["type"]): WorkflowTrigger {
  return type === "interval"
    ? { type, intervalMinutes: 60 }
    : { type };
}

function runStatusLabel(run: WorkflowRunRecord): string {
  if (run.status === "running") return `Step ${Math.max(1, run.currentStep)} of ${run.stepCount}`;
  if (run.status === "completed") return "Completed";
  if (run.status === "interrupted") return "Stopped";
  return run.error || "Failed";
}

export function WorkflowManager({
  scheduleView,
  workflows,
  runs,
  projects,
  skills,
  settings,
  onWorkflows,
  onRun,
  onStop,
  onOpenRun,
}: {
  scheduleView?: ScheduleViewProps;
  workflows: WorkflowDefinition[];
  runs: WorkflowRunRecord[];
  projects: Project[];
  skills: LocalSkill[];
  settings: AppSettings;
  onWorkflows: (update: (current: WorkflowDefinition[]) => WorkflowDefinition[]) => void;
  onRun: (workflowId: string, variables?: Record<string, string>, projectId?: string) => Promise<void> | void;
  onStop: (workflowId: string) => Promise<boolean> | boolean;
  onOpenRun?: (threadId: string) => void;
}) {
  const [draft, setDraft] = useState<WorkflowDefinition | null>(null);
  const editingId = useRef<string | null>(null);
  const [draftError, setDraftError] = useState("");
  // Raw interval text while the field is being edited: clamping per keystroke
  // makes normal values like 45 untypeable (the leading "4" snaps to 5).
  const [intervalText, setIntervalText] = useState<string | null>(null);
  const [pendingRun, setPendingRun] = useState<WorkflowDefinition | null>(null);
  const [transferStatus, setTransferStatus] = useState("");
  const importInputRef = useRef<HTMLInputElement>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const runInspectorRef = useRef<HTMLDivElement>(null);
  const latestRuns = useMemo(() => {
    const latest = new Map<string, WorkflowRunRecord>();
    for (const run of runs) {
      if (!latest.has(run.workflowId)) latest.set(run.workflowId, run);
    }
    return latest;
  }, [runs]);
  const selectedRun = selectedRunId ? runs.find((run) => run.id === selectedRunId) ?? null : null;

  useModalFocus(runInspectorRef, Boolean(selectedRun), { onEscape: () => setSelectedRunId(null) });

  const prepareRun = (workflow: WorkflowDefinition) => setPendingRun(workflow);
  const draftFolder = draft && draft.trigger.type !== "manual" ? projects.find((project) => project.id === draft.projectId)?.path : undefined;
  const setWorkflowEnabled = (id: string, enabled: boolean) => {
    const now = Date.now();
    onWorkflows((current) => current.map((item) => item.id === id && item.enabled !== enabled ? {
      ...item,
      enabled,
      savedProjectPath: enabled && item.trigger.type !== "manual" && item.savedProjectPath === undefined
        ? projects.find((project) => project.id === item.projectId)?.path : item.savedProjectPath,
      nextRunAt: enabled ? nextWorkflowRunAt(item.trigger, now) : item.nextRunAt,
      updatedAt: now,
    } : item));
  };

  // The two tabs edit the same recipes. An automatic run can finish while the
  // editor is open, so write only the fields the editor actually owns.
  const beginEditing = (workflow?: WorkflowDefinition) => {
    try {
      const next = workflow ? structuredClone(workflow) : newWorkflow(settings, "");
      if (!workflow && scheduleView) next.trigger = triggerFor("interval");
      editingId.current = workflow?.id ?? null;
      setDraft(next);
      setIntervalText(null);
      setDraftError("");
      setTransferStatus("");
    } catch (reason) { setTransferStatus(friendlyError(reason)); }
  };

  const saveDraft = () => {
    if (!draft) return;
    const validationError = validateWorkflow(draft);
    if (validationError) {
      setDraftError(validationError);
      return;
    }
    if (draft.trigger.type !== "manual" && !draftFolder?.trim()) {
      setDraftError("Choose an available project for automatic runs.");
      return;
    }
    const now = Date.now();
    const next = {
      ...draft,
      savedProjectPath: draftFolder,
      name: draft.name.trim(),
      description: draft.description.trim(),
      steps: draft.steps.map((step) => ({
        ...step,
        name: step.name.trim(),
        ...(step.type === "agent" ? { prompt: step.prompt.trim() } : { command: step.command.trim() }),
      })),
      nextRunAt: nextWorkflowRunAt(draft.trigger, now),
      updatedAt: now,
    };
    const editing = editingId.current === next.id;
    if (editing && !workflows.some((workflow) => workflow.id === next.id)) {
      setDraftError("This workflow was deleted. Close the editor to start a new workflow.");
      return;
    }
    onWorkflows((current) => !editing ? [next, ...current] : current.map((item) => {
      if (item.id !== next.id) return item;
      const keepTime = item.trigger.type === "interval" && next.trigger.type === "interval"
        && item.trigger.intervalMinutes === next.trigger.intervalMinutes && item.projectId === next.projectId;
      return {
        ...item, name: next.name, description: next.description, projectId: next.projectId, savedProjectPath: next.savedProjectPath,
        trigger: next.trigger, steps: next.steps, variables: next.variables, skillNames: next.skillNames,
        run: next.run, nextRunAt: keepTime ? item.nextRunAt : next.nextRunAt, updatedAt: now,
      };
    }));
    setDraft(null);
    setDraftError("");
    setTransferStatus(scheduleView && next.trigger.type === "manual"
      ? `“${next.name}” is now manual. You can run it from the Library.` : "");
  };

  const updateStep = (stepId: string, patch: Partial<WorkflowStep>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      steps: draft.steps.map((step) => step.id === stepId
        ? ({ ...step, ...patch } as WorkflowStep)
        : step),
    });
  };

  const moveStep = (index: number, direction: -1 | 1) => {
    if (!draft) return;
    const target = index + direction;
    if (target < 0 || target >= draft.steps.length) return;
    const steps = [...draft.steps];
    [steps[index], steps[target]] = [steps[target], steps[index]];
    setDraft({ ...draft, steps });
  };

  return (
    <section className="set-group workflow-manager">
      {transferStatus && <p role="status">{transferStatus}</p>}
      {scheduleView ? <ScheduledTasksSettings
        {...scheduleView}
        settings={settings}
        projects={projects}
        workflows={workflows}
        workflowRuns={runs}
        editingWorkflow={Boolean(draft)}
        onEditWorkflow={beginEditing}
        onWorkflowEnabled={setWorkflowEnabled}
        onStopWorkflow={onStop}
        onInspectRun={setSelectedRunId}
        onWorkflows={onWorkflows}
        onOpenRun={onOpenRun}
      /> : <>
      {/* The action sits beside the heading, never inside it: a heading named
          "Agent workflows New workflow" is no heading at all to a screen reader. */}
      <div className="set-group-head">
        <h4>Agent workflows</h4>
        {/* M11 (round 6): with no workflows, "New workflow" lives in the
            empty card as its one next step; the header keeps Import. */}
        {(workflows.length > 0 || draft) && <button
          className="secondary-button compact"
          onClick={() => beginEditing()}
          disabled={Boolean(draft)}
        >
          <Plus size={12} /> New workflow
        </button>}
        <button className="secondary-button compact" disabled={Boolean(draft)} onClick={() => importInputRef.current?.click()}><Upload size={12} /> Import workflow</button>
        <input ref={importInputRef} type="file" accept=".json" hidden aria-label="Import a workflow file" onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          try {
            if (file.size > MAX_RECIPE_BYTES) throw new Error("Recipe files must be smaller than 256 KB.");
            setDraft(importWorkflowRecipe(await file.text(), scheduleRunSnapshot(settings)));
            editingId.current = null;
            setIntervalText(null);
            setDraftError("");
            setTransferStatus("Recipe imported for review. Check its steps and inputs, then save. Your current model and permissions are used.");
          } catch (error) { setTransferStatus(friendlyError(error)); }
        }} />
      </div>
      <p>Ordered agent prompts and commands, reusable in any project. <SettingInfo label="How workflows run">Automatic runs use the saved default project. Workflows keep their saved provider and model, including Claude Code and Cursor. Every agent step appears as a user message in its project thread, so commands, selected skills, model settings and permissions stay visible. Use current settings to refresh a workflow&rsquo;s saved run settings.</SettingInfo></p>

      {!workflows.length && !draft && (
        <EmptyState icon={Workflow} title="No workflows yet"
          detail={projects.length ? "Ordered steps you can rerun in any project. Start one here, or import a file." : "You can create or import workflows now, and run them once a project exists."}
          action={<button className="secondary-button compact" onClick={() => beginEditing()}><Plus size={12} /> New workflow</button>} />
      )}

      {workflows.length > 0 && (
        <div className="workflow-list">
          {workflows.map((workflow) => {
            const project = projects.find((item) => item.id === workflow.projectId);
            const folderChanged = workflow.trigger.type !== "manual" && project && automationFolderChanged(workflow.savedProjectPath, project.path);
            const latest = latestRuns.get(workflow.id);
            const running = latest?.status === "running";
            return (
              <article key={workflow.id} className={`workflow-card ${workflow.enabled ? "" : "disabled"}`}>
                <div className="workflow-card-main">
                  <Switch
                    checked={workflow.enabled}
                    disabled={!workflow.enabled && workflow.trigger.type !== "manual" && (!project || Boolean(folderChanged))}
                    label={`${workflow.name} enabled`}
                    onChange={(enabled) => setWorkflowEnabled(workflow.id, enabled)}
                  />
                  <span className="workflow-card-icon"><Workflow size={14} /></span>
                  <span className="workflow-card-copy">
                    <strong>{workflow.name}</strong>
                    <small>{project?.name ?? (workflow.trigger.type !== "manual" ? "Missing project" : "Choose a project when running")} · {workflowTriggerLabel(workflow.trigger)} · {workflow.steps.length} step{workflow.steps.length === 1 ? "" : "s"}</small>
                    {folderChanged && <small>Project folder changed. Edit this workflow to review the new location.</small>}
                    {workflow.description && <em>{workflow.description}</em>}
                  </span>
                  {latest && <span className={`workflow-run-chip ${latest.status}`}>{runStatusLabel(latest)}</span>}
                </div>
                <div className="workflow-card-actions">
                  {running
                    ? <button className="danger-action" onClick={() => void onStop(workflow.id)}><CircleStop size={12} /> Stop</button>
                    : <button onClick={() => prepareRun(workflow)} disabled={!projects.length}><Play size={12} /> Run</button>}
                  <button onClick={() => beginEditing(workflow)} disabled={Boolean(draft)}><Pencil size={12} /> Edit</button>
                  <button aria-label={`Export ${workflow.name}`} onClick={async () => {
                    try {
                      const contents = exportWorkflowRecipe(workflow);
                      const defaultPath = await join(await downloadDir(), `${workflow.name.replace(/[^a-z0-9-]/gi, "-").slice(0, 60) || "workflow"}.mythra-workflow.json`);
                      const path = await save({ title: "Export workflow", defaultPath, filters: [{ name: "Workflow file", extensions: ["json"] }] });
                      if (!path) return;
                      await exportTextFile(path, contents);
                      setTransferStatus("Recipe exported. Steps and input values are included; project bindings, model settings, schedules, and run history are not.");
                    } catch (error) { setTransferStatus(friendlyError(error).replace(/Diagnostics/g, "Workflows")); }
                  }}><Download size={12} /> Export</button>
                  {latest && <button onClick={() => setSelectedRunId(latest.id)}><Eye size={12} /> Details</button>}
                  {workflow.lastThreadId && onOpenRun && <button onClick={() => onOpenRun(workflow.lastThreadId!)}><MessageSquare size={12} /> Last thread</button>}
                  <button
                    className="danger-action"
                    disabled={draft?.id === workflow.id}
                    aria-label={`Delete ${workflow.name}`}
                    onClick={async () => {
                      if (await confirmDialog(`Delete the workflow “${workflow.name}”? Its existing threads stay available.`, { confirmLabel: "Delete workflow", tone: "danger" })) {
                        onWorkflows((current) => current.filter((item) => item.id !== workflow.id));
                      }
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      </>}
      {draft && (
        <div className="workflow-editor">
          <div className="workflow-editor-header">
            <span><Workflow size={16} /><strong>{workflows.some((item) => item.id === draft.id) ? "Edit workflow" : "Create workflow"}</strong></span>
            <button className="icon-button" onClick={() => { setDraft(null); setDraftError(""); }} aria-label="Close workflow editor"><X size={14} /></button>
          </div>

          <div className="workflow-editor-grid">
            <label><span>Name</span><input autoFocus value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value.trimStart() })} placeholder="Release readiness" /></label>
            <div className="workflow-select-field"><span>Default project</span><AppSelectMenu ariaLabel="Project" value={draft.projectId} options={[{ value: "", label: "Choose when running" }, ...projects.map((project) => ({ value: project.id, label: project.name, detail: project.path }))]} placeholder="Choose project…" portal onChange={(projectId) => setDraft({ ...draft, projectId })} /></div>
            {draftFolder && automationFolderChanged(draft.savedProjectPath, draftFolder) &&
              <p className="wide" role="alert" style={{ overflowWrap: "anywhere" }}>Saving will use {draftFolder} for automatic runs.</p>}
            <label className="wide"><span>Description</span><input value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} placeholder="What this workflow accomplishes" /></label>
            <div className="workflow-select-field"><span>Trigger</span><AppSelectMenu ariaLabel="Trigger" value={draft.trigger.type} options={TRIGGER_OPTIONS} portal onChange={(type) => {
              const trigger = triggerFor(type as WorkflowTrigger["type"]);
              setIntervalText(null);
              setDraft({ ...draft, trigger, nextRunAt: nextWorkflowRunAt(trigger) });
            }} /></div>
            {draft.trigger.type === "interval" && <label><span>Every (minutes)</span><input type="number" min={5} value={intervalText ?? String(draft.trigger.intervalMinutes)} onChange={(event) => setIntervalText(event.target.value)} onBlur={(event) => {
              const trigger: WorkflowTrigger = { type: "interval", intervalMinutes: Math.max(5, Number(event.target.value) || 5) };
              setIntervalText(null);
              setDraft({ ...draft, trigger, nextRunAt: nextWorkflowRunAt(trigger) });
            }} /></label>}
          </div>

          {draft.trigger.type !== "manual" && <p>Automatic runs use the default project and the settings below. Select Manual to keep this workflow in the Library without a schedule.</p>}
          <div className="workflow-runtime-summary">
            <span><Bot size={12} /> {draft.run.provider === "openai" ? "OpenAI" : draft.run.provider === "claude" ? "Claude" : draft.run.provider === "cursor" ? "Cursor" : draft.run.provider === "lmstudio" ? "LM Studio" : draft.run.provider === "openai_custom" ? "Experiential Labs" : "OpenRouter"} · {draft.run.model || (draft.run.provider === "openai_custom" ? "No model chosen" : "Default model")}</span>
            <span>{draft.run.reasoningEffort}{draft.run.ultra ? " + Ultra" : ""}</span>
            <span>{draft.run.permission}</span>
            <button onClick={() => setDraft({ ...draft, run: scheduleRunSnapshot(settings) })}><RotateCcw size={12} /> Use current settings</button>
          </div>

          {skills.length > 0 && (
            <div className="workflow-skills">
              <span>Skills available to agent steps</span>
              <div>{skills.filter((skill) => skill.enabled !== false).map((skill) => <label key={skill.path}><input type="checkbox" checked={draft.skillNames.includes(skill.name)} onChange={() => setDraft({ ...draft, skillNames: draft.skillNames.includes(skill.name) ? draft.skillNames.filter((name) => name !== skill.name) : [...draft.skillNames, skill.name] })} /><code>@{skill.name}</code></label>)}</div>
            </div>
          )}

          <div className="workflow-variables">
            <div className="workflow-steps-heading">
              <span><strong>Variables</strong><small>Use values in prompts and commands as <code>{"${variableName}"}</code>.</small></span>
              <button onClick={() => setDraft({
                ...draft,
                variables: [...(draft.variables ?? []), {
                  id: crypto.randomUUID(),
                  name: `variable${(draft.variables?.length ?? 0) + 1}`,
                  value: "",
                  promptOnRun: false,
                }],
              })}><Plus size={12} /> Variable</button>
            </div>
            {(draft.variables ?? []).map((variable) => (
              <div className="workflow-variable-row" key={variable.id}>
                <input
                  aria-label="Variable name"
                  value={variable.name}
                  onChange={(event) => setDraft({
                    ...draft,
                    variables: (draft.variables ?? []).map((item) => item.id === variable.id ? { ...item, name: event.target.value } : item),
                  })}
                  placeholder="branch"
                />
                <input
                  aria-label={`Default value for ${variable.name}`}
                  value={variable.value}
                  onChange={(event) => setDraft({
                    ...draft,
                    variables: (draft.variables ?? []).map((item) => item.id === variable.id ? { ...item, value: event.target.value } : item),
                  })}
                  placeholder="Default value"
                />
                <label className="workflow-variable-ask"><Switch checked={variable.promptOnRun} label={`Ask for ${variable.name || "this variable"} when run`} onChange={(promptOnRun) => setDraft({
                  ...draft,
                  variables: (draft.variables ?? []).map((item) => item.id === variable.id ? { ...item, promptOnRun } : item),
                })} /><span>Ask when run</span></label>
                <button className="danger-action" aria-label={`Delete variable ${variable.name}`} onClick={() => setDraft({
                  ...draft,
                  variables: (draft.variables ?? []).filter((item) => item.id !== variable.id),
                })}><Trash2 size={12} /></button>
              </div>
            ))}
            <small className="workflow-builtins">Built in: <code>{"${projectPath}"}</code>, <code>{"${projectName}"}</code>, <code>{"${workflowName}"}</code>, <code>{"${date}"}</code>, <code>{"${previousStepStatus}"}</code>, <code>{"${previousStepOutput}"}</code>, and <code>{"${previousExitCode}"}</code>.</small>
          </div>

          <div className="workflow-steps-heading">
            <span><strong>Recipe steps</strong><small>Steps run from top to bottom in the same project and thread.</small></span>
            <div><button onClick={() => setDraft({ ...draft, steps: [...draft.steps, newStep("agent")] })}><Bot size={12} /> Agent step</button><button onClick={() => setDraft({ ...draft, steps: [...draft.steps, newStep("command")] })}><TerminalSquare size={12} /> Command step</button></div>
          </div>

          <div className="workflow-steps">
            {draft.steps.map((step, index) => (
              <div key={step.id} className={`workflow-step ${step.type}`}>
                <div className="workflow-step-index">{index + 1}</div>
                <div className="workflow-step-body">
                  <div className="workflow-step-title">
                    <span>{step.type === "agent" ? <Bot size={12} /> : <TerminalSquare size={12} />}{step.type === "agent" ? "Agent prompt" : "Shell command"}</span>
                    <div>
                      <button onClick={() => moveStep(index, -1)} disabled={index === 0} aria-label={`Move ${step.name} up`}><ArrowUp size={12} /></button>
                      <button onClick={() => moveStep(index, 1)} disabled={index === draft.steps.length - 1} aria-label={`Move ${step.name} down`}><ArrowDown size={12} /></button>
                      <button className="danger-action" onClick={() => setDraft({ ...draft, steps: draft.steps.filter((item) => item.id !== step.id) })} aria-label={`Delete ${step.name}`}><Trash2 size={12} /></button>
                    </div>
                  </div>
                  <input aria-label={`Step ${index + 1} name`} value={step.name} onChange={(event) => updateStep(step.id, { name: event.target.value })} placeholder="Step name" />
                  {step.type === "agent"
                    ? <textarea aria-label={`Step ${index + 1} agent instructions`} value={step.prompt} onChange={(event) => updateStep(step.id, { prompt: event.target.value })} rows={4} placeholder="Tell the agent exactly what to accomplish and how to verify it." />
                    : <textarea aria-label={`Step ${index + 1} command`} value={step.command} onChange={(event) => updateStep(step.id, { command: event.target.value })} rows={2} className="monospace" placeholder="npm test" />}
                  <div className="workflow-step-behavior">
                    <div className="workflow-select-field"><span>Run when</span><AppSelectMenu ariaLabel={`Run when for ${step.name}`} value={workflowStepCondition(step).type} options={CONDITION_OPTIONS} portal onChange={(type) => {
                      updateStep(step.id, {
                        condition: type === "variable-equals"
                          ? { type, variable: draft.variables?.[0]?.name ?? "", value: "" }
                          : { type } as WorkflowStep["condition"],
                      });
                    }} /></div>
                    {workflowStepCondition(step).type === "variable-equals" && <>
                      <label><span>Variable</span><input value={(workflowStepCondition(step) as { type: "variable-equals"; variable: string }).variable} onChange={(event) => updateStep(step.id, { condition: { ...(workflowStepCondition(step) as { type: "variable-equals"; variable: string; value: string }), variable: event.target.value } })} placeholder="branch" /></label>
                      <label><span>Equals</span><input value={(workflowStepCondition(step) as { type: "variable-equals"; value: string }).value} onChange={(event) => updateStep(step.id, { condition: { ...(workflowStepCondition(step) as { type: "variable-equals"; variable: string; value: string }), value: event.target.value } })} placeholder="main" /></label>
                    </>}
                    <label><span>Retries</span><input type="number" min={0} max={5} value={workflowStepRetries(step).count} onChange={(event) => updateStep(step.id, { retryCount: Math.min(5, Math.max(0, Number(event.target.value) || 0)) })} /></label>
                    <label><span>Delay (sec)</span><input type="number" min={0} max={300} value={workflowStepRetries(step).delaySeconds} onChange={(event) => updateStep(step.id, { retryDelaySeconds: Math.min(300, Math.max(0, Number(event.target.value) || 0)) })} /></label>
                  </div>
                  <label className="workflow-continue"><Switch checked={step.continueOnError} label={`Continue if step ${index + 1} fails`} onChange={(continueOnError) => updateStep(step.id, { continueOnError })} /><span>Continue if this step fails</span></label>
                </div>
              </div>
            ))}
          </div>

          {draftError && <div className="manager-status error">{draftError}</div>}
          <div className="workflow-editor-actions"><button className="secondary-button" onClick={() => { setDraft(null); setDraftError(""); }}>Cancel</button><button className="primary-button" onClick={saveDraft}><Check size={12} /> Save workflow</button></div>
        </div>
      )}

      {pendingRun && <WorkflowRunDialog workflow={pendingRun} projects={projects} onClose={() => setPendingRun(null)} onRun={(id, variables, projectId) => {
        setPendingRun(null);
        void onRun(id, variables, projectId);
      }} />}

      {selectedRun && (
        <div className="workflow-run-inspector" ref={runInspectorRef} role="dialog" aria-label={`Run details for ${selectedRun.workflowName}`}>
          <div className="workflow-editor-header">
            <span><Clock3 size={16} /><strong>Run details · {selectedRun.workflowName}</strong></span>
            <button className="icon-button" onClick={() => setSelectedRunId(null)} aria-label="Close run details"><X size={14} /></button>
          </div>
          <div className="workflow-run-summary">
            <span className={`workflow-run-chip ${selectedRun.status}`}>{runStatusLabel(selectedRun)}</span>
            <span>{new Date(selectedRun.startedAt).toLocaleString()}</span>
            <span>{selectedRun.finishedAt ? `${Math.max(0, Math.round((selectedRun.finishedAt - selectedRun.startedAt) / 1_000))} sec` : "Running now"}</span>
            <span>{selectedRun.source}</span>
          </div>
          {selectedRun.error && <div className="manager-status error">{selectedRun.error}</div>}
          <div className="workflow-run-steps">
            {(selectedRun.steps ?? []).map((step, index) => (
              <div key={step.stepId} className={`workflow-run-step ${step.status}`}>
                <span>{index + 1}</span>
                <div><strong>{step.name}</strong><small>{step.type} · {step.status} · {step.attempts} attempt{step.attempts === 1 ? "" : "s"}</small>{step.error && <em>{step.error}</em>}{step.output && <pre>{step.output}</pre>}</div>
              </div>
            ))}
          </div>
          <div className="workflow-editor-actions">
            {selectedRun.threadId && onOpenRun && <button className="secondary-button" onClick={() => onOpenRun(selectedRun.threadId!)}><MessageSquare size={12} /> Open thread</button>}
            {selectedRun.status === "running" && <button className="danger-action" onClick={() => void onStop(selectedRun.workflowId)}><CircleStop size={12} /> Stop workflow</button>}
          </div>
        </div>
      )}

      {!scheduleView && runs.length > 0 && (
        <details className="scheduled-task-history">
          <summary className="set-disclosure">Workflow run history</summary>
          <div className="schedule-run-list workflow-run-list">
            {runs.slice(0, 12).map((run) => (
              <div key={run.id} className={run.status === "failed" ? "failed" : ""}>
                <span className={`status-orb ${run.status === "failed" ? "failed" : run.status === "running" ? "inProgress" : "ready"}`} />
                <span className="schedule-run-copy"><strong>{run.workflowName}</strong><small>{new Date(run.startedAt).toLocaleString()} · {run.source} · {runStatusLabel(run)}</small></span>
                <button onClick={() => setSelectedRunId(run.id)}><Eye size={12} /> Details</button>
                {run.threadId && onOpenRun && <button onClick={() => onOpenRun(run.threadId!)}><Play size={12} /> Open</button>}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

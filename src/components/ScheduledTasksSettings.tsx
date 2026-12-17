import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EmptyState, Switch } from "./SettingsBits";
import { createPortal } from "react-dom";
import { CalendarClock, Check, ChevronRight, CircleStop, Clock3, Eye, Info, MessageSquare, Pencil, Play, Plus, Trash2, Workflow, X } from "lucide-react";
import type { AppSettings, Project, Provider, ScheduledTask, ScheduleRunRecord, ScheduleRunSettings, ScheduleIntervalUnit, ScheduleThreadMode } from "../types";
import { automationFolderChanged, localScheduleTimeZone, nextScheduledRunAt, normalizedDailyTimes, scheduleTimingLabel, scheduleIntervalMinutes, scheduleIntervalParts } from "../lib/schedules";
import { scheduleRunSnapshot } from "../lib/turnConfig";
import { providerDisplayName } from "../lib/childAgents";
import { DEFAULT_OPENAI_MODEL } from "../lib/appConfig";
import { isClaudeDefaultModel } from "../lib/claude";
import { confirmDialog } from "../lib/confirmDialog";
import { friendlyError } from "../lib/errors";
import { workflowFromSchedule, workflowTriggerLabel, type WorkflowDefinition, type WorkflowRunRecord } from "../lib/workflows";
import { ProviderLogo } from "./BrandLogos";
import { AppSelectMenu, type AppSelectOption } from "./AppSelectMenu";
import type { ChildAgentModelCatalogs } from "./subAgentModelOptions";
import { containTab } from "../hooks/useModalFocus";
import "./ScheduledTasksSettings.css";

const PROVIDERS: Provider[] = ["openai", "openai_custom", "openrouter", "lmstudio"];
const CHATS = "__mythra_normal_chats__";
type ScheduleUpdate = ScheduledTask[] | ((current: ScheduledTask[]) => ScheduledTask[]);
type Catalogs = ChildAgentModelCatalogs;
interface TaskDraft {
  id?: string;
  name: string;
  prompt: string;
  projectId: string;
  savedProjectPath?: string;
  interval: string;
  unit: ScheduleIntervalUnit;
  scheduleMode: "interval" | "daily";
  dailyTimes: string[];
  threadMode: ScheduleThreadMode;
  enabled: boolean;
  initialEnabled?: boolean;
  run: ScheduleRunSettings;
}

function captureRun(settings: AppSettings, provider: Provider, catalogs?: Catalogs): ScheduleRunSettings {
  const model = provider === settings.provider ? settings.model
    : catalogs?.[provider]?.[0]?.id ?? (provider === "openai" ? DEFAULT_OPENAI_MODEL : "");
  return scheduleRunSnapshot({ ...settings, provider, model,
    // Provider-specific compaction/native options cannot follow a provider switch.
    autoCompactTokens: provider === settings.provider ? settings.autoCompactTokens : undefined,
    nativeSubagentOptions: provider === settings.provider ? settings.nativeSubagentOptions : undefined,
  });
}

function timeLabel(at: number | undefined): string {
  return at && Number.isFinite(at) && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toLocaleString() : "Not scheduled";
}

export interface ScheduleViewProps {
  visible: boolean;
  schedules: ScheduledTask[];
  modelCatalogs?: Catalogs;
  scheduleRuns: ScheduleRunRecord[];
  onSchedules: (value: ScheduleUpdate) => void;
  onDiscoverOpenRouterModels?: (query: string) => void;
}

function runTime(run: ScheduleRunRecord | WorkflowRunRecord) {
  return "at" in run ? run.at : run.startedAt;
}

function latestFirst(a: ScheduleRunRecord | WorkflowRunRecord, b: ScheduleRunRecord | WorkflowRunRecord) {
  return runTime(b) - runTime(a);
}

function nextFirst(a: ScheduledTask | WorkflowDefinition, b: ScheduledTask | WorkflowDefinition) {
  // Startup triggers have no time. Keep them after timed work, before disabled entries.
  return Number(b.enabled) - Number(a.enabled)
    || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity)
    || a.name.localeCompare(b.name);
}

export function ScheduledTasksSettings({
  visible, settings, schedules, projects, modelCatalogs, scheduleRuns, workflows, workflowRuns,
  onSchedules, onWorkflows, onDiscoverOpenRouterModels, onOpenRun, editingWorkflow,
  onEditWorkflow, onWorkflowEnabled, onStopWorkflow, onInspectRun,
}: ScheduleViewProps & {
  settings: AppSettings;
  projects: Project[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRunRecord[];
  onWorkflows: (update: (current: WorkflowDefinition[]) => WorkflowDefinition[]) => void;
  onOpenRun?: (threadId: string) => void;
  editingWorkflow: boolean;
  onEditWorkflow: (workflow?: WorkflowDefinition) => void;
  onWorkflowEnabled: (id: string, enabled: boolean) => void;
  onStopWorkflow: (id: string) => Promise<boolean> | boolean;
  onInspectRun: (id: string) => void;
}) {
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState("");
  const rootRef = useRef<HTMLElement>(null);
  const editorOpener = useRef<HTMLElement | null>(null);
  const latestSchedules = useRef(schedules);
  latestSchedules.current = schedules;
  useEffect(() => { if (!visible) setDraft(null); }, [visible]);
  const closeEditor = () => {
    setDraft(null);
    requestAnimationFrame(() => {
      const opener = editorOpener.current;
      if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
    });
  };
  const openEditor = (schedule?: ScheduledTask, opener?: HTMLElement) => {
    editorOpener.current = opener ?? null;
    setNotice("");
    setCopied("");
    try {
      const interval = schedule ? scheduleIntervalParts(schedule) : { value: 60, unit: "minutes" as const };
      setDraft({
        id: schedule?.id, name: schedule?.name ?? "", prompt: schedule?.prompt ?? "",
        projectId: schedule ? schedule.projectId ?? CHATS : CHATS,
        savedProjectPath: schedule?.savedProjectPath,
        interval: String(interval.value), unit: interval.unit, threadMode: schedule?.threadMode ?? "new",
        scheduleMode: schedule?.scheduleMode ?? "interval", dailyTimes: schedule?.dailyTimes?.length ? [...schedule.dailyTimes] : ["09:00"],
        enabled: schedule?.enabled ?? true,
        initialEnabled: schedule?.enabled,
        run: schedule?.run ?? captureRun(settings, PROVIDERS.includes(settings.provider) ? settings.provider : "openai", modelCatalogs),
      });
    } catch (reason) { setNotice(friendlyError(reason)); }
  };
  const save = (value: TaskDraft): string | null => {
    if (value.id && !latestSchedules.current.some((item) => item.id === value.id)) return "This schedule no longer exists. Close this window to create a new one.";
    const intervalValue = Number(value.interval);
    const intervalMinutes = scheduleIntervalMinutes(intervalValue, value.unit);
    const projectId = value.projectId === CHATS ? null : value.projectId;
    const savedProjectPath = projects.find((project) => project.id === projectId)?.path;
    if (projectId !== null && !savedProjectPath?.trim()) return "Choose an available project before saving.";
    const fields = { savedProjectPath, name: value.name.trim(), prompt: value.prompt.trim(), projectId, intervalValue, intervalUnit: value.unit, intervalMinutes, scheduleMode: value.scheduleMode, dailyTimes: value.scheduleMode === "daily" ? normalizedDailyTimes(value.dailyTimes) : undefined, dailyTimeZone: value.scheduleMode === "daily" ? localScheduleTimeZone() : undefined, threadMode: value.threadMode, enabled: value.enabled, run: value.run };
    const nextRunAt = nextScheduledRunAt(fields);
    const id = value.id ?? crypto.randomUUID();
    onSchedules((current) => value.id ? current.map((item) => {
      if (item.id !== id) return item;
      // A failed delivery can disable a schedule while its editor is open.
      // Changing the name or model must not silently restart automatic runs.
      const enabled = value.enabled === value.initialEnabled ? item.enabled : value.enabled;
      const targetChanged = item.projectId !== projectId || (savedProjectPath && automationFolderChanged(item.savedProjectPath, savedProjectPath)) || (item.run?.provider ?? settings.provider) !== value.run.provider;
      const timingChanged = (item.scheduleMode ?? "interval") !== value.scheduleMode
        || (value.scheduleMode === "daily" && item.dailyTimeZone !== fields.dailyTimeZone)
        || (value.scheduleMode === "daily" ? JSON.stringify(normalizedDailyTimes(item.dailyTimes)) !== JSON.stringify(fields.dailyTimes) : item.intervalMinutes !== intervalMinutes)
        || (!item.enabled && enabled) || targetChanged;
      // Keep the scheduler's latest history and delivery latch, even if it ran
      // while this form was open. A new target must not reuse the old thread.
      return { ...item, ...fields, enabled, nextRunAt: timingChanged ? nextRunAt : item.nextRunAt,
        ...(targetChanged ? { lastThreadId: undefined } : {}) };
    }) : [...current, { id, ...fields, nextRunAt }]);
    return null;
  };
  // Read both schedulers without copying recipes into the prompt store. In
  // particular, every change must target the full collection, never this view.
  const items = [...schedules, ...workflows.filter((item) => item.trigger.type !== "manual")].sort(nextFirst);
  const enabled = items.filter((item) => item.enabled).length;
  const recent = [...scheduleRuns, ...workflowRuns.filter((run) => run.source !== "manual")].sort(latestFirst);
  const activeWorkflows = new Map(workflowRuns.filter((run) => run.status === "running").map((run) => [run.workflowId, run]));
  return <section className="set-group scheduled-tasks-settings" ref={rootRef} data-settings-row="scheduled-tasks.scheduled-tasks">
    <div className="set-group-head">
      <h4>Schedules</h4>
      <span className="set-group-note scheduled-task-count">{items.length > 0 && `${enabled} enabled · ${items.length - enabled} disabled`}</span>
      <button type="button" className="secondary-button compact" onClick={(event) => openEditor(undefined, event.currentTarget)}>
        <Plus size={12} />New prompt
      </button>
      <button type="button" className="secondary-button compact" disabled={editingWorkflow} onClick={() => onEditWorkflow()}>
        <Plus size={12} />New workflow
      </button>
    </div>
    <p>Automatic runs need Mythra Code open. Disabling a schedule leaves any current run in progress.</p>
    {notice && <p className="scheduled-task-error" role="alert">{notice}</p>}
    {copied && <p role="status">{copied}</p>}
    {items.length ? <div className="scheduled-task-list">{items.map((schedule) => {
      const workflow = "trigger" in schedule;
      const provider = schedule.run?.provider ?? settings.provider;
      const project = projects.find((item) => item.id === schedule.projectId);
      const missingProject = schedule.projectId !== null && !project;
      const folderChanged = project && automationFolderChanged(schedule.savedProjectPath, project.path);
      const running = workflow ? activeWorkflows.get(schedule.id) : undefined;
      const timing = workflow ? workflowTriggerLabel(schedule.trigger) : scheduleTimingLabel(schedule);
      const description = workflow ? schedule.description : schedule.prompt;
      const kind = workflow ? "Workflow" : "Prompt";
      const label = `${kind} · ${schedule.name}`;
      const threadId = running?.threadId ?? schedule.unconfirmedThreadId ?? schedule.lastThreadId;
      return <article className="scheduled-task-card" key={`${kind}:${schedule.id}`}>
        <div className="scheduled-task-heading">
          <strong>{workflow ? <Workflow size={14} /> : <MessageSquare size={14} />}{label}</strong>
          <label className="scheduled-task-switch">
            <Switch checked={schedule.enabled} label={`${label} enabled`} disabled={Boolean(missingProject || folderChanged) && !schedule.enabled} onChange={(enabled) => {
              if (workflow) onWorkflowEnabled(schedule.id, enabled);
              else onSchedules((current) => current.map((item) => item.id === schedule.id && item.enabled !== enabled ? {
                ...item, enabled,
                savedProjectPath: enabled && item.savedProjectPath === undefined ? projects.find((p) => p.id === item.projectId)?.path : item.savedProjectPath,
                nextRunAt: enabled ? nextScheduledRunAt(item) : item.nextRunAt,
              } : item));
            }} />
            <span>{schedule.enabled ? "Enabled" : "Disabled"}</span>
          </label>
        </div>
        {description && <p className="scheduled-task-description">{description}</p>}
        <div className="scheduled-task-details">
          <span><CalendarClock size={14} />{timing}</span>
          <span>{schedule.projectId === null ? "Chats" : project?.name ?? "Missing project"}</span>
          {(!workflow || schedule.steps.some((step) => step.type === "agent")) && <span>
            <ProviderLogo provider={provider} size={13} />{providerDisplayName(provider)} · {schedule.run?.model || (schedule.run ? "Default model" : settings.model || "Default model")}
          </span>}
          <span>{workflow ? `${schedule.steps.length} step${schedule.steps.length === 1 ? "" : "s"}` : schedule.threadMode === "reuse" ? "Continue the same thread" : "New thread each time"}</span>
        </div>
        {folderChanged && <p className="scheduled-task-error"><Info size={14} />Project folder changed. Edit this schedule to review the new location.</p>}
        {missingProject && <p className="scheduled-task-error"><Info size={14} />Choose an available project before enabling this schedule.</p>}
        {schedule.unconfirmedThreadId ? <p className="scheduled-task-timing"><Clock3 size={14} />Waiting for confirmation of the previous run</p>
          : running ? <p className="scheduled-task-timing"><Clock3 size={14} />{running.source === "manual" ? "Manual run in progress" : "Running now"}</p>
          : !missingProject && schedule.enabled && !(workflow && schedule.trigger.type === "app-start") &&
            <p className="scheduled-task-timing"><Clock3 size={14} />{schedule.nextRunAt ? `Next run ${timeLabel(schedule.nextRunAt)}` : "Waiting for the scheduler"}</p>}
        <div className="scheduled-task-actions">
          <span className="scheduled-task-count">{schedule.lastRunAt && !workflow ? `Last started ${timeLabel(schedule.lastRunAt)}` : ""}</span>
          {threadId && onOpenRun && <button type="button" className="secondary-button" onClick={() => onOpenRun(threadId)}>
            <MessageSquare size={12} />{running?.threadId || schedule.unconfirmedThreadId ? "Open thread" : "Last thread"}
          </button>}
          {running && <button type="button" className="secondary-button danger-action" onClick={() => void onStopWorkflow(schedule.id)}>
            <CircleStop size={12} />Stop
          </button>}
          <button type="button" className="secondary-button" disabled={workflow && editingWorkflow} onClick={(event) => {
            if (workflow) onEditWorkflow(schedule);
            else openEditor(schedule, event.currentTarget);
          }} aria-label={`Edit ${label}`}><Pencil size={12} />Edit</button>
          {!workflow && <>
            <button type="button" className="icon-button" disabled={!schedule.projectId || missingProject || schedule.scheduleMode === "daily"}
              aria-label={`Copy ${schedule.name} to a disabled workflow`}
              title={schedule.scheduleMode === "daily" ? "Daily times are available for prompts only" : !schedule.projectId ? "Choose a project to create a workflow" : "Copy to a disabled workflow"}
              onClick={() => {
                try {
                  const copy = workflowFromSchedule(schedule, schedule.run ?? scheduleRunSnapshot(settings));
                  onWorkflows((current) => [{ ...copy, savedProjectPath: schedule.savedProjectPath ?? project?.path }, ...current]);
                  setNotice("");
                  setCopied(`Created a disabled workflow for “${schedule.name}”. The original prompt is unchanged.`);
                } catch (reason) { setCopied(""); setNotice(friendlyError(reason)); }
              }}><Workflow size={14} /></button>
            <button type="button" className="icon-button" aria-label={`Delete ${label}`} onClick={async () => {
              if (await confirmDialog(`Delete the scheduled prompt “${schedule.name}”? Future runs will stop.`, { confirmLabel: "Delete prompt", tone: "danger" })) {
                onSchedules((current) => current.filter((item) => item.id !== schedule.id));
              }
            }}><Trash2 size={14} /></button>
          </>}
        </div>
      </article>;
    })}</div> : <EmptyState icon={CalendarClock} title="No schedules yet" detail="Choose New prompt for one recurring instruction, or New workflow for a sequence of steps." />}
    {recent.length > 0 && <details className="scheduled-task-history">
      <summary className="set-disclosure"><ChevronRight size={14} aria-hidden="true" className="set-disclosure-chevron" />Recent automatic runs <span>{Math.min(recent.length, 12)}</span></summary>
      <div className="schedule-run-list">{recent.slice(0, 12).map((run) => {
        const workflow = "workflowId" in run;
        const label = workflow ? `Workflow · ${run.workflowName}` : `Prompt · ${run.scheduleName}`;
        return <div key={`${workflow ? "w" : "p"}:${run.id}`} className={run.status === "failed" ? "failed" : ""}>
          <span className={`status-orb ${run.status === "failed" ? "failed" : run.status === "running" ? "inProgress" : "ready"}`} />
          <span className="schedule-run-copy"><strong>{label} · {run.status}</strong><small title={run.error}>{timeLabel(runTime(run))}{run.error ? ` · ${run.error}` : ""}</small></span>
          <span className="scheduled-run-actions">
            {workflow && <button type="button" onClick={() => onInspectRun(run.id)} aria-label={`Details for ${label}`}><Eye size={12} />Details</button>}
            {run.threadId && onOpenRun && <button type="button" onClick={() => onOpenRun(run.threadId!)} aria-label={`Open run thread for ${label}`}><Play size={12} />Open</button>}
          </span>
        </div>;
      })}</div>
    </details>}
    {visible && draft && rootRef.current && createPortal(<ScheduleEditor initial={draft} settings={settings} projects={projects} modelCatalogs={modelCatalogs} onDiscoverOpenRouterModels={onDiscoverOpenRouterModels} onClose={closeEditor} onSave={save} />, rootRef.current.closest(".app-shell") ?? rootRef.current)}
  </section>;
}

function ScheduleEditor({ initial, settings, projects, modelCatalogs, onDiscoverOpenRouterModels, onClose, onSave }: {
  initial: TaskDraft; settings: AppSettings; projects: Project[]; modelCatalogs?: Catalogs;
  onDiscoverOpenRouterModels?: (query: string) => void;
  onClose: () => void; onSave: (value: TaskDraft) => string | null;
}) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  const [closing, setClosing] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>("[data-autofocus]")?.focus({ preventScroll: true });
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => onCloseRef.current(), 240);
    return () => window.clearTimeout(timer);
  }, [closing]);
  const close = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) onCloseRef.current();
    else setClosing(true);
  };
  const folder = projects.find((project) => project.id === draft.projectId)?.path;
  const projectMissing = draft.projectId !== CHATS && !folder;
  const providerUnsupported = !PROVIDERS.includes(draft.run.provider);
  const interval = Number(draft.interval);
  const minimum = draft.unit === "minutes" ? 5 : 1;
  const minutes = scheduleIntervalMinutes(interval, draft.unit);
  const validInterval = Number.isSafeInteger(interval) && interval >= minimum && Number.isSafeInteger(minutes) && Date.now() + minutes * 60_000 <= 8.64e15;
  const dailyTimes = normalizedDailyTimes(draft.dailyTimes);
  const validDailyTimes = dailyTimes.length > 0 && dailyTimes.length === draft.dailyTimes.length;
  const valid = Boolean(draft.name.trim() && draft.prompt.trim() && draft.run.model.trim() && !projectMissing && !providerUnsupported && (draft.scheduleMode === "daily" ? validDailyTimes : validInterval));
  const catalog = modelCatalogs?.[draft.run.provider] ?? [];
  const hiddenDefault = draft.run.provider === "claude"
    && (modelCatalogs?.hiddenClaudeModelIds?.includes(draft.run.model)
      || isClaudeDefaultModel(draft.run.model, catalog.find((entry) => entry.id === draft.run.model)?.label));
  const models: AppSelectOption[] = catalog
    .filter((model) => draft.run.provider !== "claude" || !isClaudeDefaultModel(model.id, model.label))
    .map((model) => ({ value: model.id, label: model.label, detail: model.detail, keywords: model.keywords, icon: <ProviderLogo provider={draft.run.provider} size={14} /> }));
  if (draft.run.model && !hiddenDefault && !models.some((model) => model.value === draft.run.model)) models.unshift({ value: draft.run.model, label: draft.run.model, detail: "Current selection" });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || closing) return;
    const reason = onSave(draft);
    if (reason) setError(reason);
    else close();
  };
  return <dialog ref={dialogRef} role="dialog" aria-modal="true" className="scheduled-task-dialog" data-closing={closing || undefined} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); close(); }} onKeyDown={(event) => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === "Tab") containTab(event.currentTarget, event.nativeEvent);
  }} onPointerDown={(event) => {
    if (event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  }}>
    <form className="scheduled-task-editor" onSubmit={submit} inert={closing}>
      <header><span className="scheduled-task-editor-icon"><CalendarClock size={20} /></span><div><h3 id={titleId}>{initial.id ? "Edit scheduled prompt" : "Create a scheduled prompt"}</h3><p>{initial.id ? "Update the details of your recurring prompt." : "Tell Mythra Code what to do and how often."}</p></div><button className="icon-button" type="button" aria-label="Close task editor" onClick={close}><X size={16} /></button></header>
      <div className="schedule-create scheduled-task-form">
        <div className="schedule-create-grid">
          <label className="scheduled-task-wide"><span>Prompt name</span><input data-autofocus required aria-label="Prompt name" value={draft.name} placeholder="Daily code review" onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
          <div className="schedule-field"><span>Run in</span><AppSelectMenu ariaLabel="Task location" value={draft.projectId} selectedDisplay={projectMissing ? { label: "Missing project", detail: "Choose another location" } : undefined} options={[{ value: CHATS, label: "Chats", detail: "No project folder" }, ...projects.map((project) => ({ value: project.id, label: project.name, detail: project.path }))]} portal onChange={(projectId) => setDraft({ ...draft, projectId })} /></div>
          <div className="schedule-field"><span>Schedule</span><AppSelectMenu ariaLabel="Task schedule" value={draft.scheduleMode} options={[{ value: "interval", label: "Every X minutes / hours", detail: "Repeat at a regular interval" }, { value: "daily", label: "At specific times", detail: "One or more times each day" }]} portal onChange={(scheduleMode) => setDraft({ ...draft, scheduleMode: scheduleMode as TaskDraft["scheduleMode"] })} /></div>
          {draft.scheduleMode === "interval" ? <div className="schedule-field scheduled-task-wide"><span>Run every</span><div className="schedule-interval-inputs"><input type="number" required min={minimum} step={1} aria-label="Task interval" value={draft.interval} onChange={(event) => setDraft({ ...draft, interval: event.target.value })} /><AppSelectMenu ariaLabel="Task interval unit" value={draft.unit} options={[{ value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }, { value: "days", label: "Days" }]} portal onChange={(unit) => setDraft({ ...draft, unit: unit as ScheduleIntervalUnit })} /></div><small>Minimum 5 minutes.</small></div>
            : <div className="schedule-field scheduled-task-wide"><span>Daily times</span><div className="scheduled-daily-times">{draft.dailyTimes.map((time, index) => <div className="scheduled-daily-time" key={index}><input type="time" required step={60} aria-label={`Daily time ${index + 1}`} value={time} onChange={(event) => setDraft({ ...draft, dailyTimes: draft.dailyTimes.map((value, at) => at === index ? event.target.value : value) })} /><button type="button" className="icon-button" aria-label={`Remove daily time ${index + 1}`} disabled={draft.dailyTimes.length === 1} onClick={() => setDraft({ ...draft, dailyTimes: draft.dailyTimes.filter((_, at) => at !== index) })}><Trash2 size={14} /></button></div>)}</div><button type="button" className="secondary-button scheduled-daily-add" onClick={() => setDraft({ ...draft, dailyTimes: [...draft.dailyTimes, ""] })}><Plus size={14} />Add a time</button><small>Every day, in your local time zone. Missed times catch up with a single run.</small>{!validDailyTimes && <small role="status">Choose a different, valid time for each entry.</small>}</div>}
          <div className="schedule-field"><span>Provider</span><AppSelectMenu ariaLabel="Task provider" value={draft.run.provider} selectedDisplay={providerUnsupported ? { label: providerDisplayName(draft.run.provider), detail: "Not supported for scheduled tasks" } : undefined} options={PROVIDERS.map((provider) => ({ value: provider, label: providerDisplayName(provider), icon: <ProviderLogo provider={provider} size={15} /> }))} portal onChange={(provider) => {
            try { setDraft({ ...draft, run: captureRun(settings, provider as Provider, modelCatalogs) }); setError(""); }
            catch (reason) { setError(friendlyError(reason)); }
          }} /></div>
          <div className="schedule-field"><span>Model</span><AppSelectMenu ariaLabel="Task model" value={draft.run.model} options={models} selectedDisplay={{ label: draft.run.model, detail: "Current selection" }} placeholder="Choose a model…" searchable={draft.run.provider === "openrouter" || models.length > 8} emptyMessage={draft.run.provider === "lmstudio" ? "No LM Studio models available" : draft.run.provider === "openai_custom" ? "Add a model by ID in Models & accounts" : "No models available"} onSearch={draft.run.provider === "openrouter" ? onDiscoverOpenRouterModels : undefined} portal onChange={(model) => setDraft({ ...draft, run: { ...draft.run, model } })} /></div>
          <div className="schedule-field scheduled-task-wide"><span>Each run</span><AppSelectMenu ariaLabel="Task thread behavior" value={draft.threadMode} options={[{ value: "new", label: "New thread each time" }, { value: "reuse", label: "Continue the same thread" }]} portal onChange={(threadMode) => setDraft({ ...draft, threadMode: threadMode as ScheduleThreadMode })} /></div>
        </div>
        <label className="schedule-prompt-control"><span>Prompt</span><textarea required spellCheck aria-label="Task prompt" value={draft.prompt} placeholder="What should the model do?" rows={5} onChange={(event) => setDraft({ ...draft, prompt: event.target.value })} /></label>
        <div className="scheduled-task-enabled"><div><strong>Schedule enabled</strong><small>{draft.enabled ? draft.scheduleMode === "daily" ? "Its first run is at the next chosen time." : "Its first run is scheduled after the chosen interval." : "Save it without running it until you enable it."}</small></div><Switch checked={draft.enabled} label="Schedule enabled" onChange={() => setDraft({ ...draft, enabled: !draft.enabled })} /></div>
        <p className="schedule-runtime-note"><Info size={14} />Mythra Code must be open. Scheduled runs use this task’s saved settings and do not ask for approvals.</p>
        {folder && draft.projectId === initial.projectId && automationFolderChanged(initial.savedProjectPath, folder) &&
          <p role="alert" className="scheduled-task-error" style={{ overflowWrap: "anywhere" }}>The project folder changed. Saving will use {folder} and start a new conversation on the next run.</p>}
        {projectMissing && <p role="alert" className="scheduled-task-error">This project is no longer available. Choose Chats or another project.</p>}
        {providerUnsupported && <p role="alert" className="scheduled-task-error">Choose OpenAI, Experiential Labs, OpenRouter, or LM Studio for scheduled tasks.</p>}
        {error && <p role="alert" className="scheduled-task-error">{error}</p>}
      </div>
      <footer><button type="button" className="secondary-button" onClick={close}>Cancel</button><button type="submit" className="primary-button" disabled={!valid || closing}>{initial.id ? <Check size={14} /> : <Plus size={14} />}{initial.id ? "Save changes" : "Create prompt"}</button></footer>
    </form>
  </dialog>;
}

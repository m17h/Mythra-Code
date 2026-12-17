import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CircleAlert, Monitor, Play, Settings2, Sparkles, Square, X } from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { usePopoverFade } from "../hooks/usePopoverFade";
import { MAX_RUN_COMMAND_LENGTH, MAX_RUN_LABEL_LENGTH, runCommandTitle } from "../lib/projectRun";
import { useRunCommandDiscovery } from "../hooks/useRunCommandDiscovery";
import { useDiscoveryStart, type CommandDiscoveryState } from "./RunCommandDiscovery";
import type { RunDiscoveryCatalogs } from "../lib/runDiscovery";
import type { ProjectRunCommand } from "../types";
import "./RunSetup.css";

const RunCommandDiscovery = lazy(() => import("./RunCommandDiscovery"));

/** Window event that opens the Run setup popover (Tools › Terminal's task menu sends it). */
export const EDIT_RUN_COMMAND_EVENT = "mythra:edit-run-command";

/** Open the Run control's setup popover from anywhere in the app. */
export function requestEditRunCommand(): void {
  window.dispatchEvent(new Event(EDIT_RUN_COMMAND_EVENT));
}

type RunDraft = { command: string; label: string; setupCommand?: string };

/**
 * The header's Run control (04 P12): one split button.
 *
 *   configured  ▷ Dev server ⌄   runs the saved command; the chevron edits it
 *   running     ■ Stop ●     ⌄   stops it; a 6px success dot, never a spinner
 *   not set     ▷ Set up Run      opens the setup popover
 *
 * The command is saved per project — never per thread — from the popover
 * here, by discovery, or by a model through the bridge.
 */
export function ProjectRunControl({
  projectName,
  projectPath,
  discoveryCatalogs,
  lmStudioBaseUrl,
  onDiscoveryAccounts,
  run,
  running,
  terminalBusy = false,
  onRun,
  onStop,
  onPreview,
  onSave,
  onDiscovered,
  remoteDiscovery,
  discoveryModelNote,
}: {
  projectName: string;
  projectPath?: string;
  discoveryCatalogs?: RunDiscoveryCatalogs;
  lmStudioBaseUrl?: string;
  onDiscoveryAccounts?: () => void;
  run?: ProjectRunCommand;
  running: boolean;
  /** The Terminal panel is busy with something else, so Run would have to wait. */
  terminalBusy?: boolean;
  onRun: () => void;
  onStop: () => void;
  /** Only local projects may open loopback addresses on this computer. */
  onPreview?: () => void;
  /** A missing `setupCommand` means the project has no setup step. */
  onSave: (run: RunDraft | null) => void;
  /** Captured when discovery starts, so its result can be checked against the originating project. */
  onDiscovered?: (run: RunDraft) => void;
  /** A search that runs on another machine, in place of this one's. */
  remoteDiscovery?: CommandDiscoveryState;
  discoveryModelNote?: string;
}) {
  const localDiscovery = useRunCommandDiscovery(projectPath, lmStudioBaseUrl);
  const discovery = remoteDiscovery ?? localDiscovery;
  const canDiscover = Boolean(projectPath || remoteDiscovery);
  const detect = useDiscoveryStart(discovery, discoveryCatalogs, onDiscovered ?? onSave, discoveryModelNote);
  const [open, setOpen] = useState(false);
  const { ref: panelRef, present } = usePopoverFade(open);
  const [command, setCommand] = useState(run?.command ?? "");
  const [label, setLabel] = useState(run?.label ?? "");
  const [setup, setSetup] = useState(run?.setupCommand ?? "");
  const [setupOpen, setSetupOpen] = useState(Boolean(run?.setupCommand));
  const [modelOpen, setModelOpen] = useState(false);
  const setupRef = useRef<HTMLTextAreaElement>(null);
  const commandRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const setupId = useId();
  const titleId = useId();
  const reasonId = useId();
  const commandId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const ready = Boolean(run);
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;
  // "Save and run": the command to start once the saved one comes back as `run`.
  const runAfterSaveRef = useRef<{ command: string; until: number } | null>(null);

  useEffect(() => {
    const pending = runAfterSaveRef.current;
    if (!pending || !run) return;
    runAfterSaveRef.current = null;
    // The project may normalise what was typed, so any newly saved command counts.
    if (Date.now() < pending.until && !running) onRunRef.current();
  }, [run, running]);

  useEffect(() => {
    if (!open) return;
    setCommand(run?.command ?? "");
    setLabel(run?.label ?? "");
    setSetup(run?.setupCommand ?? "");
    setSetupOpen(Boolean(run?.setupCommand));
  }, [open, run]);

  useEffect(() => {
    if (!open) setModelOpen(false);
  }, [open]);

  // Tools › Terminal › "Edit run command…" opens this popover.
  useEffect(() => {
    const edit = () => setOpen(true);
    window.addEventListener(EDIT_RUN_COMMAND_EVENT, edit);
    return () => window.removeEventListener(EDIT_RUN_COMMAND_EVENT, edit);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (rootRef.current?.querySelector('[role="menu"], [role="listbox"]')) return;
      // Escape closes only this popover — never the app-level stop-turn handler.
      event.stopPropagation();
      setOpen(false);
      (editRef.current ?? triggerRef.current)?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  const name = runCommandTitle(run);
  const title = running
    ? `Stop ${name}`
    : ready
      ? `Run ${run!.setupCommand ? `${run!.setupCommand}, then ` : ""}${run!.command}${terminalBusy ? " (the terminal is busy)" : ""}`
      : "Choose the command Run starts for this project";
  const draft = command.trim();
  const setupDraft = setup.trim();
  const dirty = command !== (run?.command ?? "") || label !== (run?.label ?? "") || setup !== (run?.setupCommand ?? "");
  // Single line unless the command already spans lines (pasted or saved that way).
  const multiline = command.includes("\n");
  const disabledReason = discovery.pending ? "Wait for Detect to finish" : !draft ? "Enter a command" : "";
  const detectBlocked = detect.blocked || detect.missingModel;

  const save = (andRun: boolean) => {
    if (!draft) return;
    onSave({ command: draft, label: label.trim(), ...(setupDraft ? { setupCommand: setupDraft } : {}) });
    discovery.clearSuggestion();
    setOpen(false);
    if (!andRun) return;
    // Unchanged: run now. Otherwise run once the saved command comes back
    // from the project (on this machine or a paired one).
    if (run && run.command === draft && !dirty) onRun();
    else runAfterSaveRef.current = { command: draft, until: Date.now() + 15_000 };
  };

  return (
    <div className={`project-run-control ${ready ? "ready" : "unset"} ${running ? "running" : ""}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`project-run-trigger ${ready ? "ready" : ""} ${running ? "running" : ""} ${!ready && !running ? "unset" : ""}`}
        onClick={() => {
          if (running) onStop();
          else if (ready) onRun();
          else setOpen((value) => !value);
        }}
        aria-label={running ? `Stop ${name}` : ready ? `Run ${name}` : "Set up Run"}
        aria-haspopup={!ready && !running ? "dialog" : undefined}
        aria-expanded={!ready && !running ? open : undefined}
        title={title}
      >
        {running ? <Square size={12} aria-hidden="true" /> : !ready && discovery.pending ? <PixelWorkingMark size="sm" /> : <Play size={14} aria-hidden="true" />}
        <span className="project-run-label">{running ? "Stop" : ready ? (run!.label || "Run") : discovery.pending ? "Looking…" : "Set up Run"}</span>
        {running && <i className="project-run-dot" aria-hidden="true" />}
      </button>
      {(ready || running) && (
        <button
          ref={editRef}
          type="button"
          className="project-run-edit"
          onClick={() => setOpen((value) => !value)}
          aria-label={onPreview ? "Edit run command or preview local site" : "Edit run command"}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={discovery.pending ? "Looking for a run command…" : discovery.error ? "Detect failed — open for details" : "Edit run command"}
        >
          {discovery.pending ? <PixelWorkingMark size="sm" /> : discovery.error ? <CircleAlert size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
        </button>
      )}

      {present && (
        <div ref={panelRef} className="project-prompt-popover project-run-popover" style={{ opacity: 0 }} aria-hidden={!open || undefined} inert={!open || undefined} role="dialog" aria-labelledby={titleId}>
          <div className="run-popover-head">
            <strong id={titleId}>Run command for {projectName}</strong>
            <button type="button" className="run-popover-close" aria-label="Close" onClick={() => setOpen(false)}><X size={14} aria-hidden="true" /></button>
          </div>

          <label className="run-popover-field-label" htmlFor={commandId}>Command</label>
          <div className="run-popover-command">
            {multiline ? (
              <textarea
                ref={commandRef}
                id={commandId}
                value={command}
                disabled={discovery.pending}
                onChange={(event) => setCommand(event.target.value.slice(0, MAX_RUN_COMMAND_LENGTH))}
                aria-label={`Run command for ${projectName}`}
                rows={Math.min(4, command.split("\n").length)}
                spellCheck={false}
                autoFocus
              />
            ) : (
              <input
                ref={commandRef}
                id={commandId}
                value={command}
                disabled={discovery.pending}
                onChange={(event) => setCommand(event.target.value.slice(0, MAX_RUN_COMMAND_LENGTH))}
                onPaste={(event) => {
                  const text = event.clipboardData.getData("text");
                  if (!text.includes("\n")) return;
                  // A pasted script keeps its lines: the field becomes multi-line.
                  event.preventDefault();
                  const target = event.currentTarget;
                  const start = target.selectionStart ?? command.length;
                  const end = target.selectionEnd ?? command.length;
                  setCommand(`${command.slice(0, start)}${text}${command.slice(end)}`.slice(0, MAX_RUN_COMMAND_LENGTH));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && draft && !discovery.pending) {
                    event.preventDefault();
                    save(true);
                  }
                }}
                aria-label={`Run command for ${projectName}`}
                aria-describedby={disabledReason ? reasonId : undefined}
                placeholder="npm run dev"
                spellCheck={false}
                autoFocus
              />
            )}
            {canDiscover && (
              <button
                type="button"
                className="run-detect"
                onClick={() => {
                  if (discovery.pending) { void discovery.cancel(); return; }
                  if (detectBlocked && !discoveryModelNote) { setModelOpen(true); return; }
                  setModelOpen(false);
                  detect.start();
                }}
                aria-label={discovery.pending ? "Stop looking for a run command" : "Detect the run command"}
                title={discovery.pending ? "Stop looking" : `Find this project’s run command with ${detect.summary}. Nothing launches until you press Run.`}
              >
                {discovery.pending ? <PixelWorkingMark size="sm" /> : <Sparkles size={14} aria-hidden="true" />}
                <span>{discovery.pending ? "Looking…" : "Detect"}</span>
              </button>
            )}
            {canDiscover && !discoveryModelNote && (
              <button type="button" className="run-detect-settings" aria-label="Discovery settings" aria-expanded={modelOpen} title={`Discovery settings · ${detect.summary}`} onClick={() => setModelOpen((value) => !value)}>
                <Settings2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>

          <label className="run-popover-field">
            <span>Button label <em>(optional)</em></span>
            <input
              value={label}
              disabled={discovery.pending}
              onChange={(event) => setLabel(event.target.value.slice(0, MAX_RUN_LABEL_LENGTH))}
              placeholder="Dev server"
            />
          </label>

          <button
            type="button"
            className={`run-setup-toggle ${setupOpen ? "open" : ""}`}
            aria-expanded={setupOpen}
            aria-controls={setupId}
            disabled={discovery.pending}
            onClick={() => {
              const next = !setupOpen;
              setSetupOpen(next);
              if (next) requestAnimationFrame(() => setupRef.current?.focus({ preventScroll: true }));
            }}
          >
            <ChevronRight size={12} aria-hidden="true" />
            Before each run <em>(optional)</em>
            {!setupOpen && setupDraft && <code>{setupDraft}</code>}
          </button>
          <div className="run-setup-reveal" id={setupId} data-open={setupOpen || undefined} inert={!setupOpen || undefined}>
            <div className="run-setup-clip">
              <textarea
                ref={setupRef}
                value={setup}
                disabled={discovery.pending}
                onChange={(event) => setSetup(event.target.value.slice(0, MAX_RUN_COMMAND_LENGTH))}
                aria-label={`Setup command for ${projectName}`}
                placeholder="npm install"
                rows={2}
                spellCheck={false}
              />
              <small>Runs first, in the same shell, every time. Keep it quick and safe to repeat.</small>
            </div>
          </div>

          <small className="run-popover-meta">Runs in the Terminal from the project folder (or the thread’s worktree). Every thread in {projectName} shares it.</small>

          {canDiscover && <Suspense fallback={null}>
            <RunCommandDiscovery inline settingsOpen={modelOpen} onChooseModel={() => setModelOpen(true)} discovery={discovery} catalogs={discoveryCatalogs} onAccounts={onDiscoveryAccounts} onFound={onDiscovered ?? onSave} savedModelNote={discoveryModelNote} />
          </Suspense>}

          <div className="project-prompt-actions run-popover-actions">
            {onPreview && (
              <button type="button" className="secondary-button run-popover-preview"
                disabled={discovery.pending || dirty || !ready}
                title={dirty ? "Save changes to this command first" : "Preview a local server"}
                onClick={() => { setOpen(false); onPreview(); }}>
                <Monitor size={14} aria-hidden="true" /> Preview
              </button>
            )}
            {ready && (
              <button
                type="button"
                className="secondary-button project-run-clear"
                disabled={discovery.pending}
                onClick={() => {
                  onSave(null);
                  discovery.clearSuggestion();
                  setOpen(false);
                }}
              >
                Clear
              </button>
            )}
            <span className="run-popover-spacer" />
            {disabledReason && <small className="run-popover-reason" id={reasonId}>{disabledReason}</small>}
            <button type="button" className="secondary-button" disabled={Boolean(disabledReason)} onClick={() => save(false)}>Save</button>
            <button type="button" className="primary-button" disabled={Boolean(disabledReason) || running} aria-describedby={disabledReason ? reasonId : undefined} onClick={() => save(true)}>
              Save and run
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

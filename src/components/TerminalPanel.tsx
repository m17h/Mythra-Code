import { memo, useState, type ReactNode } from "react";
import { Eraser, Play, ShieldCheck, Square } from "lucide-react";
import { Badge, IconButton } from "./ui";
import { ToolToolbar } from "./tools/ToolFrame";
import { XtermPanel } from "./XtermPanel";
import type { RunningTerminalCommand, TerminalOutputStore } from "../hooks/useTerminal";
import { basename } from "../lib/paths";
import { shellLabel } from "../lib/shellCommand";

export interface TerminalPanelProps {
  outputStore: TerminalOutputStore;
  /** Execution path this panel is showing; also the command draft's identity. */
  scope: string;
  scopeLabel: string;
  /** Names the shell on another machine. This device's is the default. */
  shell?: string;
  running: boolean;
  runningCommand: string;
  runningElsewhere: RunningTerminalCommand[];
  readOnly: boolean;
  /** Returning a promise keeps the typed command until the run is accepted. */
  onRun: (command: string) => void | Promise<boolean>;
  /** Another device's view: whether this person may start, type into or stop a command here. Local leaves these on. */
  canRun?: boolean;
  canControl?: boolean;
  /** Why controls are off, shown on the disabled controls. */
  controlReason?: string;
  /** Replaces the "still running elsewhere" rows with a fuller, interactive list. */
  sessionList?: ReactNode;
  /** The task bar under the toolbar: run command, checks, quick actions and workflows. */
  taskBar?: ReactNode;
  onStop: () => void;
  onClear: () => void;
  onInput: (value: string) => void;
  onResize: (columns: number, rows: number) => void;
}

/**
 * The command line lives here rather than in the app shell: every keystroke in
 * a top-level state field re-rendered the whole application, including the
 * conversation timeline.
 */
const ignoreInput = () => undefined;

function TerminalPanelInner(props: TerminalPanelProps) {
  const [command, setCommand] = useState("");
  const [starting, setStarting] = useState(false);
  const allowedToRun = props.canRun !== false;
  const allowedToControl = props.canControl !== false;
  const canRun = allowedToRun && !starting && !props.running && Boolean(command.trim());
  const run = () => {
    if (!canRun) return;
    const accepted = props.onRun(command);
    if (!accepted) { setCommand(""); return; }
    // Kept until the other side accepts it, so a refusal never loses what was typed.
    const typed = command;
    setStarting(true);
    void accepted.then((ok) => { if (ok) setCommand((current) => current === typed ? "" : current); }).finally(() => setStarting(false));
  };
  return (
    <div className="terminal-panel">
      <ToolToolbar
        label="Terminal"
        start={<span className={`terminal-session${props.running ? " running" : ""}`} role="status" title={props.running && props.runningCommand ? props.runningCommand : undefined}>
          <span className="terminal-status-dot" aria-hidden="true" />
          {props.running
            ? <span className="terminal-session-text">{props.runningCommand ? <code>{props.runningCommand}</code> : <>Running in <strong>{props.scopeLabel}</strong></>}</span>
            : <span className="terminal-session-text">Ready <span className="terminal-shell">{props.shell ?? shellLabel()}</span></span>}
        </span>}
      >
        {/* Stays in view while the placeholder is replaced by typing. */}
        {props.readOnly && <Badge tone="warning" icon={ShieldCheck} className="terminal-readonly"
          title={`Read only: commands run without permission to write inside ${props.scopeLabel}. Switch this thread to Ask to act or Full access before running anything that edits files.`}>Read only</Badge>}
        <IconButton size="sm" icon={Eraser} label="Clear output" onClick={props.onClear} />
      </ToolToolbar>
      {props.taskBar}
      <section className={`terminal-window${props.running ? " running" : ""}`} aria-label={`Terminal for ${props.scopeLabel}`}>
        {props.sessionList ?? (props.runningElsewhere.length > 0 && <div className="terminal-elsewhere-list">{props.runningElsewhere.map((entry) => (
          <div className="terminal-elsewhere" key={entry.scope} title={entry.command || undefined}>
            <span className="terminal-status-dot" aria-hidden="true" />
            <span className="terminal-status-text">
              Still running in <strong>{basename(entry.scope) || entry.scope}</strong>
              {entry.command ? <> · <code>{entry.command}</code></> : null}
            </span>
          </div>
        ))}</div>)}
        <XtermPanel
          outputStore={props.outputStore}
          running={props.running}
          onInput={allowedToControl ? props.onInput : ignoreInput}
          onResize={props.onResize}
        />
        <div className="terminal-input">
          <span className="terminal-prompt" aria-hidden="true"><span className="terminal-cwd">{props.scopeLabel}</span> ❯</span>
          <input
            aria-label="Terminal command"
            value={command}
            disabled={props.running ? !allowedToControl : !allowedToRun}
            title={(props.running ? !allowedToControl : !allowedToRun) ? props.controlReason : undefined}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={(event) => {
              // Enter that confirms an IME composition is not a request to run.
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              run();
            }}
            placeholder={props.running ? allowedToControl ? "Type into the terminal above" : "Watching this command" : props.readOnly ? "Read only: switch to Ask to act to run commands that edit files" : "Run a command"}
          />
          {props.running ? (
            <button type="button" className="terminal-run stop" onClick={props.onStop} disabled={!allowedToControl} aria-label="Stop terminal command" title={allowedToControl ? "Stop" : props.controlReason ?? "Only the device that started this command can stop it"}>
              <Square size={12} fill="currentColor" />
            </button>
          ) : (
            <button type="button" className="terminal-run" onClick={run} disabled={!canRun} aria-busy={starting || undefined} aria-label="Run terminal command" title={allowedToRun ? "Run (Enter)" : props.controlReason ?? "Run (Enter)"}>
              <Play size={12} fill="currentColor" />
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

/**
 * Remounted per execution path, so a half-typed command belongs to the project
 * it was written for and never follows the user into another one.
 */
export const TerminalPanel = memo(TerminalPanelInner);

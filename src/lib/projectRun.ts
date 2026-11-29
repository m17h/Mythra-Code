import type { Project, ProjectRunCommand } from "../types";
import { isWindowsPlatform } from "./platform";
import { shellCommandWithWindowsQuotes } from "./shellCommand";

/** Bridge tool name a model uses to set or clear the Run button. */
export const RUN_COMMAND_TOOL = "set_project_run_command";

export const MAX_RUN_COMMAND_LENGTH = 4_000;
export const MAX_RUN_LABEL_LENGTH = 80;

/**
 * Normalizes one stored or proposed run command. Returns undefined for
 * anything that is not a non-empty command of a sane size, so a hand-edited
 * or model-supplied value can never leave the button half-configured.
 */
export function sanitizeProjectRunCommand(value: unknown, now = Date.now()): ProjectRunCommand | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (!command || command.length > MAX_RUN_COMMAND_LENGTH) return undefined;
  const setupCommand = typeof raw.setupCommand === "string" ? raw.setupCommand.trim() : "";
  if (setupCommand.length > MAX_RUN_COMMAND_LENGTH) return undefined;
  const label = typeof raw.label === "string" ? raw.label.replace(/\s+/g, " ").trim().slice(0, MAX_RUN_LABEL_LENGTH) : "";
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : now;
  return { command, ...(setupCommand ? { setupCommand } : {}), ...(label ? { label } : {}), updatedAt };
}

/** Run setup and launch in one shell, preserving any environment activated by setup. */
export function projectRunShellCommand(run: ProjectRunCommand, platform?: string): string {
  if (!run.setupCommand) return run.command;
  if (isWindowsPlatform(platform)) {
    // CMD groups are not subshells, but wrapping either arbitrary command in
    // parentheses breaks otherwise valid arguments such as process.cwd().
    // The IF owns the rest of the line, including a launch with || fallback.
    // Check both sides of zero: Windows tools can return a negative exit code.
    return `${run.setupCommand} & if not errorlevel 0 (exit /b) else if errorlevel 1 (exit /b) else ${run.command}`;
  }
  // In zsh the launch group inherits setup's environment. A failed setup
  // cannot enter a launch-side fallback such as `run || recovery`.
  return `${run.setupCommand} && (${run.command})`;
}

/** Run a project recipe while keeping the Terminal's displayed command readable. */
export function projectRunExecCommand(run: ProjectRunCommand, platform?: string): string[] {
  return shellCommandWithWindowsQuotes(projectRunShellCommand(run, platform), platform);
}

/** Drops malformed run commands from persisted projects; everything else is untouched. */
export function sanitizeProjectRunOverrides(projects: Project[]): Project[] {
  return projects.map((project) => {
    if (!project.overrides || !("run" in project.overrides)) return project;
    const run = sanitizeProjectRunCommand(project.overrides.run);
    const overrides = { ...project.overrides };
    if (run) overrides.run = run;
    else delete overrides.run;
    return { ...project, overrides: Object.keys(overrides).length ? overrides : undefined };
  });
}

/** Short text for the button itself: the label when there is one, else the command. */
export function runCommandTitle(run: ProjectRunCommand | undefined, maxLength = 28): string {
  if (!run) return "";
  const text = run.label || run.command.replace(/\s+/g, " ");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/**
 * What a model is told about the Run button every turn: when to use it, and
 * the current recipe, which the prompt is the only way to learn (the bridge
 * has no read tool on purpose: fewer round trips). Setup semantics, recipe
 * replacement and run: true reuse live once, in the tool's description.
 */
export function runButtonInstructions(run: ProjectRunCommand | null | undefined): string {
  const current = run
    ? `It runs \`${run.command}\`${run.setupCommand ? ` after setup \`${run.setupCommand}\`` : ""}${run.label ? ` (labelled “${run.label}”)` : ""}.`
    : "Nothing is saved yet, so it is greyed out.";
  return `This project has a top-bar Run button. ${current} When the user asks to run, start, launch or serve the project, or to change what the button does, use ${RUN_COMMAND_TOOL} (run: true starts it in the app's Terminal panel) instead of your own shell.`;
}

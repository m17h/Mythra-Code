// The commands behind a project's Run button (protocol.md §5.8): saved by the user, or by an agent
// the user allowed (`/mcp`, lifecycle.md I-S4). They live in the engine's database and never in the
// repository, which may not say what runs here (decisions/0018).
import path from "node:path";
import { engine } from "@mythra/core";
import {
  MAX_RUN_COMMANDS,
  type RunCommand,
  type RunCommandDraft,
  type RunCommandId,
  type RunConfig,
} from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  invalidState,
  loadProject,
  loadThread,
  type Tx,
  workDir,
} from "./base.ts";
import { type RunSuggestion, suggestRunCommands } from "./run-suggest.ts";

interface EditArgs {
  projectId: string;
  save?: (RunCommandDraft & { id?: RunCommandId })[];
  remove?: RunCommandId[];
  makeDefault?: string;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function invalid(field: string, message: string): engine.EngineError {
  return new EngineError("INVALID_PARAMS", message, { details: [{ path: [field], message }] });
}

/** `cwd` relative to the checkout, refusing anything that leaves it (I-S2). */
export function insideCheckout(root: string, rel: string | undefined): string {
  const cwd = path.resolve(root, rel ?? ".");
  const r = path.relative(path.resolve(root), cwd);
  if (r !== "" && (r.startsWith("..") || path.isAbsolute(r))) {
    throw invalid("cwd", "the Run folder must be inside the checkout");
  }
  return cwd;
}

/** The command to start: the one named, else the project's default (the first). */
export async function commandToRun(
  a: Attached,
  projectId: string,
  commandId: string | undefined,
): Promise<RunCommand> {
  const { commands } = await engine.loadRunConfig(a.store, projectId);
  const found = commandId ? commands.find((c) => c.id === commandId) : commands[0];
  if (found) return found;
  if (commandId && commands.length) {
    throw invalidState("runCommandGone", "that Run command was removed");
  }
  throw invalidState("noRunCommand", "the project has no Run command");
}

export class RunConfigs {
  readonly #a: Attached;

  constructor(a: Attached) {
    this.#a = a;
  }

  async edit(call: engine.CommandCall, tx: Tx): Promise<{ config: RunConfig }> {
    const a = call.args as EditArgs;
    const project = await loadProject(this.#a.store, a.projectId);
    const now = await engine.loadRunConfig(this.#a.store, project.id);
    let commands = now.commands.filter((c) => !a.remove?.includes(c.id));
    for (const { id, cwd, url, ...rest } of a.save ?? []) {
      const folder = cwd?.trim();
      insideCheckout(project.path, folder);
      const command: RunCommand = {
        ...rest,
        id: id ?? this.#a.host.ports.ids.next("RunCommandId"),
        ...(folder && folder !== "." ? { cwd: folder } : {}),
        ...(url ? { url } : {}),
      };
      if (commands.some((c) => c.id !== command.id && same(c.name, command.name))) {
        throw invalid("name", `there's already a command called ${command.name}`);
      }
      // One that was removed meanwhile comes back: the user is looking at it.
      const known = commands.some((c) => c.id === command.id);
      commands = known
        ? commands.map((c) => (c.id === command.id ? command : c))
        : [...commands, command];
    }
    if (commands.length > MAX_RUN_COMMANDS) {
      throw invalid("save", `a project can have ${MAX_RUN_COMMANDS} Run commands`);
    }
    const first = a.makeDefault;
    if (first !== undefined) {
      const c = commands.find((x) => same(x.name, first));
      if (!c) throw invalid("makeDefault", `there's no command called ${first}`);
      commands = [c, ...commands.filter((x) => x !== c)];
    }
    const config: RunConfig = { projectId: project.id, commands, updatedAt: call.at };
    tx.write({
      sql: `INSERT INTO run_configs (project_id, doc, updated_at) VALUES (?, ?, ?)
            ON CONFLICT (project_id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at`,
      params: [project.id, JSON.stringify(config), call.at],
    });
    tx.change({ op: "upsert", ref: { type: "runConfig", id: project.id }, value: config }, [
      `project:${project.id}`,
    ]);
    return { config };
  }

  /** What the files point to, in the thread's own copy when there is one, and isn't saved yet. */
  async suggest(projectId: string, threadId?: string): Promise<{ suggestions: RunSuggestion[] }> {
    const project = await loadProject(this.#a.store, projectId);
    const thread = threadId ? await loadThread(this.#a.store, threadId) : null;
    const { commands } = await engine.loadRunConfig(this.#a.store, project.id);
    const found = await suggestRunCommands(thread ? workDir(thread) : project.path);
    const saved = (s: RunSuggestion) =>
      commands.some((c) => c.run === s.run || same(c.name, s.name));
    return { suggestions: found.filter((s) => !saved(s)) };
  }
}

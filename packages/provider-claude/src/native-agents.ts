// Sub-agents Claude Code starts by itself. Mythra turns its tools for that off (options.ts), but a
// skill or slash command marked `context: fork` still runs as one, and nothing turns that off. So
// each one the CLI reports gets a row of its own: what runs is always shown.
// quirk: CLAUDE-081, CLAUDE-082
type Rec = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Task types that are an agent at work; shells and monitors are tasks too. */
const AGENT_TASKS = new Set(["local_agent", "local_workflow", "remote_agent"]);

interface Agent {
  itemId: string;
  /** The tool call that started it. A forked slash command has none. */
  call: string | undefined;
  name: string;
  /** It goes on after its call returned. */
  background: boolean;
}

export class NativeAgents {
  /** The agents still at work, by task id, oldest first. */
  readonly #running = new Map<string, Agent>();

  /** The row for a task that started; `callIsRow` when its tool call has one. */
  started(frame: Rec, callIsRow: boolean): string | null {
    const task = str(frame.task_id);
    if (!task || !AGENT_TASKS.has(str(frame.task_type) ?? "")) return null;
    const call = str(frame.tool_use_id);
    const itemId = callIsRow && call ? call : `agent:${task}`;
    const background = frame.is_backgrounded !== false;
    this.#running.set(task, { itemId, call, name: str(frame.description) ?? "", background });
    return itemId;
  }

  /** Forgets a task that ended and returns its row. */
  ended(frame: Rec): string | undefined {
    const itemId = this.itemOf(frame);
    this.#running.delete(str(frame.task_id) ?? "");
    return itemId;
  }

  itemOf(frame: Rec): string | undefined {
    return this.#running.get(str(frame.task_id) ?? "")?.itemId;
  }

  /** Whether this only repeats what the agent is called, as the CLI's last word on one can. */
  isName(frame: Rec, summary: string): boolean {
    return this.#running.get(str(frame.task_id) ?? "")?.name === summary;
  }

  /** Whether a tool call's row stays open past its result, because its agent goes on. */
  holds(call: string): boolean {
    return [...this.#running.values()].some((a) => a.itemId === call && a.background);
  }

  /**
   * The row for a frame's `parent_tool_use_id`: the agent that call started. A forked slash
   * command's frames name a call that never happened (`forked-command-<name>`), so they go to the
   * newest agent without one.
   */
  rowOf(parent: string): string | undefined {
    const running = [...this.#running.values()].reverse();
    const own = running.find((a) => a.call === parent);
    if (own) return own.itemId;
    return parent.startsWith("forked-command-")
      ? running.find((a) => a.call === undefined)?.itemId
      : undefined;
  }
}

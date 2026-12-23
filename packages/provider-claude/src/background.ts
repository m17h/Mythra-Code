// What Claude Code still has going when no run is open, and what would be lost with its process.

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(obj) : []);

/** Tools that have the process itself start a run later. It alone remembers them. */
const SCHEDULES = new Set(["CronCreate", "ScheduleWakeup"]);

/** Follows one process's frames, in and out of runs. */
export class BackgroundWork {
  #tasks = 0;
  #scheduled = false;

  get any(): boolean {
    return this.#tasks > 0 || this.#scheduled;
  }

  /** quirk: CLAUDE-037, CLAUDE-090 */
  see(f: Rec): void {
    if (f.type === "system" && f.subtype === "background_tasks_changed") {
      // Each frame has the whole list: agents, shells, monitors. `ambient` ones aren't work.
      this.#tasks = list(f.tasks).filter((t) => t.ambient !== true).length;
    } else if (f.type === "assistant") {
      this.#scheduled ||= list(obj(f.message).content).some(
        (b) => b.type === "tool_use" && SCHEDULES.has(String(b.name)),
      );
    }
  }
}

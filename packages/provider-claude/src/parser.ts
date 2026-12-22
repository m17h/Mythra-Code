// Claude frames to normalized events, and when a turn ends. Frames are what the session sees at the
// SDK boundary, in the CLI's own wire shapes: `out` = every SDK message, plus the initialize answer
// and permission requests (`control_request`); `in` = our user messages, interrupts and permission
// answers. The live session and replay run this same code, which is what makes a fixture prove
// anything.
import {
  type FrameParser,
  type LimitsReport,
  type NormalizedEvent,
  type RawFrame,
  type TokenUsage,
  TurnGuard,
} from "@mythra/provider-kit";
import { ItemMapper } from "./items.ts";
import { rateLimitReport } from "./limits.ts";
import { type CanUseToolRequest, promptFor } from "./permissions.ts";
import { addUsage, classifyFailure, type FailureContext, resultUsage } from "./usage.ts";

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

type CommandState = "queued" | "started" | "done";
const TERMINAL_LIFECYCLE = new Set(["completed", "cancelled", "discarded", "refused"]);

interface TurnState {
  prompt: string;
  commands: Map<string, CommandState>;
  steers: Set<string>;
  started: boolean;
  stop: boolean;
  result: Rec | null;
  usage: TokenUsage | null;
  /** Running background local agents; each holds the parent's result.
   * quirk: CLAUDE-037 */
  agents: Set<string>;
  /** The result was held for agents: the parent resumes by itself, so wait for its next result. */
  awaitingWake: boolean;
  items: ItemMapper;
  failure: FailureContext;
}

export interface Parsed {
  turn: NormalizedEvent[];
  outside: NormalizedEvent[];
}

export class ClaudeParser implements FrameParser {
  readonly guard = new TurnGuard();
  /** The session id `system/init` reported; it can change after `/clear`.
   * quirk: CLAUDE-041 */
  sessionId: string | null = null;
  version: string | null = null;
  /** Plan-limit pushes, in or out of a turn: the quota is the account's, not the run's. */
  onLimits: ((r: LimitsReport) => void) | null = null;
  #turn: TurnState | null = null;
  #idleReported = false;
  #lastStderr = "";

  /** Whether a steer is still waiting to be read, for the session's quiet timer. */
  get steerPending(): boolean {
    const t = this.#turn;
    return !!t && [...t.steers].some((s) => t.commands.get(s) === "queued");
  }

  /** Whether the turn holds a result and waits only on lifecycle bookkeeping. */
  get holdingResult(): boolean {
    const t = this.#turn;
    return !!t && t.agents.size === 0 && (!!t.result || this.#missingResult(t));
  }

  /**
   * Claude finished every command of the run but wrote no `result`: a quiet spell then ends the
   * turn as completed, never the missing envelope itself.
   * quirk: CLAUDE-017
   */
  #missingResult(t: TurnState): boolean {
    return !t.result && !t.stop && t.started && [...t.commands.values()].every((s) => s === "done");
  }

  parse(frame: RawFrame): Parsed {
    if (frame.dir === "err") {
      const lines = String(frame.data).trim().split(/\r?\n/);
      this.#lastStderr = lines[lines.length - 1] ?? this.#lastStderr;
      return { turn: [], outside: [] };
    }
    const events = frame.dir === "in" ? this.#input(obj(frame.data)) : this.#output(frame.data);
    return this.guard.route(events);
  }

  push(frame: RawFrame): NormalizedEvent[] {
    const p = this.parse(frame);
    return [...p.turn, ...p.outside];
  }

  end(): NormalizedEvent[] {
    this.#turn = null;
    return this.guard.abandon("processExited", this.crashMessage());
  }

  /**
   * Ends a turn whose result is held, once the session's quiet timer says nothing more is coming:
   * lifecycle bookkeeping that never arrived must not hold the run forever.
   * quirk: CLAUDE-010
   */
  settle(): NormalizedEvent[] {
    const t = this.#turn;
    if (!t || !this.holdingResult) return [];
    return this.guard.route(this.#finish(t)).turn;
  }

  /** Ends the open turn as the adapter decided (Stop deadline, session closed). */
  abandon(cause: "processExited" | "sessionClosed", message: string): NormalizedEvent[] {
    this.#turn = null;
    return this.guard.abandon(cause, message);
  }

  crashMessage(): string {
    return this.#lastStderr
      ? `Claude Code exited during the turn: ${this.#lastStderr}`
      : "Claude Code exited during the turn.";
  }

  #input(f: Rec): NormalizedEvent[] {
    if (f.type === "user") {
      const uuid = str(f.uuid) ?? `local-${Date.now()}`;
      if (!this.guard.open) {
        this.guard.begin();
        this.#idleReported = false;
        this.#turn = {
          prompt: uuid,
          commands: new Map([[uuid, "queued"]]),
          steers: new Set(),
          started: false,
          stop: false,
          result: null,
          usage: null,
          agents: new Set(),
          awaitingWake: false,
          items: new ItemMapper(),
          failure: { assistantError: null, rejected: false, rejectedResetsAt: null },
        };
      } else if (this.#turn) {
        this.#turn.commands.set(uuid, "queued");
        this.#turn.steers.add(uuid);
      }
      return [];
    }
    if (f.type === "control_request" && obj(f.request).subtype === "interrupt" && this.#turn) {
      // Stop is latched and overrides every hold: it ends at the next result.
      // quirk: CLAUDE-014
      this.#turn.stop = true;
      return this.#maybeEnd();
    }
    return [];
  }

  #output(data: unknown): NormalizedEvent[] {
    if (typeof data === "string") {
      // A stray line never ends the run. (CLAUDE-028 is handled by the SDK; replay still checks.)
      return [
        { type: "diagnostic", level: "warn", message: `unparsed line: ${data.slice(0, 200)}` },
      ];
    }
    const f = obj(data);
    if (f.type === "control_response") {
      // The initialize answer, recorded at open.
      const v = str(obj(obj(f.response).response).claude_code_version);
      if (v) this.version = v;
      return [];
    }
    if (f.type === "system" && f.subtype === "init") {
      this.sessionId = str(f.session_id) ?? this.sessionId;
      this.version = str(f.claude_code_version) ?? this.version;
    }
    if (f.type === "rate_limit_event") {
      const report = rateLimitReport(f.rate_limit_info);
      if (report) this.onLimits?.(report);
    }
    const t = this.#turn;
    if (!t) return this.#idleActivity(f);
    switch (f.type) {
      case "control_request":
        return this.#request(f);
      case "control_cancel_request": {
        const id = str(f.request_id);
        return id ? [{ type: "request.withdrawn", requestId: id, reason: "cancelled" }] : [];
      }
      case "command_lifecycle":
        return this.#lifecycle(t, f);
      case "system":
        return this.#system(t, f);
      case "stream_event":
        return t.items.stream(f);
      case "assistant":
        return [...this.#assistantError(t, f), ...t.items.assistant(f)];
      case "user":
        return f.isReplay === true ? [] : t.items.toolResults(f, t.stop);
      case "rate_limit_event":
        return this.#rateLimit(t, obj(f.rate_limit_info));
      case "result":
        return this.#result(t, f);
      default:
        return [];
    }
  }

  /**
   * Work Claude starts between runs is billed with no run to own it. It's surfaced once per idle
   * spell and never folded into the next send.
   * quirk: CLAUDE-019
   */
  #idleActivity(f: Rec): NormalizedEvent[] {
    if (this.#idleReported) return [];
    const state = str(f.state);
    const active =
      f.type === "assistant" ||
      f.type === "stream_event" ||
      f.type === "result" ||
      (f.type === "command_lifecycle" && (state === "queued" || state === "started")) ||
      (f.type === "system" && f.subtype === "status" && f.status !== null);
    if (!active) return [];
    this.#idleReported = true;
    return [
      {
        type: "diagnostic",
        level: "warn",
        message: "Claude Code started work on its own between runs (a background task or wake).",
      },
    ];
  }

  /**
   * Permission requests. `can_use_tool` is an approval or a question; any other subtype is a kind
   * Mythra doesn't know, already answered with a refusal by the session.
   * quirk: CLAUDE-031
   */
  #request(f: Rec): NormalizedEvent[] {
    const requestId = str(f.request_id);
    const req = obj(f.request);
    if (!requestId) return [];
    if (req.subtype === "can_use_tool") {
      return [
        { type: "request.opened", requestId, ...promptFor(req as unknown as CanUseToolRequest) },
      ];
    }
    return [{ type: "request.unsupported", requestId, method: str(req.subtype) ?? "unknown" }];
  }

  /**
   * Steer and prompt delivery, keyed by the UUID we sent. `started` is the start reply for the
   * prompt and the delivery confirmation for a steer.
   * quirk: CLAUDE-011, CLAUDE-018
   */
  #lifecycle(t: TurnState, f: Rec): NormalizedEvent[] {
    const uuid = str(f.command_uuid);
    const state = str(f.state);
    if (!uuid || !state || !t.commands.has(uuid)) return [];
    const out: NormalizedEvent[] = [];
    if (state === "started" && t.commands.get(uuid) === "queued") {
      t.commands.set(uuid, "started");
      if (uuid === t.prompt && !t.started) {
        t.started = true;
        out.push({ type: "turn.started", providerTurnId: uuid });
      } else if (t.steers.has(uuid)) {
        out.push({ type: "steer.accepted", steerId: uuid });
      }
    } else if (TERMINAL_LIFECYCLE.has(state)) {
      t.commands.set(uuid, "done");
      if (state !== "completed" && t.steers.has(uuid)) {
        out.push({
          type: "diagnostic",
          level: "warn",
          message: `Claude didn't read a steer before the run stopped (${state}); send it again.`,
        });
      }
    }
    return [...out, ...this.#maybeEnd()];
  }

  #system(t: TurnState, f: Rec): NormalizedEvent[] {
    switch (f.subtype) {
      case "background_tasks_changed": {
        // Only a running background local agent holds the parent's result; shells and monitors
        // keep the session busy but don't.
        // quirk: CLAUDE-037
        const tasks = Array.isArray(f.tasks) ? f.tasks.map(obj) : [];
        t.agents = new Set(
          tasks
            .filter(
              (k) => k.task_type === "local_agent" && k.ambient !== true && k.awaited !== true,
            )
            .map((k) => String(k.task_id)),
        );
        return this.#maybeEnd();
      }
      case "task_started":
        return t.items.agentStarted(f);
      case "task_notification":
        t.agents.delete(String(f.task_id));
        return [...t.items.taskEnded(f), ...this.#maybeEnd()];
      case "task_progress":
        return t.items.progress(f);
      case "api_retry":
        return [{ type: "diagnostic", level: "info", message: "Claude Code is retrying the API." }];
      default:
        return [];
    }
  }

  /**
   * At the limit the CLI sends an assistant message with `error: "rate_limit"` and may hold the
   * turn until reset. It's a warning, not the end of the turn.
   * quirk: CLAUDE-046
   */
  #assistantError(t: TurnState, f: Rec): NormalizedEvent[] {
    const error = str(f.error);
    if (!error || f.parent_tool_use_id) return [];
    t.failure.assistantError = error;
    const content = obj(f.message).content;
    const text = Array.isArray(content)
      ? content
          .map((b) => str(obj(b).text) ?? "")
          .join(" ")
          .trim()
      : "";
    return [
      { type: "diagnostic", level: "warn", message: text || `Claude Code reported ${error}.` },
    ];
  }

  /** quirk: CLAUDE-045 */
  #rateLimit(t: TurnState, info: Rec): NormalizedEvent[] {
    if (info.status !== "rejected") return [];
    t.failure.rejected = true;
    t.failure.rejectedResetsAt = typeof info.resetsAt === "number" ? info.resetsAt : null;
    return [];
  }

  /**
   * Only results that name our prompt or steers can end our run. An empty zero-turn success before
   * our prompt started is restored work from a resume, not our answer.
   * quirk: CLAUDE-018, CLAUDE-020
   */
  #result(t: TurnState, f: Rec): NormalizedEvent[] {
    const named = [
      ...(Array.isArray(f.user_message_uuids) ? f.user_message_uuids : []),
      ...(str(f.user_message_uuid) ? [f.user_message_uuid] : []),
    ].filter((u): u is string => typeof u === "string");
    const ours = named.some((u) => t.commands.has(u));
    // A result naming nothing is a wake of the parent after a background agent; it's ours only
    // once our prompt started.
    // quirk: CLAUDE-010
    if (!ours && (named.length > 0 || !t.started)) {
      return [
        {
          type: "diagnostic",
          level: "info",
          message: "Ignored a Claude result that belongs to no command of this run.",
        },
      ];
    }
    t.usage = addUsage(t.usage, resultUsage(f));
    t.result = f;
    t.awaitingWake = t.agents.size > 0;
    return this.#maybeEnd();
  }

  /**
   * A `result` is not the end of the turn while a steer is unanswered or a background agent runs:
   * the CLI reads steers between steps and resumes the parent when its agents report back. Stop
   * always ends at the next result.
   * quirk: CLAUDE-010
   */
  #maybeEnd(): NormalizedEvent[] {
    const t = this.#turn;
    if (!t) return [];
    const allDone = [...t.commands.values()].every((s) => s === "done");
    // Stopped before Claude started the prompt: the command is cancelled and no result comes.
    if (!t.result) return t.stop && allDone ? this.#finish(t) : [];
    // After agents report back, the parent's wake result ends the turn, or the quiet spell does.
    if (!t.stop && (!allDone || t.agents.size > 0 || t.awaitingWake)) return [];
    return this.#finish(t);
  }

  #finish(t: TurnState): NormalizedEvent[] {
    const r = t.result ?? {};
    this.#turn = null;
    const out: NormalizedEvent[] = [];
    if (t.usage) out.push({ type: "usage", usage: t.usage });
    const missing = !t.result && !t.stop;
    if (missing) {
      out.push({
        type: "diagnostic",
        level: "warn",
        message: "Claude Code ended the run without a result.",
      });
    }
    const ok = missing || (r.subtype === "success" && r.is_error !== true);
    // A tool with no result when the run ends finished with it.
    const status = t.stop ? "cancelled" : ok ? "done" : "failed";
    for (const itemId of t.items.unfinished()) out.push({ type: "tool.completed", itemId, status });
    if (ok) out.push({ type: "turn.ended", status: "completed" });
    else if (t.stop) out.push({ type: "turn.ended", status: "interrupted" });
    else out.push({ type: "turn.ended", status: "failed", error: classifyFailure(r, t.failure) });
    return out;
  }
}

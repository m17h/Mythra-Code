// The fake provider's script DSL (M1.6). A script is plain JSON: it crosses a real stdio pipe to
// the fake child process, which plays one turn script per `send()`. This file has no runtime
// imports, because the child loads it with Node's type stripping and must start fast.
import type { Billing, PermissionMode, RequestPrompt, ToolKind } from "@mythra/protocol";

export type FakeStep =
  /** The start reply (`turn.started`). Automatic unless the turn says `start: "manual"`. */
  | { op: "start" }
  /**
   * Streams text as deltas of `chunk` characters (default: one delta), `everyMs` apart (default:
   * back to back), so a long stream runs at a provider's pace. An interrupt cuts a paced one short.
   */
  | {
      op: "text";
      text: string;
      channel?: "assistant" | "reasoning";
      chunk?: number;
      everyMs?: number;
      id?: string;
    }
  | {
      op: "toolStart";
      id: string;
      kind: ToolKind;
      title: string;
      parentId?: string;
      cmd?: string;
      paths?: string[];
      subagent?: { description: string; agentType?: string; model?: string };
    }
  | { op: "toolOutput"; id: string; output: string }
  /** An image event: bytes as base64, or a path the engine reads (and must find in the checkout). */
  | {
      op: "image";
      id: string;
      source: "generated" | "screenshot" | "toolResult" | "file";
      base64?: string;
      path?: string;
      mime?: string;
      alt?: string;
    }
  | { op: "toolEnd"; id: string; status?: "done" | "failed" | "cancelled"; exitCode?: number }
  /** Raises an approval and blocks until it's answered (or the turn is interrupted). */
  | {
      op: "approval";
      id: string;
      title: string;
      action?: "command" | "fileChange" | "network" | "mcpTool" | "outsideCheckout" | "other";
      command?: string;
      /** Also offers "Allow for this session", which covers every approval with this title. */
      session?: boolean;
    }
  /** Raises a question and blocks until it's answered. `questions` asks these instead, in full. */
  | {
      op: "question";
      id: string;
      text: string;
      options?: string[];
      questions?: Extract<RequestPrompt, { kind: "question" }>["questions"];
    }
  /** Raises a request of a kind no adapter knows; the adapter must deny it. Blocks until it does. */
  | { op: "unknownRequest"; id: string; method: string }
  | { op: "plan"; steps: { text: string; status: "pending" | "inProgress" | "completed" }[] }
  | {
      op: "usage";
      input: number;
      output: number;
      cached?: number;
      cost?: number | null;
      scope?: "turn" | "cumulative";
    }
  /** Waits; an interrupt cuts it short. */
  | { op: "sleep"; ms: number }
  /** Waits while this file exists (see `hold`); an interrupt cuts it short. */
  | { op: "hold"; file: string }
  /** Blocks until a steer arrives (or the turn is interrupted). */
  | { op: "waitSteer" }
  /**
   * Starts a real process of its own, as a tool's command is, with a hold on stdout. Nothing in the
   * script ends it: only the job the provider runs in does, so never without mythra-spawn.
   */
  | { op: "process" }
  /** A stdout line that isn't JSON. */
  | { op: "garbage"; line: string }
  /** Stops responding. Ignores interrupts; with `ignoreEof` also ignores stdin closing. */
  | { op: "hang"; ignoreEof?: boolean }
  /** The process dies on the spot, after writing `stderr`. */
  | { op: "exit"; code: number; stderr?: string }
  /**
   * The terminal event. Later steps still run, which is how a turn completes before its start
   * reply: `start: "manual"`, then `end`, then a late `start`.
   */
  | {
      op: "end";
      status: "completed" | "failed" | "interrupted";
      error?: {
        kind: "usageLimit" | "auth" | "crash" | "protocol" | "unknown";
        message: string;
        retryAt?: string;
      };
    };

export interface FakeTurn {
  start?: "auto" | "manual";
  steps: FakeStep[];
}

export interface FakeScript {
  session?: {
    sessionId?: string;
    model?: string;
    version?: string;
    billing?: Billing;
    authLabel?: string;
    /** False: a resume of this session fails as if the provider lost it. */
    resumable?: boolean;
    /** What a resume says the session used before, ahead of any turn (CODEX-078). */
    usedBefore?: { input: number; output: number };
    /** The open fails before `ready`, the way a real provider refuses or dies at startup. */
    openError?: "billingAmbiguous" | "signedOut" | "crash";
  };
  /** Turns played in order, one per send. A send past the end gets a short "ok" turn. */
  turns: FakeTurn[];
  /** Turns played after a resume of this session; defaults to `turns`. */
  resumeTurns?: FakeTurn[];
  /** Write stdout in chunks of this many bytes, splitting lines and UTF-8 characters. */
  fragmentBytes?: number;
  /**
   * Capability switches the fake reports; everything else is on, except `images` (off unless set).
   * `steerReply: "refuse"` rejects every steer, even into a running turn.
   */
  caps?: {
    steer?: boolean;
    midTurnSafe?: boolean;
    resume?: boolean;
    images?: boolean;
    steerReply?: "refuse";
    /** The session always says something still runs in the background. */
    backgroundWork?: boolean;
    mythraAsk?: boolean;
  };
  permissionModes?: PermissionMode[];
}

// ── A small builder, so tests read like the turn they describe ──────────────────────────────

/** A FakeTurn with chaining methods; it serializes to the plain turn (methods aren't own fields). */
export class TurnBuilder implements FakeTurn {
  readonly start: "auto" | "manual";
  readonly steps: FakeStep[] = [];
  constructor(start: "auto" | "manual" = "auto") {
    this.start = start;
  }
  step(s: FakeStep): this {
    this.steps.push(s);
    return this;
  }
  startReply(): this {
    return this.step({ op: "start" });
  }
  text(text: string, opts: { chunk?: number; channel?: "assistant" | "reasoning" } = {}): this {
    return this.step({ op: "text", text, ...opts });
  }
  tool(
    id: string,
    kind: ToolKind,
    title: string,
    extra: Partial<Extract<FakeStep, { op: "toolStart" }>> = {},
  ): this {
    return this.step({ op: "toolStart", id, kind, title, ...extra });
  }
  toolEnd(id: string, status: "done" | "failed" | "cancelled" = "done"): this {
    return this.step({ op: "toolEnd", id, status });
  }
  process(): this {
    return this.step({ op: "process" });
  }
  approval(id: string, title: string, command?: string): this {
    return this.step(
      command === undefined
        ? { op: "approval", id, title }
        : { op: "approval", id, title, action: "command", command },
    );
  }
  question(id: string, text: string, options?: string[]): this {
    return this.step(
      options ? { op: "question", id, text, options } : { op: "question", id, text },
    );
  }
  usage(input: number, output: number, cost: number | null = null): this {
    return this.step({ op: "usage", input, output, cost });
  }
  sleep(ms: number): this {
    return this.step({ op: "sleep", ms });
  }
  end(
    status: "completed" | "failed" | "interrupted" = "completed",
    error?: Extract<FakeStep, { op: "end" }>["error"],
  ): this {
    return this.step(error ? { op: "end", status, error } : { op: "end", status });
  }
}

export function turn(start: "auto" | "manual" = "auto"): TurnBuilder {
  return new TurnBuilder(start);
}

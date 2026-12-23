// The provider event pipeline: one provider turn's NormalizedEvents become timeline items, requests,
// usage records and turn transitions. Text is batched (about every 50 ms) and always flushed into
// the next step, so it lands before any request or terminal event that follows it (lifecycle R1).
import { randomUUID } from "node:crypto";
import type { Item, ItemId, RequestId, Turn, TurnId } from "@mythra/protocol";
import type { NormalizedEvent, TokenUsage } from "@mythra/provider-kit";
import type { TurnEvent } from "../lifecycle/turn-types.ts";
import { insertRow } from "../store/sql.ts";
import { providerImage } from "../visuals/provider-images.ts";
import type { ActorIo } from "./io.ts";
import { openRequestInStep, requestEvent } from "./requests.ts";
import { clean } from "./support.ts";
import { ToolOutputs } from "./tool-output.ts";
import { turnEvent } from "./turns.ts";
import type { ThreadStep } from "./view.ts";

export const TEXT_FLUSH_MS = 50;

type Channel = "assistant" | "reasoning";
type Pending = Map<ItemId, { channel: Channel; text: string }>;

/** What the engine remembers about the provider turn it's streaming. */
export class TurnStream {
  readonly turnId: TurnId;
  readonly generation: number;
  /** This turn's items as last committed, in full (text included). */
  readonly items = new Map<string, Item>();
  readonly textIds = new Map<string, ItemId>();
  readonly toolIds = new Map<string, ItemId>();
  /** Mythra request id → the provider's own id, for `respond`. */
  readonly nativeRequests = new Map<RequestId, string>();
  readonly byNative = new Map<string, RequestId>();
  /** The agent's open `mythra_ask` questions, and who waits for each one's end. */
  readonly asks = new Map<RequestId, Set<() => void>>();
  /** Agent command output, one `tool` output per tool that printed something. */
  readonly outputs = new ToolOutputs();
  /** Provider image ids already handled, and whether this turn said it skipped one. */
  readonly images = new Set<string>();
  imageSkipNoticed = false;
  ended = false;
  #pending: Pending = new Map();
  #cancelFlush: (() => void) | null = null;

  constructor(turnId: TurnId, generation: number) {
    this.turnId = turnId;
    this.generation = generation;
  }

  /** Buffers a delta; returns true when a flush should be scheduled. */
  addText(id: ItemId, channel: Channel, delta: string): boolean {
    const p = this.#pending.get(id);
    if (p) p.text += delta;
    else this.#pending.set(id, { channel, text: delta });
    return this.#cancelFlush === null;
  }

  armFlush(cancel: () => void): void {
    this.#cancelFlush = cancel;
  }

  take(): Pending | null {
    this.#cancelFlush?.();
    this.#cancelFlush = null;
    if (this.#pending.size === 0) return null;
    const taken = this.#pending;
    this.#pending = new Map();
    return taken;
  }

  /** The step didn't commit: put the text back in front of anything newer. */
  restore(taken: Pending): void {
    for (const [id, p] of this.#pending) {
      const before = taken.get(id);
      taken.set(id, before ? { channel: p.channel, text: before.text + p.text } : p);
    }
    this.#pending = taken;
  }

  seed(step: ThreadStep): void {
    for (const item of this.items.values()) step.known.set(item.id, item);
  }

  flushInto(step: ThreadStep, taken: Pending): void {
    for (const [id, p] of taken) {
      if (step.known.has(id)) step.appendText(id, p.text);
      else
        step.addItem({ type: p.channel, turnId: this.turnId, text: p.text, streaming: true }, id);
    }
  }

  committed(step: ThreadStep): void {
    for (const item of step.known.values()) {
      if (item.turnId === this.turnId) this.items.set(item.id, item);
    }
  }

  /** A `mythra_ask` question is over: every call waiting for it goes on. */
  asked(id: RequestId): void {
    for (const done of [...(this.asks.get(id) ?? [])]) done();
    this.asks.delete(id);
  }

  close(): void {
    this.ended = true;
    for (const id of [...this.asks.keys()]) this.asked(id);
    this.outputs.endAll();
    this.#cancelFlush?.();
    this.#cancelFlush = null;
  }
}

/** What the pipeline needs from its actor. */
export interface PipelineHost {
  readonly io: ActorIo;
  step(fn: (s: ThreadStep) => unknown): Promise<unknown>;
  nextItemId(): ItemId;
  /** The previous cumulative usage total of this session (CLAUDE-021, CODEX-018). */
  usageBase(next: TokenUsage): TokenUsage | null;
}

function streamTurn(s: ThreadStep, stream: TurnStream): Turn | null {
  const t = s.view.activeTurn;
  return t && t.id === stream.turnId ? t : null;
}

/** Any provider event other than the start reply proves the input was accepted (§3, T9). */
async function activate(s: ThreadStep, io: ActorIo, stream: TurnStream): Promise<Turn | null> {
  const t = streamTurn(s, stream);
  if (t?.status !== "starting" && t?.status !== "unresolved") return t;
  const event: TurnEvent = { type: "providerActivity", generation: stream.generation };
  return turnEvent(s, io, t, event);
}

export async function handleEvent(
  host: PipelineHost,
  stream: TurnStream,
  ev: NormalizedEvent,
): Promise<void> {
  const io = host.io;
  const g = stream.generation;
  switch (ev.type) {
    case "text.delta": {
      const key = `${ev.channel}:${ev.itemId}`;
      let id = stream.textIds.get(key);
      if (!id) {
        id = host.nextItemId();
        stream.textIds.set(key, id);
      }
      if (stream.addText(id, ev.channel, ev.delta)) {
        stream.armFlush(
          io.ports.clock.setTimer(TEXT_FLUSH_MS, () => {
            host.step((s) => activate(s, io, stream)).catch(() => {});
          }),
        );
      }
      return;
    }
    case "text.completed": {
      const key = `${ev.channel}:${ev.itemId}`;
      const id = stream.textIds.get(key) ?? host.nextItemId();
      stream.textIds.set(key, id);
      await host.step(async (s) => {
        if (!(await activate(s, io, stream))) return;
        const item = s.known.get(id);
        if (item && (item.type === "assistant" || item.type === "reasoning")) {
          s.updateItem({ ...item, text: ev.text, streaming: false });
        } else {
          s.addItem(
            { type: ev.channel, turnId: stream.turnId, text: ev.text, streaming: false },
            id,
          );
        }
      });
      return;
    }
    case "tool.started":
      await host.step(async (s) => {
        if (!(await activate(s, io, stream))) return;
        const item = s.addItem(
          clean({
            type: "tool" as const,
            turnId: stream.turnId,
            tool: ev.tool,
            status: "running" as const,
            title: ev.title,
            command: ev.command,
            paths: ev.paths,
          }),
        );
        stream.toolIds.set(ev.itemId, item.id);
      });
      return;
    case "tool.updated":
    case "tool.completed": {
      const id = stream.toolIds.get(ev.itemId);
      if (!id) return;
      if (ev.type === "tool.updated" && ev.output) {
        await stream.outputs.append(host, ev.itemId, id, ev.output);
      }
      if (ev.type === "tool.completed") stream.outputs.end(ev.itemId);
      if (ev.type === "tool.updated" && ev.summary === undefined) return;
      await host.step((s) => {
        const item = s.known.get(id);
        if (item?.type !== "tool") return;
        const next = { ...item, ...(ev.summary === undefined ? {} : { summary: ev.summary }) };
        if (ev.type === "tool.completed") {
          next.status = ev.status;
          if (next.command && ev.exitCode !== undefined) {
            next.command = { ...next.command, exitCode: ev.exitCode };
          }
        }
        s.updateItem(next);
      });
      return;
    }
    case "image":
      await providerImage(host, stream, ev, (s) => activate(s, io, stream));
      return;
    case "request.opened":
    case "request.unsupported":
      await host.step(async (s) => {
        const t = await activate(s, io, stream);
        if (!t) return;
        const r =
          ev.type === "request.opened"
            ? openRequestInStep(s, io, t, { prompt: ev.prompt, options: ev.options })
            : openRequestInStep(s, io, t, null, ev.method);
        if (r) {
          stream.nativeRequests.set(r.id, ev.requestId);
          stream.byNative.set(ev.requestId, r.id);
        }
      });
      return;
    case "request.withdrawn": {
      const id = stream.byNative.get(ev.requestId);
      if (!id) return;
      await host.step((s) => {
        const r = s.view.requests.find((x) => x.id === id);
        if (r) requestEvent(s, r, { type: "providerWithdrew" });
      });
      return;
    }
    case "usage": {
      // Read once, outside the step: reading moves the base on, and a step can run again.
      const base = ev.usage.scope === "cumulative" ? host.usageBase(ev.usage) : null;
      await host.step((s) => recordUsage(s, host, stream, ev.usage, base));
      return;
    }
    case "turn.started":
      await host.step(async (s) => {
        const t = streamTurn(s, stream);
        if (!t) return;
        const sessionId = s.thread.providerSession?.sessionId;
        await turnEvent(s, io, t, {
          type: "started",
          generation: g,
          ...(sessionId === undefined ? {} : { sessionId }),
          providerTurnId: ev.providerTurnId ?? `unnamed:${t.id}`,
        });
      });
      return;
    case "turn.ended":
      stream.ended = true;
      await host.step(async (s) => {
        const t = streamTurn(s, stream);
        if (!t) return;
        const failure = ev.error && clean({ ...ev.error });
        const unconfirmed = t.status === "starting" || t.status === "unresolved";
        let event: TurnEvent;
        if (ev.notAccepted && unconfirmed) {
          const errorKind = ev.error?.kind ?? "unknown";
          event = { type: "startRejected", generation: g, errorKind, provesNotAccepted: true };
        } else if (ev.cause === "processExited") {
          event = { type: "processExited", generation: g };
        } else if (ev.cause === "sessionClosed" && unconfirmed) {
          // The session closed under a send nobody confirmed: delivery is unknown (T13).
          event = { type: "transportBroken", generation: g };
        } else {
          const errorKind = ev.error?.kind;
          event = {
            type: "ended",
            generation: g,
            status: ev.status,
            ...(errorKind && { errorKind }),
          };
        }
        await turnEvent(s, io, t, event, failure ? { failure } : {});
      });
      return;
    default:
      // steer.accepted, plan.updated and diagnostics don't change the timeline in Alpha 1.
      return;
  }
}

/** The stream broke without a terminal event: T13 while starting, T18 once running. */
export async function streamBroken(host: PipelineHost, stream: TurnStream): Promise<void> {
  stream.ended = true;
  await host.step(async (s) => {
    const t = streamTurn(s, stream);
    if (t)
      await turnEvent(s, host.io, t, { type: "transportBroken", generation: stream.generation });
  });
}

function recordUsage(
  s: ThreadStep,
  host: PipelineHost,
  stream: TurnStream,
  u: TokenUsage,
  base: TokenUsage | null,
): void {
  const d = (k: "inputTokens" | "outputTokens" | "cachedInputTokens") =>
    Math.max(0, u[k] - (base?.[k] ?? 0));
  // The turn's own binding: a billing switched since the thread's last send must not change who
  // this turn's usage counts against (estimated cost and spending limits are API-key only).
  const b = streamTurn(s, stream)?.binding ?? s.thread.binding;
  s.tx.write(
    insertRow("usage_records", {
      id: randomUUID(),
      at: s.at,
      day: s.at.slice(0, 10),
      provider: b.provider,
      model: b.model,
      billing: b.billing,
      project_id: s.thread.projectId,
      thread_id: s.thread.id,
      turn_id: stream.turnId,
      input_tokens: d("inputTokens"),
      output_tokens: d("outputTokens"),
      cached_input_tokens: d("cachedInputTokens"),
      reasoning_tokens: u.reasoningTokens ?? null,
      estimated_cost_usd: base ? null : u.costUsdHint,
    }),
  );
  const usage = host.io.ports.features.usage;
  const e = { threadId: s.thread.id, turnId: stream.turnId };
  s.tx.afterCommit(() => usage.usageRecorded?.(e));
}

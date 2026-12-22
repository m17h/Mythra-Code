// Generated thread titles (PLAN.md M3.22, decisions/0007). A thread shows its first message's first
// line at once (core does that); once that first turn reaches the provider, one short model call
// here writes a short title (cleanTitle). The call is fenced like the Find run command's
// (run-find.ts): a read-only permission mode, an empty folder as its working directory, no thread
// and no `/mcp` tools, and a guard that drops the answer on any tool or request. It never blocks the turn (it
// starts after commit, on its own session), has a hard time limit, skips while paid turns are paused,
// and is tried once: any failure keeps the first-message title and is only logged. The title is
// written only while the thread's title is still the first-message one; a user rename (`titleSource:
// "user"`) wins, whenever it lands. Who writes it: the model the user chose, else title-default.ts's.
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { type engine, insertRow } from "@mythra/core";
import {
  type Billing,
  DEFAULT_TITLE_SETTINGS,
  type ModelInfo,
  ProviderId,
  type ResultOf,
  type Settings,
  type Thread,
  type ThreadId,
  type TitleSettings,
  type Turn,
} from "@mythra/protocol";
import type { NormalizedEvent, TokenUsage } from "@mythra/provider-kit";
import { findPrice, PRICING_TABLE, type PricingTable } from "@mythra/usage";
import type { Attached } from "./base.ts";
import { automaticTitleModel, type TitleModel } from "./title-default.ts";

export interface TitleOptions {
  /** Where the call's empty working folders go (under the engine's data dir). */
  scratchDir: string;
  /** A reached spending limit pauses paid turns (Q1b); a title call waits for nothing and skips. */
  budgetReached(billing: Billing): boolean;
  usageRecorded(): void;
  /** The whole call's time limit, model list included (default 30 s). */
  timeoutMs?: number;
  /** Prices to pick the cheapest model by (default: the bundled table). */
  pricing?: () => PricingTable;
}

/** What a title call runs on; `billing` is for its spending limit and usage record. */
interface Target extends TitleModel {
  billing: Billing;
  mode: string;
}

const MAX_WORDS = 7;
const MAX_CHARS = 80;
const MESSAGE_CHARS = 2_000;
/** Words a cut title must not end on: QA saw "Starting Codex sub-agent to read README.md and". */
const DANGLING =
  /^(a|an|the|and|or|but|nor|so|to|of|for|with|from|into|onto|in|on|at|by|via|as|than|then|that|this|its|their|your|our|my|&|\+)?$/i;
const END_PUNCTUATION = /[\s"'`“”‘’*.!?:;,–—-]+$/;

/**
 * The model's answer as a title: one line, no quotes, label or end punctuation; null if empty. The
 * model is asked for 3 to 6 words; a longer answer is cut at a word boundary (7 words, 80
 * characters at most) and never left ending on "and", "to" or "the".
 */
export function cleanTitle(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "");
  if (!line) return null;
  const t = line
    .replace(/^(thread\s+)?title\s*:\s*/i, "")
    .replace(/^[\s#*>"'`“”‘’-]+/, "")
    .replace(END_PUNCTUATION, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  const words = t.split(" ");
  const kept: string[] = [];
  for (const w of words) {
    if (kept.length === MAX_WORDS || [...kept, w].join(" ").length > MAX_CHARS) break;
    kept.push(w);
  }
  if (kept.length === words.length) return t;
  // One word longer than the limit (a path or a URL) is the only thing ever cut mid-word.
  if (kept.length === 0) return t.slice(0, MAX_CHARS);
  const last = () => (kept.at(-1) ?? "").replace(END_PUNCTUATION, "");
  while (kept.length > 1 && DANGLING.test(last())) kept.pop();
  return kept.join(" ").replace(END_PUNCTUATION, "") || null;
}

function prompt(message: string): string {
  return [
    "Write a title of 3 to 6 words for a coding conversation that starts with the message below.",
    "Name what the message asks for, as a complete phrase, like a short commit subject (for example",
    '"Fix the flaky login test"). Describe the request itself, not what an assistant will do: no',
    '"Starting", "Helping with" or "I will". Answer with the title alone: no quotes, no label, no',
    "punctuation at the end. Don't use any tools.",
    "",
    "Message:",
    message.slice(0, MESSAGE_CHARS),
  ].join("\n");
}

/**
 * The provider's cheapest priced model, else its default; never a hard-coded name. A model priced at
 * nothing (an OpenRouter free route, whose provider may keep prompts) is never picked on its own.
 */
export function suggestedModel(
  provider: ProviderId,
  models: readonly ModelInfo[],
  at: Date,
  table: PricingTable = PRICING_TABLE,
) {
  let best: { id: string; cost: number } | null = null;
  for (const m of models) {
    const p = findPrice(table, provider, m.pricingKey ?? m.id, at);
    if (!p) continue;
    const cost = p.input + p.output;
    if (cost <= 0) continue;
    if (!best || cost < best.cost) best = { id: m.id, cost };
  }
  return best?.id ?? models.find((m) => m.default)?.id ?? models[0]?.id ?? null;
}

export class TitleWriter {
  readonly #a: Attached;
  readonly #o: TitleOptions;
  /** Threads whose first turn was seen this run: a title is tried once, never again. */
  readonly #seen = new Set<string>();
  readonly #live = new Set<() => Promise<void>>();
  readonly #pending = new Set<Promise<void>>();

  constructor(a: Attached, o: TitleOptions) {
    this.#a = a;
    this.#o = o;
  }

  activeWork(): number {
    return this.#pending.size;
  }

  /** Core's after-commit hook. Only a top-level thread's first turn, once the provider took it. */
  turnChanged(e: engine.TurnChangedEvent): void {
    if (this.#a.closed || e.isChild || e.delivery !== "accepted") return;
    if (e.origin !== "user" && e.origin !== "queue") return;
    if (this.#seen.has(e.threadId)) return;
    this.#seen.add(e.threadId);
    const p = this.#title(e.threadId, e.turnId)
      .catch((err) => this.#a.log(`title for ${e.threadId}: failed; keeping the first line`, err))
      .finally(() => this.#pending.delete(p));
    this.#pending.add(p);
  }

  /** `titles.models`: who can write titles, with which models, and what "automatic" is right now. */
  async models(): Promise<ResultOf<"titles.models">> {
    const out: ResultOf<"titles.models">["providers"] = [];
    for (const id of ProviderId.options) {
      const models = await this.#modelsOf(id);
      if (!models) continue;
      const suggested = suggestedModel(id, models, this.#now(), this.#table());
      out.push({ provider: id, models, suggested });
    }
    const automatic = await automaticTitleModel(
      async (id) => out.find((p) => p.provider === id)?.models ?? null,
    );
    return { providers: out, automatic };
  }

  /** A ready provider that takes a read-only, tool-less call; null when it can't write titles. */
  #writer(provider: ProviderId): { mode: string; billing: Billing } | null {
    const info = this.#a.host.ports.providers.info(provider);
    const mode = info && readOnlyMode(info.capabilities.permissionModes);
    return info?.status === "ready" && mode ? { mode, billing: info.auth.billing } : null;
  }

  /** Its models, or null when it can't write titles. A list that fails counts as empty. */
  async #modelsOf(provider: ProviderId): Promise<ModelInfo[] | null> {
    if (!this.#writer(provider)) return null;
    try {
      return (await this.#a.host.ports.providers.models?.(provider)) ?? [];
    } catch (err) {
      this.#a.log(`titles: ${provider}'s models didn't load`, err);
      return [];
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.#live].map((stop) => stop()));
    await Promise.all([...this.#pending]);
  }

  async #title(threadId: ThreadId, turnId: string): Promise<void> {
    const settings = await this.#settings();
    if (!settings.enabled) return;
    const { results } = await this.#a.store.read([
      { sql: "SELECT doc FROM threads WHERE id = ?", params: [threadId] },
      {
        sql: "SELECT doc FROM turns WHERE thread_id = ? ORDER BY seq LIMIT 1",
        params: [threadId],
      },
    ]);
    const thread = parseDoc<Thread>(results[0]?.[0]);
    const first = parseDoc<Turn>(results[1]?.[0]);
    // Only the thread's first turn, and only while the first-message title stands.
    if (thread?.titleSource !== "firstMessage" || first?.id !== turnId) return;
    const message = first.input.text.trim();
    if (!message) return;
    const log = (why: string, err?: unknown) =>
      this.#a.log(`title for ${threadId}: ${why}; keeping the first line`, err);

    const title = await this.#ask(thread, settings, message, log);
    if (!title) return;
    const written = await this.#a.host.thread(threadId, (s) => {
      // A rename (or anything else) since the call started wins.
      if (s.thread.titleSource !== "firstMessage" || s.thread.title !== thread.title) return false;
      s.setGeneratedTitle(title);
      return true;
    });
    if (!written) log("the title changed meanwhile");
  }

  /** One read-only, tool-less model call, or null (logged). Never retried. */
  async #ask(
    thread: Thread,
    settings: TitleSettings,
    message: string,
    log: (why: string, err?: unknown) => void,
  ): Promise<string | null> {
    let session: engine.OpenedSession["session"] | null = null;
    let timedOut = false;
    let stopped = false;
    const stop = async () => {
      stopped = true;
      await session?.close().catch(() => {});
    };
    this.#live.add(stop);
    const timer = setTimeout(() => {
      timedOut = true;
      void stop();
    }, this.#o.timeoutMs ?? 30_000);
    const cwd = path.join(this.#o.scratchDir, `${thread.id}-${randomUUID().slice(0, 8)}`);
    let target: Target | null = null;
    let text = "";
    let usage: TokenUsage | null = null;
    let violated = false;
    try {
      const by = await this.#chosen(settings);
      const writer = by && this.#writer(by.provider);
      // Nobody can write titles right now: they're off, which isn't a failure.
      if (!by || !writer) return null;
      if (this.#o.budgetReached(writer.billing)) {
        log("skipped: paid turns are paused by a spending limit");
        return null;
      }
      target = { ...by, ...writer };
      await mkdir(cwd, { recursive: true });
      if (stopped) throw new Error("stopped before the session opened");
      session = (
        await this.#a.host.ports.providers.open({
          provider: target.provider,
          model: target.model,
          effort: null,
          permissionMode: target.mode,
          cwd,
          // A throwaway session with no thread: no runtime generation and no `/mcp` tools, and
          // ephemeral, so it never lands in the user's own provider history.
          generation: 0,
          ephemeral: true,
          onSessionEvent: () => {},
        })
      ).session;
      if (stopped) throw new Error("stopped before the message was sent");
      for await (const e of session.send({ text: prompt(message), origin: "engine" })) {
        if (guardTrips(e)) {
          violated = true;
          await stop();
        } else if (e.type === "text.delta" && e.channel === "assistant") text += e.delta;
        else if (e.type === "text.completed" && e.channel === "assistant") text = e.text;
        else if (e.type === "usage") usage = e.usage;
      }
    } catch (err) {
      log(timedOut ? "timed out" : "the call failed", err);
      return null;
    } finally {
      clearTimeout(timer);
      this.#live.delete(stop);
      await session?.close().catch(() => {});
      if (usage && target) await this.#recordUsage(thread, target, usage);
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
    if (violated) {
      log("the model reached for a tool; its answer is dropped");
      return null;
    }
    if (stopped) {
      log(timedOut ? "timed out" : "the engine stopped");
      return null;
    }
    const title = cleanTitle(text);
    if (!title) log("the answer was empty");
    return title;
  }

  /** The user's model (a provider alone: its cheapest one), else the automatic one. */
  async #chosen({ provider, model }: TitleSettings): Promise<TitleModel | null> {
    if (!provider) return automaticTitleModel((id) => this.#modelsOf(id));
    const models = model ? [] : ((await this.#modelsOf(provider)) ?? []);
    const id = model ?? suggestedModel(provider, models, this.#now(), this.#table());
    return id ? { provider, model: id } : null;
  }

  #table(): PricingTable {
    return this.#o.pricing?.() ?? PRICING_TABLE;
  }

  async #settings(): Promise<TitleSettings> {
    const s = parseDoc<Settings>(await this.#a.store.get("SELECT doc FROM settings WHERE id = 1"));
    return s?.titles ?? DEFAULT_TITLE_SETTINGS;
  }

  #now(): Date {
    return new Date(this.#a.host.ports.clock.now());
  }

  async #recordUsage(thread: Thread, t: Target, u: TokenUsage): Promise<void> {
    await this.#a.write((tx, at) => {
      tx.write(
        insertRow("usage_records", {
          id: randomUUID(),
          at,
          day: at.slice(0, 10),
          provider: t.provider,
          model: t.model,
          billing: t.billing,
          project_id: thread.projectId,
          thread_id: thread.id,
          input_tokens: u.inputTokens,
          output_tokens: u.outputTokens,
          cached_input_tokens: u.cachedInputTokens,
          reasoning_tokens: u.reasoningTokens ?? null,
          estimated_cost_usd: u.costUsdHint,
        }),
      );
      tx.afterCommit(() => this.#o.usageRecorded());
    });
  }
}

function readOnlyMode(modes: readonly { id: string; level: string }[]): string | null {
  return modes.find((m) => m.level === "readOnly")?.id ?? null;
}

function parseDoc<T>(row: { doc?: unknown } | undefined): T | null {
  return row && typeof row.doc === "string" ? (JSON.parse(row.doc) as T) : null;
}

/** A title call reads nothing and runs nothing: any tool or request drops its answer. */
function guardTrips(e: NormalizedEvent): boolean {
  return (
    e.type === "request.opened" || e.type === "request.unsupported" || e.type === "tool.started"
  );
}

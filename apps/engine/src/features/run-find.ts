// "Find run command" (PLAN.md M3.9, I-S3): suggests Run and "Before each run" commands without
// launching or installing anything. The detector reads the project's manifests; then, when the
// chosen provider offers a read-only permission mode, one cheap model turn picks from those facts.
// That turn is fenced in three ways: the read-only mode, an empty folder as its working directory
// (the project's path is never in the prompt), and a guard that closes the session on any approval
// request or any tool that isn't a read. Without a read-only mode there's no model turn at all.
// A suggestion is never applied; Morgan saves it with `runConfig.set`. Dismissals persist.
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { type engine, insertRow } from "@mythra/core";
import type { Billing, ProjectId, ProviderId, RunFind, RunFindId } from "@mythra/protocol";
import type { NormalizedEvent, TokenUsage } from "@mythra/provider-kit";
import { type Attached, loadProject, notFound, parseAll, type Tx } from "./base.ts";
import { type Detected, detectRunCommands, type RunCandidate } from "./run-detect.ts";

type Suggestion = NonNullable<RunFind["suggestion"]>;

export interface RunFindOptions {
  /** Where the model turn's empty working folders go (under the engine's data dir). */
  scratchDir: string;
  /** A reached spending limit holds the model turn on an API key (Q1b), like any paid turn. */
  budgetReached(billing: Billing): boolean;
  usageRecorded(): void;
  /** The model turn's time limit. */
  timeoutMs?: number;
}

const ALLOWED_TOOLS = new Set(["read", "search"]);

export function parseSuggestion(text: string): Suggestion | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
  const line = (x: unknown) =>
    typeof x === "string" && x.trim() !== "" && x.length <= 500 && !/[\r\n]/.test(x)
      ? x.trim()
      : null;
  const run = line(v.run);
  if (!run) return null;
  const cwd = line(v.cwd);
  const inside = cwd && !path.isAbsolute(cwd) && !cwd.split(/[\\/]/).includes("..") ? cwd : null;
  const confidence = ["low", "medium", "high"].includes(String(v.confidence))
    ? (v.confidence as Suggestion["confidence"])
    : "low";
  return {
    run,
    beforeEachRun: line(v.beforeEachRun),
    ...(inside && inside !== "." ? { cwd: inside } : {}),
    reason: typeof v.reason === "string" ? v.reason.slice(0, 400) : "Suggested by the model",
    confidence,
  };
}

function prompt(d: Detected): string {
  const found = d.candidates.length
    ? d.candidates.map((c) => `- ${c.run} (${c.confidence}): ${c.reason}`).join("\n")
    : "- none";
  return [
    "Pick the command that starts this project's app for local development, and an optional",
    "setup command to run before it. Everything you need is below. Don't use any tools and don't",
    "run anything: answer from these facts alone.",
    "",
    "Candidates a file scan found:",
    found,
    "",
    "Project files (relative paths):",
    d.facts,
    "",
    'Answer with one JSON object and nothing else: {"run": "...", "beforeEachRun": null or "...",',
    '"cwd": "." or a relative folder, "reason": "one sentence", "confidence": "low"|"medium"|"high"}',
  ].join("\n");
}

const fromCandidate = (c: RunCandidate): Suggestion => ({
  run: c.run,
  beforeEachRun: c.beforeEachRun,
  ...(c.cwd ? { cwd: c.cwd } : {}),
  reason: c.reason,
  confidence: c.confidence,
});

export class RunFinder {
  readonly #a: Attached;
  readonly #o: RunFindOptions;
  /** Model turns in flight, by find id: closing one ends it. */
  readonly #live = new Map<string, () => Promise<void>>();
  readonly #pending = new Set<Promise<void>>();

  constructor(a: Attached, o: RunFindOptions) {
    this.#a = a;
    this.#o = o;
  }

  activeWork(): number {
    return this.#pending.size;
  }

  /** Finds still searching when the engine stopped end `failed`. */
  async recover(): Promise<void> {
    const rows = parseAll<RunFind>(
      await this.#a.store.all("SELECT doc FROM run_finds WHERE status = 'finding'"),
    );
    if (rows.length === 0) return;
    await this.#a.write((tx) => {
      for (const f of rows) {
        this.#put(tx, { ...f, status: "failed", error: "The engine stopped during the search." });
      }
    });
  }

  async find(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as { projectId: ProjectId; provider: ProviderId; model: string };
    const project = await loadProject(this.#a.store, a.projectId);
    const info = this.#a.host.ports.providers.info(a.provider);
    const f: RunFind = {
      id: this.#a.host.ports.ids.next("RunFindId"),
      projectId: project.id,
      provider: a.provider,
      model: a.model,
      billing: info?.auth.billing ?? "unknown",
      status: "finding",
      createdAt: call.at,
    };
    tx.write(
      insertRow("run_finds", {
        id: f.id,
        project_id: f.projectId,
        status: f.status,
        created_at: f.createdAt,
        doc: JSON.stringify(f),
      }),
    );
    this.#publish(tx, f);
    tx.afterCommit(() => {
      const p = this.#work(f, project.path).finally(() => this.#pending.delete(p));
      this.#pending.add(p);
    });
    return { runFindId: f.id };
  }

  /** `runConfig.dismissSuggestion`: hides it for good; a new find replaces it. */
  async dismiss(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { runFindId } = call.args as { runFindId: RunFindId };
    const [f] = parseAll<RunFind>(
      await this.#a.store.all("SELECT doc FROM run_finds WHERE id = ?", [runFindId]),
    );
    if (!f) throw notFound("run find", runFindId);
    if (f.status !== "dismissed") {
      this.#put(tx, { ...f, status: "dismissed" });
      // A search still running for it stops; its answer would be dismissed anyway.
      tx.afterCommit(() => void this.#live.get(f.id)?.());
    }
    return {};
  }

  async close(): Promise<void> {
    await Promise.all([...this.#live.values()].map((stop) => stop()));
    await Promise.all([...this.#pending]);
  }

  async #work(f: RunFind, dir: string): Promise<void> {
    let next: RunFind;
    try {
      const detected = await detectRunCommands(dir);
      const model = await this.#modelTurn(f, detected).catch((err) => {
        this.#a.log(`run find ${f.id}: model turn failed`, err);
        return null;
      });
      const best = detected.candidates[0];
      const suggestion = model ?? (best ? fromCandidate(best) : null);
      next = suggestion
        ? { ...f, status: "suggested", suggestion }
        : { ...f, status: "failed", error: "No Run command found in the project's files." };
    } catch (err) {
      next = { ...f, status: "failed", error: String((err as Error)?.message ?? err) };
    }
    await this.#a.write(async (tx) => {
      const [cur] = parseAll<RunFind>(
        await this.#a.store.all("SELECT doc FROM run_finds WHERE id = ?", [f.id]),
      );
      if (cur?.status === "finding") this.#put(tx, next);
    });
  }

  /**
   * One read-only model turn, or null. Fails closed: no read-only mode, a spending hold, an
   * approval request, a tool that isn't a read, a timeout or an unreadable answer all give null.
   */
  async #modelTurn(f: RunFind, d: Detected): Promise<Suggestion | null> {
    const providers = this.#a.host.ports.providers;
    const info = providers.info(f.provider);
    const mode = info?.capabilities.permissionModes.find((m) => m.level === "readOnly");
    if (info?.status !== "ready" || !mode) return null;
    if (this.#o.budgetReached(info.auth.billing)) return null;
    const cwd = path.join(this.#o.scratchDir, `${f.id}-${randomUUID().slice(0, 8)}`);
    await mkdir(cwd, { recursive: true });
    let session: engine.OpenedSession["session"] | null = null;
    let closed = false;
    const stop = async () => {
      closed = true;
      await session?.close().catch(() => {});
    };
    this.#live.set(f.id, stop);
    const timer = setTimeout(() => void stop(), this.#o.timeoutMs ?? 90_000);
    let text = "";
    let usage: TokenUsage | null = null;
    let violated = false;
    try {
      session = (
        await providers.open({
          provider: f.provider,
          model: f.model,
          effort: null,
          permissionMode: mode.id,
          cwd,
          // A throwaway session with no thread: no runtime generation and no `/mcp` tools, and
          // ephemeral, so it never lands in the user's own provider history.
          generation: 0,
          ephemeral: true,
          onSessionEvent: () => {},
        })
      ).session;
      if (closed) return null;
      for await (const e of session.send({ text: prompt(d), origin: "engine" })) {
        if (guardTrips(e)) {
          violated = true;
          await stop();
        } else if (e.type === "text.delta" && e.channel === "assistant") text += e.delta;
        else if (e.type === "text.completed" && e.channel === "assistant") text = e.text;
        else if (e.type === "usage") usage = e.usage;
      }
    } finally {
      clearTimeout(timer);
      this.#live.delete(f.id);
      await stop();
      if (usage) await this.#recordUsage(f, usage);
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
    if (violated)
      this.#a.log(`run find ${f.id}: the model reached for a tool; its answer is dropped`);
    return violated || (closed && text === "") ? null : parseSuggestion(text);
  }

  async #recordUsage(f: RunFind, u: TokenUsage): Promise<void> {
    await this.#a.write((tx, at) => {
      tx.write(
        insertRow("usage_records", {
          id: randomUUID(),
          at,
          day: at.slice(0, 10),
          provider: f.provider,
          model: f.model,
          billing: f.billing,
          project_id: f.projectId,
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

  #put(tx: Tx, f: RunFind): void {
    tx.write({
      sql: "UPDATE run_finds SET status = ?, doc = ? WHERE id = ?",
      params: [f.status, JSON.stringify(f), f.id],
      expectChanges: 1,
    });
    this.#publish(tx, f);
  }

  #publish(tx: Tx, f: RunFind): void {
    tx.change({ op: "upsert", ref: { type: "runFind", id: f.id }, value: f }, [
      `project:${f.projectId}`,
    ]);
  }
}

/** Anything but reading is out of bounds for a find (I-S3). */
function guardTrips(e: NormalizedEvent): boolean {
  if (e.type === "request.opened" || e.type === "request.unsupported") return true;
  return e.type === "tool.started" && !ALLOWED_TOOLS.has(e.tool);
}

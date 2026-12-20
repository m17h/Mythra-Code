// A project's worktree setup command (product.md §2.1 "Before each worktree"; PLAN M2.4): run once
// in a new worktree before its first turn, through the injected spawner (mythra-spawn's Job Object
// in the app), with its output as the `tool` output of the timeline item core adds for it. Core
// decides whether it runs (trusted projects only) and what a failure means.
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import type { engine } from "@mythra/core";
import type { Env, ExitInfo, Spawner } from "@mythra/exec";
import type { ItemId, OutputId } from "@mythra/protocol";
import type { Attached } from "./base.ts";
import type { Outputs } from "./outputs.ts";

export interface WorktreeSetupOptions {
  spawner: Spawner;
  env?: Env | undefined;
  /** Default 15 minutes: installs can be slow, but nothing waits for ever. */
  timeoutMs?: number | undefined;
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
/** The log keeps this much; the rest is dropped (the command still runs to its end). */
const MAX_LOG_BYTES = 8 * 1024 * 1024;

type Request = { itemId: ItemId; cwd: string; command: string };
type Started = { outputId: OutputId; done: Promise<engine.WorktreeSetupResult> };

export class WorktreeSetups {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #o: WorktreeSetupOptions;
  readonly #live = new Set<{ stop(): void; done: Promise<unknown> }>();

  constructor(a: Attached, outputs: Outputs, o: WorktreeSetupOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#o = o;
  }

  activeWork(): number {
    return this.#live.size;
  }

  async start(req: Request): Promise<Started> {
    const outputId = this.#a.host.ports.ids.next("OutputId");
    const dir = this.#outputs.spillDir(outputId);
    mkdirSync(dir, { recursive: true });
    await this.#a.write((tx, at) =>
      this.#outputs.create(tx, {
        id: outputId,
        kind: "tool",
        sourceId: req.itemId,
        at,
        spill: true,
      }),
    );
    return { outputId, done: this.#run(outputId, path.join(dir, "setup.log"), req) };
  }

  /** Engine stop: running setups are killed (core resolves them as interrupted on next start). */
  async close(): Promise<void> {
    for (const l of this.#live) l.stop();
    await Promise.all([...this.#live].map((l) => l.done));
  }

  async #run(
    outputId: OutputId,
    logFile: string,
    req: Request,
  ): Promise<engine.WorktreeSetupResult> {
    const started = Date.now();
    const log = createWriteStream(logFile);
    let offset = 0;
    const decoder = new TextDecoder("utf-8");
    const onData = (chunk: Buffer) => {
      const text = decoder.decode(chunk, { stream: true });
      const bytes = Buffer.byteLength(text);
      if (!text || offset + bytes > MAX_LOG_BYTES) return;
      log.write(text);
      this.#outputs.append(outputId, offset, text);
      offset += bytes;
    };
    let timedOut = false;
    let info: ExitInfo;
    const entry = { stop: () => {}, done: Promise.resolve() as Promise<unknown> };
    try {
      const proc = this.#o.spawner.spawn({
        command: { kind: "shell", line: req.command },
        cwd: req.cwd,
        env: this.#o.env ?? process.env,
      });
      entry.stop = () => void proc.killTree();
      entry.done = proc.exited;
      this.#live.add(entry);
      proc.onStdout(onData);
      proc.onStderr(onData);
      const timer = setTimeout(() => {
        timedOut = true;
        void proc.killTree();
      }, this.#o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      try {
        info = await proc.exited;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      info = { kind: "error", message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.#live.delete(entry);
    }
    await new Promise<void>((done) => log.end(done));
    await this.#a
      .write((tx) => this.#outputs.end(tx, outputId))
      .catch((err) => this.#a.log("worktree setup output", err));
    this.#outputs.forget(outputId);
    const durationMs = Date.now() - started;
    if (info.kind === "error") return { status: "errored", durationMs, message: info.message };
    if (timedOut) return { status: "timedOut", durationMs };
    const code = info.code ?? undefined;
    return {
      status: code === 0 ? "ok" : "failed",
      durationMs,
      ...(code === undefined ? {} : { exitCode: code }),
    };
  }
}

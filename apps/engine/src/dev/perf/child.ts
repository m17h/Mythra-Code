// The harness's side of its engine process (engine.ts): started per run, asked over Node's IPC
// channel, and stopped by asking it to exit.
import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { EngineOp, EngineReply } from "./messages.ts";
import type { Ask } from "./scenarios.ts";

export class EngineProcess {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  readonly ready: Promise<unknown>;
  #next = 1;
  readonly #waiting = new Map<number, { done(v: unknown): void; fail(e: Error): void }>();

  /** `version` is the shell's: it attaches to an engine of its own version. */
  constructor(home: string, run: string, version: string) {
    this.child = spawn(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        fileURLToPath(new URL("./engine.ts", import.meta.url)),
      ],
      {
        env: {
          ...process.env,
          MYTHRA_HOME: home,
          MYTHRA_PERF_RUN: run,
          MYTHRA_PERF_VERSION: version,
        },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      },
    );
    this.exited = new Promise((done) => this.child.once("exit", done));
    this.ready = new Promise((done, fail) => this.#waiting.set(0, { done, fail }));
    this.child.on("message", (m: EngineReply) => {
      const w = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      if (m.ok) w?.done(m.value);
      else w?.fail(new Error(m.error));
    });
    void this.exited.then((code) => {
      for (const w of this.#waiting.values()) w.fail(new Error(`the engine exited (${code})`));
      this.#waiting.clear();
    });
  }

  readonly ask: Ask = <T>(op: EngineOp) => {
    const id = this.#next++;
    return new Promise<T>((done, fail) => {
      this.#waiting.set(id, { done: done as (v: unknown) => void, fail });
      this.child.send({ ...op, id }, (err) => err && fail(err)); // it may have stopped already
    });
  };

  /** Asks it to stop; only one that ignores that is killed, by its handle. */
  async stop(limitMs: number): Promise<void> {
    if (this.child.exitCode === null && this.child.connected) {
      this.ask({ op: "exit" }).catch(() => {});
    }
    const limit = new Promise<"limit">((r) => setTimeout(() => r("limit"), limitMs).unref());
    if ((await Promise.race([this.exited, limit])) === "limit") {
      console.log("perf: the engine didn't stop; killing it");
      this.child.kill();
      await this.exited;
    }
  }
}

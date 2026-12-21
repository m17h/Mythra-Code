// The 1.x import as a core feature (PLAN M7.1, decisions/0010; protocol.md §5.3c): on the first
// start that finds 1.x's data it imports by itself, once, in the background; `oldData.import` runs
// it again for what isn't here yet. One run at a time. The `oldData` topic carries its status and
// report. Engines without a 1.x folder (tests, by default) have none of this.
import { existsSync } from "node:fs";
import { type V1Reader, v1DbPath } from "@mythra/import-v1";
import type { OldDataStatus } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { EngineError } from "../engine/errors.ts";
import type { CommandCall, FeaturePort, FeatureTopicRead } from "../engine/ports.ts";
import { iso } from "../engine/support.ts";
import { Tx } from "../engine/tx.ts";
import { beginRun, type RunOptions, runImport } from "./run.ts";
import { hasRun, markInterrupted, type RunReport, readStatus } from "./status.ts";

export interface OldDataOptions {
  /** 1.x's data folder (`defaultV1Dir()` from @mythra/import-v1). */
  dir: string;
  /** Import by itself on the first start that finds 1.x's data (default true). */
  auto?: boolean;
  /** The reading thread's entry when bundled. */
  workerUrl?: URL;
  /** Compare folders without case (default: Windows and macOS). */
  caseless?: boolean;
  /** How long to wait for a lock 1.x holds before the copy gives up. */
  busyTimeoutMs?: number;
}

/** At most one progress publish this often; the start and the end always publish. */
const PROGRESS_MS = 500;

export class OldDataImport implements FeaturePort {
  readonly #core: EngineCore;
  readonly #o: OldDataOptions;
  readonly #run: RunOptions;
  #running: Promise<void> | null = null;
  #starting = false;
  #live: RunReport | null = null;
  #reader: V1Reader | null = null;
  #closed = false;
  #lastPublish = 0;

  constructor(core: EngineCore, o: OldDataOptions, scratchDir: string) {
    this.#core = core;
    this.#o = o;
    this.#run = {
      dir: o.dir,
      scratchDir,
      workerUrl: o.workerUrl,
      caseless: o.caseless,
      busyTimeoutMs: o.busyTimeoutMs,
    };
  }

  /** The run going on now, for tests and shutdown; resolved when none is. */
  idle(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  async attach(): Promise<void> {
    await markInterrupted(this.#core.store, iso(this.#core.ports.clock.now()));
    if (this.#o.auto === false || !existsSync(v1DbPath(this.#o.dir))) return;
    if (await hasRun(this.#core.store)) return;
    await this.#start();
  }

  async command(call: CommandCall, tx: Tx): Promise<unknown> {
    if (call.method !== "oldData.import") {
      throw new EngineError("CAPABILITY_UNSUPPORTED", `${call.method} isn't supported`);
    }
    if (!existsSync(v1DbPath(this.#o.dir))) {
      throw new EngineError("INVALID_STATE", "Mythra Code 1.x's data isn't on this computer.");
    }
    const started = this.#running === null && !this.#starting;
    if (started) tx.afterCommit(() => this.#start());
    return { started };
  }

  async topic(): Promise<FeatureTopicRead> {
    return { snapshot: { status: await this.#status() }, interest: ["oldData"] };
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#reader?.close();
    await this.#running?.catch(() => {});
  }

  #status(): Promise<OldDataStatus> {
    return readStatus(this.#core.store, this.#core.hostId, this.#o.dir, this.#live);
  }

  /** Records the run, then runs it in the background. */
  async #start(): Promise<void> {
    if (this.#running || this.#starting || this.#closed) return;
    this.#starting = true;
    let id: string;
    try {
      id = await beginRun(this.#core, this.#run);
    } catch (err) {
      this.#core.log("1.x import: can't record the run", err);
      return;
    } finally {
      this.#starting = false;
    }
    this.#live = null;
    this.#running = runImport(
      this.#core,
      this.#run,
      {
        stopped: () => this.#closed,
        opened: (reader) => {
          this.#reader = reader;
        },
        progress: (report, final) => {
          this.#live = final ? null : report;
          const now = this.#core.ports.clock.now();
          if (!final && now - this.#lastPublish < PROGRESS_MS) return;
          this.#lastPublish = now;
          void this.#publish();
        },
      },
      id,
    )
      .catch((err) => this.#core.log("1.x import failed", err))
      .finally(() => {
        this.#running = null;
        this.#live = null;
        this.#reader = null;
        void this.#publish();
      });
  }

  async #publish(): Promise<void> {
    if (this.#closed) return;
    try {
      const value = await this.#status();
      const tx = new Tx();
      tx.change({ op: "upsert", ref: { type: "oldDataStatus", id: value.hostId }, value }, [
        "oldData",
      ]);
      if (!this.#closed) await this.#core.commit(tx);
    } catch (err) {
      this.#core.log("1.x import: status publish failed", err);
    }
  }
}

// One `cursor-agent acp` process. Each session gets its own, started in the session's folder,
// because Cursor loads rules, skills and sub-agents from the process's working folder rather than
// the session's. The catalog read gets one in an empty folder of Mythra's.
// quirk: CURSOR-013
import type { ExitInfo, ProcessLauncher, ProviderProcess } from "@mythra/provider-kit";
import { isProviderError, ProviderError } from "@mythra/provider-kit";
import { AcpConnection } from "./connection.ts";
import { isObject, type JsonObject } from "./wire.ts";

export const ACP_PROTOCOL_VERSION = 1;

export interface AcpSpec {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  launcher: ProcessLauncher;
}

/** Where a process's frames, stderr and exit go (the session, once it exists). */
export interface AcpSink {
  onFrame(dir: "in" | "out", data: unknown): void;
  onStderr(text: string): void;
  /** `cause` is set when Mythra retired the process because a write failed. */
  onExit(info: ExitInfo, stderrTail: string, cause: string | null): void;
}

export interface AgentInfo {
  loadSession: boolean;
  images: boolean;
}

export class AcpProcess {
  readonly proc: ProviderProcess;
  readonly rpc: AcpConnection;
  readonly exited: Promise<ExitInfo>;
  sink: AcpSink | null = null;
  #stopping = false;
  #retired: string | null = null;

  constructor(spec: AcpSpec) {
    this.proc = spec.launcher.spawn({
      command: spec.command,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
      onStderr: (text) => this.sink?.onStderr(text),
    });
    this.rpc = new AcpConnection({
      proc: this.proc,
      tap: (dir, data) => this.sink?.onFrame(dir, data),
      onFrame: () => {},
      onWriteError: (err) => this.#retire(err),
    });
    this.exited = this.#pump();
  }

  get alive(): boolean {
    return !this.rpc.closed && !this.proc.hasExited();
  }

  /** Set when Mythra ended the process; an exit without it is a crash. */
  get stopping(): boolean {
    return this.#stopping;
  }

  async #pump(): Promise<ExitInfo> {
    for await (const line of this.proc.lines) {
      try {
        this.rpc.handle(line);
      } catch (err) {
        // One line Mythra can't handle must not stop the reading: the turn would never end.
        this.sink?.onStderr(`Mythra couldn't handle a line: ${String(err)}`);
      }
    }
    const info = await this.proc.exited;
    this.rpc.close(info.spawnError ?? `exit ${info.code ?? info.signal}`);
    this.sink?.onExit(info, this.proc.stderrTail(), this.#retired);
    return info;
  }

  /**
   * A write Cursor didn't take within its deadline means it stopped reading, and what it did with
   * the line is unknown: every waiting request fails with that cause first, then the process is
   * killed, and its exit ends the turn. A write to a stdin that's already gone is left to the exit
   * itself.
   * quirk: CURSOR-023
   */
  #retire(err: unknown): void {
    if (this.#retired !== null || !isProviderError(err, "writeTimeout")) return;
    this.#retired = `Cursor stopped reading its input (${(err as Error).message})`;
    this.rpc.close(this.#retired);
    this.proc.kill();
  }

  /**
   * The handshake. The client offers no file system or terminal, so Cursor does that work itself
   * under its own permission checks, and opts into the parameterized model picker. It never calls
   * `authenticate`, which can open a browser: a signed-out CLI is reported, not signed in.
   * quirk: CURSOR-003, CURSOR-019
   */
  async initialize(clientVersion: string): Promise<AgentInfo> {
    const r = await this.rpc.request<JsonObject>("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        _meta: { parameterizedModelPicker: true },
      },
      clientInfo: { name: "Mythra Code", version: clientVersion },
    });
    if (r.protocolVersion !== ACP_PROTOCOL_VERSION) {
      throw new ProviderError(
        "protocol",
        `Cursor speaks ACP version ${String(r.protocolVersion)}; Mythra speaks ${ACP_PROTOCOL_VERSION}.`,
      );
    }
    const caps = isObject(r.agentCapabilities) ? r.agentCapabilities : {};
    const prompt = isObject(caps.promptCapabilities) ? caps.promptCapabilities : {};
    return { loadSession: caps.loadSession === true, images: prompt.image === true };
  }

  /**
   * Ends the process. Closing stdin doesn't end `cursor-agent acp`, so after a short grace the
   * child we started is killed (the whole tree, under mythra-spawn).
   * quirk: CURSOR-014
   */
  async shutdown(graceMs = 500): Promise<void> {
    this.#stopping = true;
    this.proc.endInput();
    const timeout = (ms: number) =>
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref());
    if ((await Promise.race([this.exited, timeout(graceMs)])) === "timeout") {
      this.proc.kill();
      await Promise.race([this.exited, timeout(5_000)]);
    }
  }
}

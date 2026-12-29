// One `codex app-server` process: the handshake, the connection, and routing of every frame to
// the session that owns its thread. Several sessions share a runtime when their profiles match.
import type { AuthSource } from "@mythra/protocol";
import {
  type ExitInfo,
  type ProcessLauncher,
  ProviderError,
  type ProviderProcess,
} from "@mythra/provider-kit";
import {
  type AccountInfo,
  accountFromRead,
  parseRateLimits,
  type RateLimits,
  signedOutByUpdate,
} from "./account.ts";
import { RpcConnection } from "./connection.ts";
import type { RequestId } from "./generated/index.ts";
import { type Frame, isObject, type JsonObject, SHARED_FORBIDDEN, str } from "./wire.ts";

export interface RuntimeProfile {
  /** Runtimes are shared only between profiles with the same key. */
  key: string;
  command: string;
  args: readonly string[];
  /**
   * The folder the process starts in: an empty one of Mythra's own, never the profile or a
   * project, since Codex treats it as a writable root for `command/exec`. Each thread names its
   * own folder in its params. quirk: CODEX-057
   */
  cwd: string;
  env: Record<string, string>;
  launcher: ProcessLauncher;
  shared: boolean;
  clientVersion: string;
  /** The CODEX_HOME it runs with, so a limits push says which sign-in it is (M3.38). */
  home?: string;
}

/** What a session receives from its runtime. */
export interface RuntimeSink {
  onFrame(dir: "in" | "out", data: unknown): void;
  onExit(info: ExitInfo, stderrTail: string): void;
  onAccount?(auth: AuthSource | null): void;
  onStderr?(text: string): void;
}

export interface RuntimeHealth {
  /** `configWarning`s, shown once in settings, never in a transcript. quirk: CODEX-026 */
  configWarnings: string[];
  rateLimits: RateLimits | null;
  /** Diagnostics that named no thread. quirk: CODEX-014 */
  runtimeNotices: string[];
}

let generations = 0;

export class CodexRuntime {
  /** Distinguishes this process from earlier ones, whose request ids it reuses. quirk: CODEX-009 */
  readonly generation = ++generations;
  readonly profile: RuntimeProfile;
  readonly proc: ProviderProcess;
  readonly rpc: RpcConnection;
  readonly exited: Promise<ExitInfo>;
  readonly health: RuntimeHealth = { configWarnings: [], rateLimits: null, runtimeNotices: [] };
  readonly startedAt = Date.now();
  /** How a sign-in started on this process ended, set by the one that started it. */
  onLogin: ((p: JsonObject) => void) | null = null;
  /** Rate-limit pushes, set by the supervisor. */
  onRateLimits: ((r: RateLimits) => void) | null = null;
  version = "";
  codexHome = "";
  account: AccountInfo | null = null;
  /** Set when Mythra asked it to stop; an exit without it is a crash. */
  stopping = false;
  readonly #sinks = new Map<string, RuntimeSink>();
  /** Threads this process has loaded, with the binding they were loaded with. quirk: CODEX-011 */
  readonly #loaded = new Map<string, string>();
  readonly #exitListeners: ((info: ExitInfo) => void)[] = [];

  constructor(profile: RuntimeProfile) {
    this.profile = profile;
    this.proc = profile.launcher.spawn({
      command: profile.command,
      args: profile.args,
      cwd: profile.cwd,
      env: profile.env,
      onStderr: (text) => this.#onStderr(text),
    });
    this.rpc = new RpcConnection({
      proc: this.proc,
      onFrame: (frame, data, owner) => this.#route(frame, data, owner),
      tap: (dir, data, owner) => {
        if (dir === "in" && owner && typeof owner === "object" && "onFrame" in owner) {
          (owner as RuntimeSink).onFrame("in", data);
        }
      },
      ...(profile.shared ? { forbidden: SHARED_FORBIDDEN } : {}),
    });
    this.exited = this.#pump();
  }

  async #pump(): Promise<ExitInfo> {
    for await (const line of this.proc.lines) {
      try {
        this.rpc.handle(line);
      } catch (err) {
        // One line Mythra can't handle must not stop the reading for every session here.
        this.health.runtimeNotices.push(`couldn't handle a line: ${String(err)}`);
      }
    }
    const info = await this.proc.exited;
    this.rpc.close(info.spawnError ?? `Codex exited (code ${info.code ?? info.signal})`);
    // The supervisor records the crash before sessions release their leases.
    for (const l of this.#exitListeners) l(info);
    for (const sink of [...this.#sinks.values()]) sink.onExit(info, this.proc.stderrTail());
    this.#sinks.clear();
    return info;
  }

  /**
   * `initialize` must opt into the experimental API, then `initialized`; then the account.
   * quirk: CODEX-037
   */
  async start(): Promise<void> {
    const init = await this.rpc.request<JsonObject>("initialize", {
      clientInfo: {
        name: "mythra_code",
        title: "Mythra Code",
        version: this.profile.clientVersion,
      },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    this.version = str(init.userAgent)?.match(/\/(\d+\.\d+\.\d+[^\s(]*)/)?.[1] ?? "unknown";
    this.codexHome = str(init.codexHome) ?? "";
    this.rpc.notify("initialized");
    await this.readAccount();
  }

  async readAccount(): Promise<AccountInfo> {
    this.account = accountFromRead(await this.rpc.request("account/read", { refreshToken: false }));
    return this.account;
  }

  /**
   * The config a thread in this folder would have: the user's own and a trusted project's. It holds
   * their MCP servers' env, so it belongs to no session: a session's frames can be recorded.
   * quirk: CODEX-071
   */
  async ownConfig(cwd: string): Promise<JsonObject> {
    const params = { includeLayers: false, cwd };
    const { config } = await this.rpc.request<JsonObject>("config/read", params);
    if (!isObject(config)) {
      throw new ProviderError("protocol", "Codex didn't say which MCP servers it would start.");
    }
    return config;
  }

  request<T>(method: string, params: JsonObject, owner: RuntimeSink | null = null): Promise<T> {
    return this.rpc.request<T>(method, params, owner);
  }

  get alive(): boolean {
    return !this.rpc.closed && !this.proc.hasExited();
  }

  attach(threadId: string, sink: RuntimeSink, binding: string): void {
    this.#sinks.set(threadId, sink);
    this.#loaded.set(threadId, binding);
  }

  detach(threadId: string): void {
    this.#sinks.delete(threadId);
  }

  get attached(): number {
    return this.#sinks.size;
  }

  /** The binding a thread was loaded with in this process, if it's loaded. */
  loadedBinding(threadId: string): string | undefined {
    return this.#loaded.get(threadId);
  }

  onExit(listener: (info: ExitInfo) => void): void {
    this.#exitListeners.push(listener);
  }

  /** Ends the process: stdin EOF, then a grace, then kill (only this child we own). */
  async shutdown(graceMs = 2_000): Promise<void> {
    this.stopping = true;
    this.proc.endInput();
    const timeout = (ms: number) =>
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref());
    if ((await Promise.race([this.proc.exited, timeout(graceMs)])) === "timeout") {
      this.proc.kill();
      await Promise.race([this.proc.exited, timeout(5_000)]);
    }
  }

  #onStderr(text: string): void {
    for (const sink of this.#sinks.values()) sink.onStderr?.(text);
  }

  #route(frame: Frame, data: unknown, owner: unknown): void {
    if (owner && typeof owner === "object" && "onFrame" in owner) {
      (owner as RuntimeSink).onFrame("out", data);
      return;
    }
    if (frame.kind !== "notification" && frame.kind !== "request") return;
    const p = frame.params;
    const threadId = str(p.threadId) ?? str(p.conversationId);
    if (threadId) {
      // Any notification naming a thread means this process has it loaded. quirk: CODEX-011
      if (frame.kind === "notification" && frame.method === "thread/closed")
        this.#loaded.delete(threadId);
      else if (!this.#loaded.has(threadId)) this.#loaded.set(threadId, "");
      const sink = this.#sinks.get(threadId);
      if (sink) {
        sink.onFrame("out", data);
        return;
      }
    }
    if (frame.kind === "request") {
      // Nobody can show it, so it's refused, never left hanging. quirk: CODEX-008, CODEX-014
      this.#refuse(frame.id, frame.method);
      return;
    }
    this.#runtimeNotification(frame.method, p);
  }

  #refuse(id: RequestId, method: string): void {
    this.health.runtimeNotices.push(`refused ${method} request`);
    void this.rpc.respondError(id, `Mythra can't handle "${method}" here.`).catch(() => {});
  }

  #runtimeNotification(method: string, p: JsonObject): void {
    switch (method) {
      case "configWarning": {
        const text = [str(p.summary), str(p.details)].filter(Boolean).join(": ");
        if (!this.health.configWarnings.includes(text)) this.health.configWarnings.push(text);
        return;
      }
      case "account/rateLimits/updated": {
        const r = parseRateLimits(p);
        this.health.rateLimits = r;
        this.onRateLimits?.(r);
        return;
      }
      case "account/updated":
      case "account/login/completed": {
        if (method === "account/login/completed") this.onLogin?.(p);
        // Sign-out is `authMode: null`; anything else is confirmed by reading the account.
        // quirk: CODEX-027
        if (method === "account/updated" && signedOutByUpdate(p)) {
          this.account = { auth: null, type: null, planType: null };
          this.#announce(null);
          return;
        }
        void this.readAccount()
          .then((a) => this.#announce(a.auth))
          .catch(() => {});
        return;
      }
      case "warning":
      case "deprecationNotice":
        this.health.runtimeNotices.push(str(p.message) ?? str(p.summary) ?? method);
        return;
      default:
        return;
    }
  }

  #announce(auth: AuthSource | null): void {
    for (const sink of this.#sinks.values()) sink.onAccount?.(auth);
  }
}

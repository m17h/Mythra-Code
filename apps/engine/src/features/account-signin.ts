// Signing an extra account in (M3.38, decisions/0013): the provider's own login (`claude auth login
// --claudeai`, `codex login`) runs in a terminal with the account's folder variable set, so the user
// signs in on the provider's own page and Mythra never sees a password. It is never an API-key
// login. The terminal is driven like the user terminal (`terminal.input`, `terminal.resize`,
// `terminal.close`) and its text is on the `output` topic. When the login exits, that account is
// detected again and the providers topic shows the result.
import type { engine } from "@mythra/core";
import { type PtyLoader, type TerminalEvent, TerminalManager } from "@mythra/exec";
import type { ProviderId } from "@mythra/protocol";
import { type Attached, EngineError, type Tx } from "./base.ts";
import type { Outputs } from "./outputs.ts";

export interface SignInOptions {
  loadPty?: PtyLoader;
  /** Detects the account again and publishes the providers (compose's `accountChanged`). */
  changed?: (provider: ProviderId, accountId: string) => Promise<void>;
}

interface Live {
  terminalId: string;
  outputId: string;
  provider: ProviderId;
  accountId: string;
  managerId: string | null;
  ended: boolean;
  limit?: ReturnType<typeof setTimeout>;
}

/**
 * A browser sign-in can wait forever. One nobody finishes in this long is asked to stop (Ctrl+C),
 * so an abandoned one doesn't keep the engine from idling. quirk: CLAUDE-009
 */
const SIGN_IN_LIMIT_MS = 10 * 60_000;

export class AccountSignIns {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #o: SignInOptions;
  readonly #manager: TerminalManager;
  readonly #live = new Map<string, Live>();
  readonly #byManagerId = new Map<string, string>();

  constructor(a: Attached, outputs: Outputs, o: SignInOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#o = o;
    this.#manager = new TerminalManager({
      ...(o.loadPty ? { loadPty: o.loadPty } : {}),
      log: (message, err) => a.log(message, err),
    });
    this.#manager.on((e) => this.#onEvent(e));
  }

  owns(terminalId: unknown): boolean {
    return typeof terminalId === "string" && this.#live.has(terminalId);
  }

  async start(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as { provider: ProviderId; accountId: string; cols: number; rows: number };
    const accounts = this.#a.host.ports.providers.accounts;
    if (!accounts?.supports(a.provider)) {
      throw new EngineError("INVALID_PARAMS", "This provider runs one sign-in only.");
    }
    const cmd = accounts.signIn(a.provider, a.accountId);
    if (!cmd) {
      throw new EngineError(
        "INVALID_PARAMS",
        "Only an extra account signs in here. Your own sign-in stays as it is.",
      );
    }
    const ready = await this.#manager.available();
    if (!ready.ok) throw new EngineError("CAPABILITY_UNSUPPORTED", ready.error);
    // One sign-in per account at a time: a new one replaces the last.
    for (const l of this.#live.values()) {
      if (l.provider === a.provider && l.accountId === a.accountId) this.#stop(l, tx);
    }
    const ids = this.#a.host.ports.ids;
    const live: Live = {
      terminalId: ids.next("TerminalId"),
      outputId: ids.next("OutputId"),
      provider: a.provider,
      accountId: a.accountId,
      managerId: null,
      ended: false,
    };
    this.#outputs.create(tx, {
      id: live.outputId as never,
      kind: "terminal",
      sourceId: live.terminalId,
      at: call.at,
      spill: false,
    });
    this.#live.set(live.terminalId, live);
    tx.afterCommit(() => {
      void this.#spawn(live, cmd, a.cols, a.rows);
    });
    return { terminalId: live.terminalId, outputId: live.outputId };
  }

  close(call: engine.CommandCall, tx: Tx): unknown {
    const live = this.#live.get((call.args as { terminalId: string }).terminalId);
    if (live) this.#stop(live, tx);
    return {};
  }

  stream(method: string, params: unknown): void {
    const p = params as { terminalId: string; data?: string; cols?: number; rows?: number };
    const mid = this.#live.get(p.terminalId)?.managerId;
    if (!mid) return;
    if (method === "terminal.input" && p.data !== undefined) this.#manager.input(mid, p.data);
    else if (method === "terminal.resize" && p.cols && p.rows) {
      this.#manager.resize(mid, p.cols, p.rows);
    }
  }

  /** A sign-in waiting for the user keeps the engine from idling. */
  activeWork(): number {
    let n = 0;
    for (const l of this.#live.values()) if (!l.ended) n++;
    return n;
  }

  dispose(): void {
    for (const l of this.#live.values()) clearTimeout(l.limit);
    this.#manager.dispose();
  }

  async #spawn(
    live: Live,
    cmd: { file: string; args: string[]; env: Record<string, string>; cwd: string },
    cols: number,
    rows: number,
  ): Promise<void> {
    if (this.#a.closed || live.ended) return;
    try {
      const st = await this.#manager.open({
        cwd: cmd.cwd,
        cols,
        rows,
        shell: { file: cmd.file, args: cmd.args },
        env: cmd.env,
      });
      live.managerId = st.id;
      this.#byManagerId.set(st.id, live.terminalId);
      live.limit = setTimeout(() => {
        if (!live.ended) this.#manager.input(st.id, "\u0003");
      }, SIGN_IN_LIMIT_MS);
      live.limit.unref?.();
      this.#outputs.attachReader(live.outputId as never, {
        tail: (max) => {
          const b = this.#manager.scrollback(st.id);
          const buf = Buffer.from(b.text, "utf8");
          const text = buf.length > max ? buf.subarray(buf.length - max).toString("utf8") : b.text;
          return { text, size: b.size, retainedFrom: b.retainedFrom };
        },
      });
    } catch (err) {
      this.#a.log(`account sign-in didn't start: ${(err as Error).message}`);
      await this.#ended(live);
    }
  }

  #onEvent(e: TerminalEvent): void {
    if (e.type === "links") return;
    const mid = e.type === "output" ? e.terminalId : e.terminal.id;
    const id = this.#byManagerId.get(mid);
    const live = id ? this.#live.get(id) : undefined;
    if (!live) return;
    if (e.type === "output") this.#outputs.append(live.outputId as never, e.offset, e.data);
    else if (e.terminal.status === "exited") void this.#ended(live);
  }

  /** The login exited: its output ends, and the account is read again whatever the outcome. */
  async #ended(live: Live): Promise<void> {
    clearTimeout(live.limit);
    if (live.ended) return;
    live.ended = true;
    await this.#a
      .write((tx) => this.#outputs.end(tx, live.outputId as never))
      .catch((err) => this.#a.log("account sign-in: ending its output failed", err));
    await this.#o
      .changed?.(live.provider, live.accountId)
      .catch((err) => this.#a.log("account sign-in: detecting the account failed", err));
  }

  #stop(live: Live, tx: Tx): void {
    clearTimeout(live.limit);
    this.#live.delete(live.terminalId);
    if (!live.ended) {
      live.ended = true;
      this.#outputs.end(tx, live.outputId as never);
    }
    const mid = live.managerId;
    tx.afterCommit(() => {
      if (mid) {
        this.#byManagerId.delete(mid);
        this.#manager.close(mid);
      }
      this.#outputs.forget(live.outputId as never);
      void this.#o
        .changed?.(live.provider, live.accountId)
        .catch((err) => this.#a.log("account sign-in: detecting the account failed", err));
    });
  }
}

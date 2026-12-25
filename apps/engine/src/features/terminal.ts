// The optional user terminal (PLAN.md M3.13, lifecycle.md §7): a pty running the user's shell in
// the thread's checkout. Output streams on the `output` topic; link detection for terminals runs
// in the client (protocol.md §5.8). Input and resize are stream commands: no receipt, dropped
// silently when the terminal is gone.
import type { engine } from "@mythra/core";
import { type Env, type PtyLoader, type TerminalEvent, TerminalManager } from "@mythra/exec";
import type { Settings, TerminalSession, ThreadId } from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  loadThread,
  notFound,
  parseAll,
  type Tx,
  workDir,
} from "./base.ts";
import type { Outputs } from "./outputs.ts";
import { ptyReader, streamToPty } from "./pty.ts";

export interface TerminalOptions {
  loadPty?: PtyLoader;
  env?: Env;
  homeDir?: string;
}

interface Live {
  session: TerminalSession;
  managerId: string | null;
  /** Typed before the shell was there; it gets it first. */
  typed: string;
  /** Holds the checkout's shared lease while open; released once at the end. */
  leased: boolean;
}

const ENDED: readonly TerminalSession["status"][] = ["exited", "closed"];

export class Terminals {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #manager: TerminalManager;
  readonly #live = new Map<string, Live>();
  readonly #byManagerId = new Map<string, string>();

  constructor(a: Attached, outputs: Outputs, o: TerminalOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#manager = new TerminalManager({
      ...(o.loadPty ? { loadPty: o.loadPty } : {}),
      ...(o.env ? { env: o.env } : {}),
      ...(o.homeDir ? { homeDir: o.homeDir } : {}),
      log: (message, err) => a.log(message, err),
    });
    this.#manager.on((e) => this.#onEvent(e));
  }

  /** No terminal outlives its engine: at the next start the ones it left, ended ones too, are closed. */
  async recover(): Promise<void> {
    const rows = parseAll<TerminalSession>(
      await this.#a.store.all(
        "SELECT doc FROM terminal_sessions WHERE status IN ('opening', 'open', 'exited')",
      ),
    );
    if (rows.length === 0) return;
    await this.#a.write((tx) => {
      for (const t of rows) this.#put(tx, { ...t, status: "closed" }, false);
      tx.write({
        sql: "UPDATE outputs SET ended = 1 WHERE source_kind = 'terminal' AND ended = 0",
      });
    });
  }

  async open(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as { threadId: ThreadId; cols: number; rows: number };
    const ctx = await loadThread(this.#a.store, a.threadId);
    const ready = await this.#manager.available();
    if (!ready.ok) throw new EngineError("CAPABILITY_UNSUPPORTED", ready.error);
    const settings = await this.#settings();
    const shellFile = settings?.terminal.shell?.trim();
    const ids = this.#a.host.ports.ids;
    const session: TerminalSession = {
      id: ids.next("TerminalId"),
      threadId: ctx.thread.id,
      checkoutId: ctx.checkout?.id ?? null,
      cwd: workDir(ctx),
      shell: shellFile || "default",
      cols: a.cols,
      rows: a.rows,
      status: "opening",
      outputId: ids.next("OutputId"),
    };
    this.#outputs.create(tx, {
      id: session.outputId,
      kind: "terminal",
      sourceId: session.id,
      at: call.at,
      spill: false,
    });
    this.#put(tx, session, true);
    this.#live.set(session.id, { session, managerId: null, typed: "", leased: false });
    tx.afterCommit(() => this.#spawn(session.id, shellFile || null));
    return { terminalId: session.id, outputId: session.outputId };
  }

  async close(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { terminalId } = call.args as { terminalId: string };
    const live = this.#live.get(terminalId);
    if (!live) {
      const [row] = parseAll<TerminalSession>(
        await this.#a.store.all("SELECT doc FROM terminal_sessions WHERE id = ?", [terminalId]),
      );
      if (!row) throw notFound("terminal", terminalId);
      return {}; // already ended
    }
    const next: TerminalSession = { ...live.session, status: "closed" };
    this.#outputs.end(tx, next.outputId);
    live.session = this.#put(tx, next, false, this.#outputs.routes(next.outputId));
    this.#live.delete(terminalId);
    const mid = live.managerId;
    tx.afterCommit(() => {
      if (mid) {
        this.#byManagerId.delete(mid);
        this.#manager.close(mid);
      }
      this.#outputs.forget(next.outputId);
      this.#release(live);
    });
    return {};
  }

  /** Open terminals keep the engine from idling (§10.1). */
  activeWork(): number {
    let n = 0;
    for (const l of this.#live.values()) if (!ENDED.includes(l.session.status)) n++;
    return n;
  }

  stream(method: string, params: unknown): void {
    const p = params as { terminalId: string; data?: string; cols?: number; rows?: number };
    const live = this.#live.get(p.terminalId);
    if (live?.session.status === "opening" && !live.managerId) {
      // The window is there before the shell: what it says now is kept for the start.
      if (p.data) live.typed += p.data;
      if (p.cols && p.rows) live.session = { ...live.session, cols: p.cols, rows: p.rows };
      return;
    }
    streamToPty(this.#manager, live?.managerId, method, params);
  }

  async dispose(): Promise<void> {
    this.#manager.dispose();
  }

  async #settings(): Promise<Settings | null> {
    const row = await this.#a.store.get<{ doc: string }>("SELECT doc FROM settings WHERE id = 1");
    return row ? (JSON.parse(row.doc) as Settings) : null;
  }

  async #spawn(id: string, shellFile: string | null): Promise<void> {
    const live = this.#live.get(id);
    if (!live || this.#a.closed) return;
    const s = live.session;
    if (s.checkoutId) {
      // A shared hold on the checkout, so an op that would remove it knows the terminal is there.
      const held = await this.#a.host
        .lease({ threadId: s.threadId, op: { type: "sharedAcquire", kind: "terminal" } })
        .catch((err) => this.#a.log(`terminal ${id}: shared lease`, err));
      live.leased = !!held?.ok;
      if (live.session.status === "closed" || !this.#live.has(id)) {
        this.#release(live); // closed while the lease was being taken
        return;
      }
    }
    try {
      const st = await this.#manager.open({
        cwd: s.cwd,
        cols: live.session.cols,
        rows: live.session.rows,
        checkoutKey: s.checkoutId,
        ...(shellFile ? { shell: { file: shellFile } } : {}),
      });
      live.managerId = st.id;
      this.#byManagerId.set(st.id, id);
      this.#outputs.attachReader(s.outputId, ptyReader(this.#manager, st.id));
      if (live.typed) this.#manager.input(st.id, live.typed);
      await this.#update(id, { status: "open", shell: st.shell });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#a.log(`terminal ${id} didn't open: ${message}`);
      // The user reads why where the shell would have been.
      const text = `${message}\r\n`;
      const size = Buffer.byteLength(text);
      this.#outputs.attachReader(s.outputId, { tail: () => ({ text, size, retainedFrom: 0 }) });
      this.#outputs.append(s.outputId, 0, text);
      await this.#end(id, { status: "exited", exitCode: -1 });
    }
  }

  #onEvent(e: TerminalEvent): void {
    if (e.type === "links") return; // the client detects terminal links (protocol.md §5.8)
    const mid = e.type === "output" ? e.terminalId : e.terminal.id;
    const id = this.#byManagerId.get(mid);
    const live = id ? this.#live.get(id) : undefined;
    if (!id || !live) return;
    if (e.type === "output") this.#outputs.append(live.session.outputId, e.offset, e.data);
    else if (e.terminal.status === "exited") {
      void this.#end(id, {
        status: "exited",
        ...(e.terminal.exitCode === undefined ? {} : { exitCode: e.terminal.exitCode }),
      });
    }
  }

  #update(id: string, patch: Partial<TerminalSession>): Promise<void> {
    return this.#a.write((tx) => {
      const live = this.#live.get(id);
      if (!live || ENDED.includes(live.session.status)) return;
      live.session = this.#put(tx, { ...live.session, ...patch }, false);
    });
  }

  #end(id: string, patch: Partial<TerminalSession>): Promise<void> {
    return this.#a.write((tx) => {
      const live = this.#live.get(id);
      if (!live || ENDED.includes(live.session.status)) return;
      const next = { ...live.session, ...patch };
      this.#outputs.end(tx, next.outputId);
      live.session = this.#put(tx, next, false, this.#outputs.routes(next.outputId));
      tx.afterCommit(() => this.#release(live));
    });
  }

  #release(live: Live): void {
    if (!live.leased) return;
    live.leased = false;
    const threadId = live.session.threadId;
    void this.#a.host
      .lease({ threadId, op: { type: "sharedRelease", kind: "terminal" } })
      .catch((err) => this.#a.log(`terminal ${live.session.id}: shared release`, err));
  }

  #put(tx: Tx, t: TerminalSession, insert: boolean, extra: string[] = []): TerminalSession {
    if (insert) {
      tx.write({
        sql: `INSERT INTO terminal_sessions (id, thread_id, checkout_id, status, output_id, doc)
              VALUES (?, ?, ?, ?, ?, ?)`,
        params: [t.id, t.threadId, t.checkoutId, t.status, t.outputId, JSON.stringify(t)],
        expectChanges: 1,
      });
    } else {
      tx.write({
        sql: "UPDATE terminal_sessions SET status = ?, doc = ? WHERE id = ?",
        params: [t.status, JSON.stringify(t), t.id],
        expectChanges: 1,
      });
    }
    tx.change({ op: "upsert", ref: { type: "terminal", id: t.id }, value: t }, [
      `thread:${t.threadId}`,
      ...extra,
    ]);
    return t;
  }
}

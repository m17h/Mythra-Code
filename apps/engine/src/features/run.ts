// Run (PLAN.md M2.13, lifecycle.md §7): the saved Run and "Before each run" commands per project,
// run in the thread's checkout through the injected spawner (mythra-spawn's Job Object in the app).
// The engine owns the processes, so a Run survives a window reload; Stop kills the whole tree; a
// failing "Before each run" means the Run command never starts (S5).
import os from "node:os";
import path from "node:path";
import type { engine } from "@mythra/core";
import { type Env, RunSessionManager, type RunState, type Spawner } from "@mythra/exec";
import type { RunConfig, RunSession, RunSessionId, ThreadId } from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  invalidState,
  loadProject,
  loadThread,
  notFound,
  parseAll,
  type Tx,
} from "./base.ts";
import type { Outputs } from "./outputs.ts";

const LIVE = "('awaitingApproval', 'preparing', 'running', 'stopping')";
const TERMINAL: readonly RunSession["status"][] = ["exited", "failed", "lost"];

export interface RunOptions {
  spawner: Spawner;
  env?: Env;
  stopGraceMs?: number;
}

interface Live {
  session: RunSession;
  manager: RunSessionManager;
  /** The manager's own id for the session. */
  managerId: string | null;
  /** Holds the checkout's shared lease (S1); released once when the session ends (S7). */
  leased: boolean;
}

/** `cwd` relative to the checkout, refusing anything that leaves it (I-S2). */
function insideCheckout(root: string, rel: string | undefined): string {
  const cwd = path.resolve(root, rel ?? ".");
  const r = path.relative(path.resolve(root), cwd);
  if (r !== "" && (r.startsWith("..") || path.isAbsolute(r))) {
    throw new EngineError("INVALID_PARAMS", "the Run folder must be inside the checkout", {
      details: [{ path: ["cwd"], message: "outside the checkout" }],
    });
  }
  return cwd;
}

export class RunSessions {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #o: RunOptions;
  readonly #live = new Map<string, Live>();

  constructor(a: Attached, outputs: Outputs, o: RunOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#o = o;
  }

  /** S11: sessions that were live when the engine last stopped are `lost`; their trees died with it. */
  async recover(): Promise<void> {
    const rows = parseAll<RunSession>(
      await this.#a.store.all(`SELECT doc FROM run_sessions WHERE status IN ${LIVE}`),
    );
    if (rows.length === 0) return;
    await this.#a.write((tx, at) => {
      for (const s of rows) this.#put(tx, { ...s, status: "lost", endedAt: at }, s.rev);
      tx.write({
        sql: `UPDATE outputs SET ended = 1 WHERE source_kind = 'runSession' AND ended = 0`,
      });
    });
  }

  async setConfig(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as {
      projectId: string;
      run: string | null;
      beforeEachRun: string | null;
      cwd?: string;
    };
    const project = await loadProject(this.#a.store, a.projectId);
    if (call.expectRev !== undefined && call.expectRev !== project.rev) {
      throw new EngineError(
        "REVISION_CONFLICT",
        `expected revision ${call.expectRev}, it is ${project.rev}`,
        { details: { current: project.rev } },
      );
    }
    if (a.cwd !== undefined) insideCheckout(project.path, a.cwd);
    const trim = (s: string | null) => (s?.trim() ? s.trim() : null);
    const config: RunConfig = {
      projectId: project.id,
      run: trim(a.run),
      beforeEachRun: trim(a.beforeEachRun),
      ...(a.cwd?.trim() ? { cwd: a.cwd.trim() } : {}),
      updatedAt: call.at,
    };
    tx.write({
      sql: `INSERT INTO run_configs (project_id, doc, updated_at) VALUES (?, ?, ?)
            ON CONFLICT (project_id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at`,
      params: [project.id, JSON.stringify(config), call.at],
    });
    tx.change({ op: "upsert", ref: { type: "runConfig", id: project.id }, value: config }, [
      `project:${project.id}`,
    ]);
    return {};
  }

  /** S1: starts the project's Run command in the thread's checkout. */
  async start(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { threadId } = call.args as { threadId: ThreadId };
    const session = await this.#create(call, tx, threadId);
    tx.afterCommit(() => this.#launch(session.id, null));
    return { runSessionId: session.id, outputId: session.outputId };
  }

  /** S6: stop; the tree is killed after the grace period. Stopping an ended session is a no-op. */
  async stop(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { runSessionId } = call.args as { runSessionId: string };
    const s = await this.#load(runSessionId);
    if (call.expectRev !== undefined && call.expectRev !== s.rev) {
      throw new EngineError("REVISION_CONFLICT", `expected revision ${call.expectRev}`, {
        details: { current: s.rev },
      });
    }
    if (TERMINAL.includes(s.status)) return {};
    tx.afterCommit(() => this.#stop(s.id));
    return {};
  }

  /** S12: the old session stops, then a new one (new id and output) starts with the saved config. */
  async restart(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { runSessionId } = call.args as { runSessionId: string };
    const old = await this.#load(runSessionId);
    if (call.expectRev !== undefined && call.expectRev !== old.rev) {
      throw new EngineError("REVISION_CONFLICT", `expected revision ${call.expectRev}`, {
        details: { current: old.rev },
      });
    }
    const session = await this.#create(call, tx, old.threadId, old.id);
    tx.afterCommit(() => this.#launch(session.id, old.id));
    return { runSessionId: session.id, outputId: session.outputId };
  }

  /** Live Run sessions keep the engine from idling (I-S5). */
  activeWork(): number {
    return this.#live.size;
  }

  /** Engine stop: every tree is killed; the rows become `lost` at the next start (S11). */
  async close(): Promise<void> {
    await Promise.all([...this.#live.values()].map((l) => l.manager.dispose().catch(() => {})));
  }

  async #load(id: string): Promise<RunSession> {
    const live = this.#live.get(id);
    if (live) return live.session;
    const [s] = parseAll<RunSession>(
      await this.#a.store.all("SELECT doc FROM run_sessions WHERE id = ?", [id]),
    );
    if (!s) throw notFound("Run session", id);
    return s;
  }

  async #create(
    call: engine.CommandCall,
    tx: Tx,
    threadId: string,
    replacing?: string,
  ): Promise<RunSession> {
    const store = this.#a.store;
    const ctx = await loadThread(store, threadId);
    if (!ctx.project.trusted) {
      throw new EngineError("PROJECT_UNTRUSTED", "Run only runs in trusted projects");
    }
    const checkout = ctx.checkout;
    if (!checkout || checkout.kind === "conversationOnly" || checkout.path === "") {
      throw invalidState("noCheckout", "this thread has no checkout to run in yet");
    }
    const [config] = parseAll<RunConfig>(
      await store.all("SELECT doc FROM run_configs WHERE project_id = ?", [ctx.project.id]),
    );
    if (!config?.run) throw invalidState("noRunCommand", "the project has no Run command");
    const cwd = insideCheckout(checkout.path, config.cwd);
    // I-S1: one live session per checkout identity (aliases share it).
    const busy = await store.get<{ id: string }>(
      `SELECT rs.id FROM run_sessions rs JOIN checkouts c ON c.id = rs.checkout_id
        WHERE c.identity = ? AND rs.status IN ${LIVE} AND rs.id != ?`,
      [checkout.identity, replacing ?? ""],
    );
    if (busy) {
      throw invalidState("running", `Run is already running on this checkout (${busy.id})`);
    }
    const ids = this.#a.host.ports.ids;
    const session: RunSession = {
      id: ids.next("RunSessionId"),
      rev: 0,
      checkoutId: checkout.id,
      threadId: ctx.thread.id,
      startedBy: { kind: "user", principal: call.principal.id },
      command: config.run,
      beforeEachRun: config.beforeEachRun,
      cwd,
      status: "preparing",
      outputId: ids.next("OutputId"),
      links: [],
      startedAt: call.at,
    };
    this.#outputs.create(tx, {
      id: session.outputId,
      kind: "runSession",
      sourceId: session.id,
      at: call.at,
      spill: true,
    });
    this.#put(tx, session, null);
    const manager = new RunSessionManager({
      spawner: this.#o.spawner,
      outputDir: this.#outputs.spillDir(session.outputId),
      homeDir: os.homedir(),
      ...(this.#o.env ? { env: this.#o.env } : {}),
      ...(this.#o.stopGraceMs === undefined ? {} : { stopGraceMs: this.#o.stopGraceMs }),
    });
    this.#live.set(session.id, { session, manager, managerId: null, leased: false });
    return session;
  }

  async #launch(id: RunSessionId, after: string | null): Promise<void> {
    if (after) await this.#stop(after);
    const live = this.#live.get(id);
    if (!live || this.#a.closed) return;
    const s = live.session;
    const outputId = s.outputId;
    // S1: a shared hold on the checkout, so an op that would remove it knows Run is there.
    const held = await this.#a.host
      .lease({ threadId: s.threadId, op: { type: "sharedAcquire", kind: "runSession" } })
      .catch((err) => this.#a.log(`Run session ${id}: shared lease`, err));
    live.leased = !!held?.ok;
    if (!this.#live.has(id)) {
      // Stopped while the lease was being taken: it never starts, and the hold goes back.
      if (live.leased) await this.#releaseShared(s);
      return;
    }
    live.manager.on((e) => {
      if (e.type === "output") this.#outputs.append(outputId, e.offset, e.data);
      else if (e.type === "status") this.#onStatus(id, e.session);
      else this.#onLinks(id);
    });
    this.#outputs.attachReader(outputId, {
      tail: (max) => {
        const mid = live.managerId;
        if (!mid) return { text: "", size: 0, retainedFrom: 0 };
        const o = live.manager.output(mid, max);
        return { text: o.text, size: o.size, retainedFrom: o.retainedFrom };
      },
    });
    try {
      const st = await live.manager.start({
        checkoutKey: s.checkoutId,
        cwd: s.cwd,
        command: s.command,
        beforeEachRun: s.beforeEachRun,
      });
      live.managerId = st.id;
    } catch (err) {
      await this.#finish(id, { status: "failed", failedPhase: "spawn" }, err);
    }
  }

  async #stop(id: string): Promise<void> {
    const live = this.#live.get(id);
    if (!live) return;
    if (!live.managerId) {
      // Not spawned yet (a restart waiting for its predecessor): it never starts.
      await this.#finish(id, { status: "exited" });
      return;
    }
    await live.manager.stop(live.managerId);
  }

  #onStatus(id: string, st: RunState): void {
    const live = this.#live.get(id);
    if (!live) return;
    if (live.managerId === null) live.managerId = st.id;
    const patch: Partial<RunSession> = {
      status: st.status,
      ...(st.pid === undefined ? {} : { pid: st.pid }),
      ...(st.exitCode === undefined ? {} : { exitCode: st.exitCode }),
      ...(st.failedPhase === undefined ? {} : { failedPhase: st.failedPhase }),
      links: st.links.slice(-50),
    };
    if (st.status === "exited" || st.status === "failed") {
      void this.#finish(id, patch, st.error);
      return;
    }
    void this.#update(id, patch);
  }

  #onLinks(id: string): void {
    const live = this.#live.get(id);
    const mid = live?.managerId;
    if (!live || !mid) return;
    const st = live.manager.get(mid);
    if (st) void this.#update(id, { links: st.links.slice(-50) });
  }

  #update(id: string, patch: Partial<RunSession>): Promise<void> {
    return this.#a.write((tx) => {
      const live = this.#live.get(id);
      if (!live || TERMINAL.includes(live.session.status)) return;
      const next = { ...live.session, ...patch };
      if (JSON.stringify(next) === JSON.stringify(live.session)) return;
      live.session = this.#put(tx, next, live.session.rev);
    });
  }

  #finish(id: string, patch: Partial<RunSession>, error?: unknown): Promise<void> {
    if (error) this.#a.log(`Run session ${id} failed`, error);
    return this.#a.write((tx, at) => {
      const live = this.#live.get(id);
      if (!live || TERMINAL.includes(live.session.status)) return;
      const next: RunSession = { ...live.session, ...patch, endedAt: at };
      this.#outputs.end(tx, next.outputId);
      live.session = this.#put(tx, next, live.session.rev, this.#outputs.routes(next.outputId));
      tx.afterCommit(() => {
        this.#live.delete(id);
        this.#outputs.forget(next.outputId);
        if (live.leased) {
          live.leased = false; // S7
          void this.#releaseShared(next);
        }
      });
    });
  }

  async #releaseShared(s: RunSession): Promise<void> {
    await this.#a.host
      .lease({ threadId: s.threadId, op: { type: "sharedRelease", kind: "runSession" } })
      .catch((err) => this.#a.log(`Run session ${s.id}: shared release`, err));
  }

  /** Writes the row (compare-and-set on rev) and publishes the entity. */
  #put(tx: Tx, s: RunSession, prevRev: number | null, extra: string[] = []): RunSession {
    const next: RunSession = { ...s, rev: prevRev === null ? 0 : prevRev + 1 };
    const cols = [next.status, next.outputId, next.startedAt ?? null, next.endedAt ?? null];
    if (prevRev === null) {
      tx.write({
        sql: `INSERT INTO run_sessions (id, rev, checkout_id, thread_id, status, output_id,
                started_at, ended_at, doc) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        params: [next.id, next.checkoutId, next.threadId, ...cols, JSON.stringify(next)],
        expectChanges: 1,
      });
    } else {
      tx.write({
        sql: `UPDATE run_sessions SET rev = ?, status = ?, output_id = ?, started_at = ?,
                ended_at = ?, doc = ? WHERE id = ? AND rev = ?`,
        params: [next.rev, ...cols, JSON.stringify(next), next.id, prevRev],
        expectChanges: 1,
      });
    }
    tx.change({ op: "upsert", ref: { type: "runSession", id: next.id }, value: next }, [
      `thread:${next.threadId}`,
      `checkout:${next.checkoutId}`,
      ...extra,
    ]);
    tx.revs[`runSession:${next.id}`] = next.rev;
    return next;
  }
}

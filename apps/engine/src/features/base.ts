// What every feature port shares: the engine host it gets at attach, a serial lane for writes that
// happen outside a command, typed errors, and loaders for the rows a feature reads.
import { engine, type Store } from "@mythra/core";
import type { Checkout, Project, Thread } from "@mythra/protocol";

export type FeatureHost = engine.FeatureHost;
export type Tx = engine.Tx;
export const EngineError = engine.EngineError;

/** One serialized lane: tasks run in order; a failing task doesn't stop the lane. */
export class Lane {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task);
    this.#tail = result.catch(() => {});
    return result;
  }

  idle(): Promise<void> {
    return this.#tail.then(() => {});
  }
}

/** The engine host, once `attach` ran. Writes after `close` are dropped, never attempted. */
export class Attached {
  #host: FeatureHost | null = null;
  #closed = false;
  readonly lane = new Lane();

  set(host: FeatureHost): void {
    this.#host = host;
  }

  /** False while the engine recovers: it ends the turns a crash cut short before features attach. */
  get attached(): boolean {
    return this.#host !== null;
  }

  get host(): FeatureHost {
    if (!this.#host) throw new Error("the feature isn't attached to an engine yet");
    return this.#host;
  }

  get store(): Store {
    return this.host.store;
  }

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    this.#closed = true;
  }

  now(): string {
    return new Date(this.host.ports.clock.now()).toISOString();
  }

  /** Builds and commits a transaction on the lane; nothing happens after close. */
  write(build: (tx: Tx, at: string) => void | Promise<void>): Promise<void> {
    return this.lane.run(async () => {
      if (this.#closed || !this.#host) return;
      const tx = new engine.Tx();
      await build(tx, this.now());
      if (tx.writes.length === 0 && tx.changes.length === 0) return;
      await this.host.commit(tx);
    });
  }

  log(message: string, err?: unknown): void {
    this.#host?.log(message, err);
  }
}

export function notFound(what: string, id: string): engine.EngineError {
  return new EngineError("NOT_FOUND", `${what} ${id} is not known on this host`);
}

export function invalidState(state: string, message: string): engine.EngineError {
  return new EngineError("INVALID_STATE", message, { details: { state } });
}

export function unsupported(what: string): engine.EngineError {
  return new EngineError("CAPABILITY_UNSUPPORTED", `${what} is not available in this engine build`);
}

function parse<T>(row: { doc?: unknown } | undefined): T | null {
  return row && typeof row.doc === "string" ? (JSON.parse(row.doc) as T) : null;
}

export function parseAll<T>(rows: readonly { doc?: unknown }[]): T[] {
  return rows.flatMap((r) => parse<T>(r) ?? []);
}

export async function loadProject(store: Store, projectId: string): Promise<Project> {
  const p = parse<Project>(await store.get("SELECT doc FROM projects WHERE id = ?", [projectId]));
  if (!p || p.state === "removed") throw notFound("project", projectId);
  return p;
}

export interface ThreadContext {
  thread: Thread;
  project: Project;
  checkout: Checkout | null;
}

export async function loadThread(store: Store, threadId: string): Promise<ThreadContext> {
  const { results } = await store.read([
    { sql: "SELECT doc FROM threads WHERE id = ?", params: [threadId] },
    {
      sql: "SELECT doc FROM projects WHERE id = (SELECT project_id FROM threads WHERE id = ?)",
      params: [threadId],
    },
    {
      sql: "SELECT doc FROM checkouts WHERE id = (SELECT checkout_id FROM threads WHERE id = ?)",
      params: [threadId],
    },
  ]);
  const thread = parse<Thread>(results[0]?.[0]);
  const project = parse<Project>(results[1]?.[0]);
  if (!thread || !project) throw notFound("thread", threadId);
  return { thread, project, checkout: parse<Checkout>(results[2]?.[0]) };
}

/** The folder a thread works in: its checkout (a chat's private folder), or the project folder. */
export function workDir(c: ThreadContext): string {
  const co = c.checkout;
  return co && co.path !== "" ? co.path : c.project.path;
}

// Engine test harness: a real engine on a temp data dir, the scripted fake provider (a real child
// process) behind the adapter port, and helpers to dispatch commands and wait for state.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CommandName,
  type DeskEntry,
  type Principal,
  Scope,
  type ThreadSnapshot,
  type TopicName,
  type Turn,
} from "@mythra/protocol";
import {
  buildProviderEnv,
  createFakeAdapter,
  createProcessLauncher,
  type FakeScript,
  type ProviderAdapter,
  type ProviderSession,
  type TurnSend,
} from "@mythra/provider-kit";
import type { DispatchReply } from "../bus.ts";
import { createEngine, type Engine } from "../engine.ts";
import { createAdapterProviderPort } from "../providers.ts";

export interface Counts {
  opens: number;
  sends: number;
  responds: number;
  steers: number;
  /** Every send's input, as the adapter got it (images included). */
  sent: TurnSend[];
}

function counted(
  adapter: ProviderAdapter,
  counts: Counts,
  gate: () => Promise<void>,
): ProviderAdapter {
  const wrap = (s: ProviderSession): ProviderSession => ({
    get init() {
      return s.init;
    },
    send(input) {
      counts.sends++;
      counts.sent.push(input);
      return s.send(input);
    },
    ...(s.steer
      ? {
          steer(input: TurnSend) {
            counts.steers++;
            return s.steer?.(input) ?? Promise.reject(new Error("no steer"));
          },
        }
      : {}),
    interrupt: () => s.interrupt(),
    respond(id, answer) {
      counts.responds++;
      return s.respond(id, answer);
    },
    close: () => s.close(),
  });
  return {
    ...adapter,
    detect: (ctx) => adapter.detect(ctx),
    models: (ctx) => adapter.models(ctx),
    capabilities: (m, a) => adapter.capabilities(m, a),
    open: async (o) => {
      counts.opens++;
      await gate();
      return wrap(await adapter.open(o));
    },
    resume: async (id, o) => {
      counts.opens++;
      return wrap(await adapter.resume(id, o));
    },
  };
}

export const principal = (name = "test"): Principal => ({
  id: `local:${name}`,
  kind: "local",
  scopes: [...Scope.options],
});

export const BINDING = { provider: "codex", model: "fake-model", permissionMode: "ask" } as const;

export class Harness {
  readonly dataDir: string;
  readonly projectDir: string;
  readonly counts: Counts = { opens: 0, sends: 0, responds: 0, steers: 0, sent: [] };
  readonly errors: unknown[] = [];
  engine!: Engine;
  readonly #script: FakeScript;
  /** A second fake provider, registered as `claude` (hand-off between providers). */
  readonly #claude: FakeScript | undefined;
  #gate: Promise<void> = Promise.resolve();

  private constructor(script: FakeScript, root: string, claude?: FakeScript) {
    this.#script = script;
    this.#claude = claude;
    this.dataDir = join(root, "data");
    this.projectDir = join(root, "project");
    mkdirSync(this.projectDir, { recursive: true });
  }

  static async start(
    script: FakeScript,
    o: { git?: boolean; claude?: FakeScript } = {},
  ): Promise<Harness> {
    const h = new Harness(script, mkdtempSync(join(tmpdir(), "mythra-engine-")), o.claude);
    if (o.git) initRepo(h.projectDir);
    else writeFileSync(join(h.projectDir, "notes.txt"), "hello\n");
    await h.boot();
    return h;
  }

  async boot(): Promise<void> {
    const providers = createAdapterProviderPort({
      adapters: {
        codex: counted(
          createFakeAdapter({ script: this.#script, closeGraceMs: 300 }),
          this.counts,
          () => this.#gate,
        ),
        ...(this.#claude
          ? { claude: createFakeAdapter({ script: this.#claude, closeGraceMs: 300 }) }
          : {}),
      },
      launcher: createProcessLauncher(),
      env: buildProviderEnv({ parent: process.env }),
    });
    await providers.refresh();
    this.engine = await createEngine({
      dataDir: this.dataDir,
      providers,
      exec: { isAlive: async () => false, killTree: async () => {} },
      onError: (message, err) => this.errors.push({ message, err }),
    });
  }

  /** Session opens wait until the returned function is called (a provider slow to start). */
  holdOpens(): () => void {
    let release = () => {};
    this.#gate = new Promise((r) => {
      release = r;
    });
    return () => {
      release();
      this.#gate = Promise.resolve();
    };
  }

  /** A crash: everything stops, nothing more is written; then a new engine on the same data. */
  async crashAndRestart(): Promise<void> {
    await this.engine.halt();
    await this.boot();
  }

  dispatch(
    method: CommandName | string,
    args: unknown,
    o: { expectRev?: number; id?: string; as?: Principal } = {},
  ): Promise<DispatchReply> {
    const cmd = {
      id: o.id ?? randomUUID(),
      ...(o.expectRev === undefined ? {} : { expectRev: o.expectRev }),
    };
    return this.engine.dispatch(o.as ?? principal(), { method, params: { cmd, args } });
  }

  /** Dispatches and returns `result.result`; throws the RPC error otherwise. */
  async ok<T = Record<string, string>>(
    method: CommandName,
    args: unknown,
    o: { expectRev?: number; id?: string } = {},
  ): Promise<T> {
    const r = await this.dispatch(method, args, o);
    if (!r.ok) throw new Error(`${method}: ${r.error.message} (${JSON.stringify(r.error.data)})`);
    return (r.result as { result: T }).result;
  }

  async snapshot<T>(topic: TopicName, params: Record<string, string> = {}): Promise<T> {
    return (await this.engine.snapshot(topic, params)).snapshot as T;
  }

  thread(threadId: string): Promise<ThreadSnapshot> {
    return this.snapshot<ThreadSnapshot>("thread", { threadId });
  }

  async desk(): Promise<DeskEntry[]> {
    return (await this.snapshot<{ entries: DeskEntry[] }>("desk")).entries;
  }

  async turn(threadId: string, turnId: string): Promise<Turn> {
    const t = (await this.thread(threadId)).turns.find((x) => x.id === turnId);
    if (!t) throw new Error(`turn ${turnId} not in the thread snapshot`);
    return t;
  }

  async project(): Promise<string> {
    return (await this.ok<{ projectId: string }>("project.add", { path: this.projectDir }))
      .projectId;
  }

  /** Creates a thread in the project folder, optionally with a first message. */
  async newThread(projectId: string, text?: string, checkout: object = { kind: "projectFolder" }) {
    return this.ok<{ threadId: string; taskId: string; turnId: string | null }>("thread.create", {
      projectId,
      binding: BINDING,
      checkout,
      ...(text === undefined ? {} : { message: { text } }),
    });
  }

  async close(): Promise<void> {
    await this.engine.close();
    rmSync(join(this.dataDir, ".."), { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Polls `fn` until it returns a truthy value (never a fixed sleep). */
export async function until<T>(
  fn: () => Promise<T> | T,
  timeoutMs = 8_000,
): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
}

function initRepo(dir: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      stdio: "pipe",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "# test\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
}

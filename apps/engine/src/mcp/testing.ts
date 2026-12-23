// Test fixture for `/mcp`: a real engine on a temp folder, the scripted fake provider registered as
// both `codex` (parents) and `claude` (children) so each side plays its own script, the endpoint
// on a real loopback HTTP server, and the official MCP SDK client as the agent.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { engine as core } from "@mythra/core";
import { DB_WORKER, newStore } from "@mythra/core/testing";
import { createNodeSpawner } from "@mythra/exec";
import { initRepo } from "@mythra/git/testing";
import {
  type DeltaOpInput,
  type FollowUpPolicy,
  type Principal,
  Scope,
  type SubagentLimits,
  type ThreadSnapshot,
} from "@mythra/protocol";
import {
  buildProviderEnv,
  createFakeAdapter,
  createProcessLauncher,
  type FakeScript,
  type McpServerConfig,
  type ProviderAdapter,
  type ProviderModel,
} from "@mythra/provider-kit";
import { memoryBackend } from "@mythra/voice";
import { TestRunner } from "vitest";
import { createFeaturePorts } from "../features/index.ts";
import { createMcpEndpoint, type McpEndpoint } from "./endpoint.ts";

export const LOCAL: Principal = { id: "local:test", kind: "local", scopes: [...Scope.options] };
export const BINDING = { provider: "codex", model: "fake-model", permissionMode: "ask" } as const;

/**
 * Records the `/mcp` server each session was given, and the instructions every session was
 * opened or resumed with, in order.
 */
function recording(
  adapter: ProviderAdapter,
  opened: McpServerConfig[],
  instructions: string[][],
): ProviderAdapter {
  return {
    ...adapter,
    detect: (ctx) => adapter.detect(ctx),
    capabilities: (m, a) => adapter.capabilities(m, a),
    open: (o) => {
      const s = o.mcpServers?.[0];
      if (s) opened.push(s);
      instructions.push(o.instructions ?? []);
      return adapter.open(o);
    },
    resume: (id, o) => {
      const s = o.mcpServers?.[0];
      if (s) opened.push(s);
      instructions.push(o.instructions ?? []);
      return adapter.resume(id, o);
    },
  };
}

export interface FixtureOptions {
  parent: FakeScript;
  child: FakeScript;
  /** What the child's provider offers; the fake's own list otherwise. */
  childModels?: ProviderModel[];
  limits?: Partial<SubagentLimits>;
  /** Make the project a Git repository with one commit (worktree isolation), or with none. */
  git?: boolean | "noCommit";
  /** The engine's clock; a TestClock moves follow-up timers forward without waiting. */
  clock?: TestClock;
  followUps?: Partial<FollowUpPolicy>;
  /** Wire the engine's checks feature (check runs, Receipts); `parentRunning` trusts the project. */
  checks?: boolean;
  /** A usage port in place of the real one (a reached budget without recording spend). */
  usage?: core.UsagePort;
}

/**
 * Real time plus an offset. `advance` moves the offset and fires every timer that came due; a timer
 * also fires on its own in real time, so engine waits that aren't under test still end.
 */
export class TestClock {
  #offset = 0;
  readonly #timers = new Set<{ due: number; fire: () => void }>();

  readonly now = (): number => Date.now() + this.#offset;

  readonly setTimer = (ms: number, fn: () => void): (() => void) => {
    const t = { due: this.now() + ms, fire: () => {} };
    const handle = setTimeout(() => t.fire(), ms);
    const cancel = () => {
      clearTimeout(handle);
      this.#timers.delete(t);
    };
    t.fire = () => {
      cancel();
      fn();
    };
    this.#timers.add(t);
    return cancel;
  };

  advance(ms: number): void {
    this.#offset += ms;
    for (const t of [...this.#timers]) if (t.due <= this.now()) t.fire();
  }
}

const FOLLOW_UP_POLICY: FollowUpPolicy = {
  agentsMayLaunch: true,
  defaultWhen: "finished",
  delayMinutes: 30,
  maxPending: 10,
};

export class McpFixture {
  readonly root = mkdtempSync(join(tmpdir(), "mythra-mcp-"));
  readonly projectDir = join(this.root, "project");
  readonly parentServers: McpServerConfig[] = [];
  readonly childServers: McpServerConfig[] = [];
  /** The instructions each parent (codex) and child (claude) session was opened with. */
  readonly parentInstructions: string[][] = [];
  readonly childInstructions: string[][] = [];
  readonly errors: unknown[] = [];
  projectId = "";
  /** Read on every launch, so a test can change it while the engine runs. */
  followUpPolicy: FollowUpPolicy = { ...FOLLOW_UP_POLICY };
  engine!: core.Engine;
  endpoint!: McpEndpoint;
  url = "";
  #server!: Server;
  #startEngine!: () => Promise<core.Engine>;
  #clients: Client[] = [];

  static async start(o: FixtureOptions): Promise<McpFixture> {
    const f = new McpFixture();
    await f.#boot(o);
    return f;
  }

  #checks = false;

  async #boot(o: FixtureOptions): Promise<void> {
    this.#checks = o.checks === true;
    mkdirSync(this.projectDir, { recursive: true });
    writeFileSync(join(this.projectDir, "notes.txt"), "hello\n");
    if (o.git) initRepo(this.projectDir, { commit: o.git !== "noCommit" });
    this.endpoint = createMcpEndpoint({
      url: () => this.url || null,
      version: "test",
      ...(o.clock ? { registry: { now: o.clock.now } } : {}),
    });
    this.#server = createServer((req, res) => void this.endpoint.route.handler(req, res));
    await new Promise<void>((r) => this.#server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/mcp`;
    const providers = core.createAdapterProviderPort({
      adapters: {
        codex: recording(
          createFakeAdapter({ script: o.parent, closeGraceMs: 300 }),
          this.parentServers,
          this.parentInstructions,
        ),
        claude: recording(
          createFakeAdapter({
            script: o.child,
            closeGraceMs: 300,
            ...(o.childModels ? { models: o.childModels } : {}),
          }),
          this.childServers,
          this.childInstructions,
        ),
      },
      launcher: createProcessLauncher(),
      env: buildProviderEnv({ parent: process.env }),
    });
    await providers.refresh();
    const limits = { ...core.DEFAULT_SUBAGENT_LIMITS, ...o.limits };
    this.followUpPolicy = { ...FOLLOW_UP_POLICY, ...o.followUps };
    const dataDir = join(this.root, "data");
    await newStore(dataDir);
    this.#startEngine = () =>
      core.createEngine({
        dataDir,
        providers,
        exec: { isAlive: async () => false, killTree: async () => {} },
        agentTools: this.endpoint.agentTools,
        agentConfig: { subagents: async () => limits, followUps: async () => this.followUpPolicy },
        ...(o.clock ? { clock: o.clock } : {}),
        features: {
          ...(o.checks ? this.#features() : {}),
          ...(o.usage ? { usage: o.usage } : {}),
        },
        storeWorkerUrl: DB_WORKER,
        onError: (message, err) => this.errors.push({ message, err }),
      });
    this.engine = await this.#startEngine();
    this.endpoint.attach(this.engine);
  }

  /** The feature ports, made anew for each engine; Relay's home is inside the temp folder. */
  #features(): Partial<core.FeaturePorts> {
    const home = join(this.root, "home");
    mkdirSync(home, { recursive: true });
    return createFeaturePorts({
      dataDir: join(this.root, "data"),
      spawner: createNodeSpawner(),
      stopGraceMs: 300,
      voice: { backend: memoryBackend() },
      relay: { env: { home, platform: process.platform }, watch: false },
      timeZone: "UTC",
    });
  }

  /** A crash: everything stops and nothing more is written; then a new engine on the same data. */
  async crashAndRestart(): Promise<void> {
    await this.engine.halt();
    this.engine = await this.#startEngine();
    this.endpoint.attach(this.engine);
  }

  /**
   * Crashes as `act` makes the engine write a row of the thread that `seen` picks: the row is
   * committed, and nothing is written after it. Then a new engine on the same data.
   */
  async crashOn(
    threadId: string,
    seen: (op: DeltaOpInput) => boolean,
    act: () => Promise<unknown>,
  ): Promise<void> {
    let halted: Promise<void> | undefined;
    let sub: core.Subscription | undefined;
    const { store } = this.engine;
    const look = () => {
      const ops = (sub?.take() ?? []).flatMap((i) => (i.kind === "delta" ? i.ops : []));
      if (halted || !ops.some(seen)) return;
      // What was running when the engine died can't go on to its next write either.
      store.transact = () => Promise.reject(new Error("the engine crashed"));
      halted = this.engine.halt();
    };
    sub = (await this.engine.subscribe("thread", { threadId }, { wake: look })).subscription;
    look();
    await act().catch(() => {}); // a command the crash cut short
    await until(() => halted !== undefined);
    await halted;
    await this.crashAndRestart();
  }

  async ok<T = Record<string, string>>(
    method: string,
    args: unknown,
    expectRev?: number,
  ): Promise<T> {
    const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
    const r = await this.engine.dispatch(LOCAL, { method, params: { cmd, args } });
    if (!r.ok) throw new Error(`${method}: ${r.error.message}`);
    return (r.result as { result: T }).result;
  }

  thread(threadId: string): Promise<ThreadSnapshot> {
    return this.engine.snapshot("thread", { threadId }).then((s) => s.snapshot as ThreadSnapshot);
  }

  /** A parent thread in the project folder whose first turn is running with its `/mcp` token. */
  async parentRunning(
    text = "go",
    permissionMode: string = BINDING.permissionMode,
  ): Promise<{ threadId: string; turnId: string; server: McpServerConfig }> {
    const { projectId } = await this.ok<{ projectId: string }>("project.add", {
      path: this.projectDir,
    });
    this.projectId = projectId;
    if (this.#checks) {
      const p = await this.engine.store.get<{ rev: number }>(
        "SELECT rev FROM projects WHERE id = ?",
        [projectId],
      );
      await this.ok("project.trust", { projectId, trusted: true }, p?.rev ?? 0);
    }
    const before = this.parentServers.length;
    const t = await this.ok<{ threadId: string; turnId: string }>("thread.create", {
      projectId,
      binding: { ...BINDING, permissionMode },
      checkout: { kind: "projectFolder" },
      message: { text },
    });
    await until(async () =>
      (await this.thread(t.threadId)).turns.find((x) => x.status === "running"),
    );
    const server = await until(() => this.parentServers[before]);
    return { ...t, server };
  }

  /** An MCP client holding a session's credential (any headers, for refusal tests). */
  async client(server: { url: string; headers: Record<string, string> }): Promise<Client> {
    const c = await connectAgent(server);
    this.#clients.push(c);
    return c;
  }

  async close(): Promise<void> {
    for (const c of this.#clients) await c.close().catch(() => {});
    await this.engine.close();
    await new Promise((r) => this.#server.close(r));
    this.#server.closeAllConnections();
    // A killed fake child can hold its working folder for a moment after close() on Windows.
    await until(() => {
      try {
        rmSync(this.root, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    }, 5_000);
  }
}

/** An MCP client on `/mcp` with a session's credential: the agent's side. */
export async function connectAgent(server: {
  url: string;
  headers: Record<string, string>;
}): Promise<Client> {
  const c = new Client({ name: "fixture", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: server.headers },
  });
  await c.connect(transport);
  return c;
}

/** A tool call's parsed JSON body, and whether it was an error. */
export async function call<T = Record<string, unknown>>(
  c: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; body: T }> {
  const r = (await c.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text: string }[];
  };
  return { isError: r.isError === true, body: JSON.parse(r.content[0]?.text ?? "null") as T };
}

/**
 * Polls until `fn` returns a truthy value (never a fixed sleep). Inside a test, and without `ms`, it
 * has no clock of its own: the test's limit (vitest.config.ts) is the one hang detector, and when it
 * ends the test this names the wait that never came true. These waits span Git and processes, which
 * a busy machine slows several times over; a fixed budget per wait failed there although every step
 * arrived (PROGRESS.md, the load flakes). `ms` is for waits that end in a known time; outside a
 * test the default is 10 s.
 */
export async function until<T>(fn: () => T | Promise<T>, ms?: number): Promise<NonNullable<T>> {
  // A bounded wait keeps its own clock, also in an afterEach that runs after the test timed out.
  const signal = ms === undefined ? TestRunner.getCurrentTest()?.context.signal : undefined;
  const limit = ms ?? (signal ? null : 10_000);
  const end = limit === null ? Number.POSITIVE_INFINITY : Date.now() + limit;
  const at = new Error("until() was called here");
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (signal?.aborted) {
      // Vitest reports only "Test timed out", so say which wait it was.
      console.error(`The test ended while waiting for: ${String(fn)}\n${at.stack ?? ""}`);
      throw new Error("the test ended while waiting");
    }
    if (Date.now() > end) throw new Error(`timed out after ${limit} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// What the kill-and-reopen tests (M1.9) share: a home with real engine processes on it, one after
// the other, and one real client that follows them across the kill, as the UI's does. The fake
// provider plays Claude and Codex (no paid calls) and starts through mythra-spawn, as real provider
// trees do. `crash` ends the engine by the process this fixture spawned, and checks that everything
// the engine had started is gone with it.
import { type ChildProcess, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ClientState, EntityOf, MythraClient } from "@mythra/client";
import { initRepo } from "@mythra/git/testing";
import type { ProviderId } from "@mythra/protocol";
import type { FakeScript, McpServerConfig } from "@mythra/provider-kit";
import { expect } from "vitest";
import { connectAgent } from "../mcp/testing.ts";
import {
  connectClient,
  descendants,
  describeProcs,
  type EngineProcess,
  engineLog,
  FAKE_MAIN,
  type ProcInfo,
  startEngineProcess,
  untilGone,
} from "./engine-process.ts";

export type Scripts = Partial<Record<ProviderId, FakeScript>>;

export interface StartedThread {
  threadId: string;
  turnId: string;
}

export class KillFixture {
  readonly root = mkdtempSync(join(tmpdir(), "mythra-kill-"));
  readonly home = join(this.root, "home");
  /** What fake-engine.ts reads, besides its home and scripts. */
  readonly env: NodeJS.ProcessEnv;
  engine!: EngineProcess;
  #client: MythraClient | null = null;
  readonly #agents: Client[] = [];
  /** What the test is waiting for, or several tests at once. */
  readonly #waiting = new Set<{ what: string }>();
  #closed = false;

  /** `helper` is mythra-spawn (findSpawnHelper). */
  constructor(helper: string) {
    this.env = { MYTHRA_SPAWN: helper };
    mkdirSync(this.home);
  }

  /** The window: it connects when it's first used, and follows the home's engines from then on. */
  get client(): MythraClient {
    this.#client ??= connectClient(this.home);
    return this.#client;
  }

  get state(): ClientState {
    return this.client.store.getSnapshot();
  }

  /** Starts an engine on the home, and waits until the client has everything it is subscribed to. */
  async start(scripts: Scripts): Promise<EngineProcess> {
    this.engine = await this.#spawn(scripts);
    await this.until(
      "the client to be up to date",
      () =>
        this.state.connection.phase === "ready" &&
        [...this.state.topics.values()].every((t) => t.phase === "live"),
    );
    return this.engine;
  }

  #spawn(scripts: Scripts, spawned?: (child: ChildProcess) => void): Promise<EngineProcess> {
    return startEngineProcess({
      main: FAKE_MAIN,
      home: this.home,
      env: { ...this.env, MYTHRA_FAKE_SCRIPTS: JSON.stringify(scripts) },
      timeoutMs: 60_000,
      ...(spawned ? { spawned } : {}),
    });
  }

  /** Starts an engine and ends it, the way a crash does, while it still starts: once `when` holds. */
  async crashStarting(scripts: Scripts, what: string, when: () => boolean): Promise<void> {
    let child: ChildProcess | undefined;
    let over: Error | undefined;
    const started = this.#spawn(scripts, (c) => {
      child = c;
    }).then(
      () => {
        over = new Error(`the engine was ready before ${what}`);
      },
      (err) => {
        over = err;
      },
    );
    try {
      await this.until(what, () => {
        // Ready, or ended by itself: this says why, where a wait for `when` would never end.
        if (over) throw over;
        return when();
      });
    } finally {
      child?.kill();
      await started;
    }
  }

  /**
   * Ends the engine the way a crash does, and waits until every process below it is gone too.
   * Returns what ran below it. `letGo` runs once the engine is dead: a Git command that the test
   * holds up outlives it, and finishes then (PLATFORM-038).
   */
  async crash(letGo?: () => void): Promise<ProcInfo[]> {
    const tree = descendants(this.engine.pid);
    await this.engine.kill();
    letGo?.();
    const left = await untilGone(tree);
    expect(left, `left from the killed engine's tree:\n${describeProcs(left)}`).toEqual([]);
    await this.#noticed();
    return tree;
  }

  /** `crash` for a test that's about something else: what ran below isn't listed, which takes a second. */
  async kill(): Promise<void> {
    await this.engine.kill();
    await this.#noticed();
  }

  #noticed(): Promise<unknown> {
    return this.until("the client to notice", () => this.state.connection.phase !== "ready");
  }

  /**
   * Polls until `fn` returns a truthy value, with no clock of its own: the test's or the hook's
   * limit is the one hang detector, and `close` then names the wait that never came true.
   */
  async until<T>(what: string, fn: () => T | Promise<T>): Promise<NonNullable<T>> {
    const wait = { what };
    this.#waiting.add(wait);
    for (;;) {
      const value = await fn();
      if (value) {
        this.#waiting.delete(wait);
        return value as NonNullable<T>;
      }
      if (this.#closed) throw new Error(`the test ended while waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** A repository in the test's folder (`newRepo`). */
  repo(name: string): string {
    const dir = join(this.root, name);
    newRepo(dir);
    return dir;
  }

  /** A trusted project on `dir`. */
  async project(dir: string): Promise<string> {
    const { projectId } = (await this.client.call("project.add", { path: dir })).result as {
      projectId: string;
    };
    await this.client.call("project.trust", { projectId, trusted: true });
    return projectId;
  }

  /** A thread with its first message sent, and its topic open. */
  async thread(o: {
    projectId: string;
    provider: ProviderId;
    checkout: "projectFolder" | "newWorktree";
    text: string;
  }): Promise<StartedThread> {
    const started = (
      await this.client.call("thread.create", {
        projectId: o.projectId,
        binding: { provider: o.provider, model: "fake-model", permissionMode: "ask" },
        checkout: { kind: o.checkout },
        message: { text: o.text },
      })
    ).result as StartedThread;
    this.client.subscribe("thread", { threadId: started.threadId });
    return started;
  }

  threadRow(threadId: string): EntityOf<"thread"> | undefined {
    return this.state.entities.thread.get(threadId);
  }

  turnRow(turnId: string): EntityOf<"turn"> | undefined {
    return this.state.entities.turn.get(turnId);
  }

  /** The folder the thread works in. */
  checkoutOf(threadId: string): EntityOf<"checkout"> | undefined {
    return this.state.entities.checkout.get(this.threadRow(threadId)?.checkoutId ?? "");
  }

  /** The thread's open request, once it has one. */
  openRequest(threadId: string): Promise<EntityOf<"request">> {
    return this.until("an open request", () =>
      [...this.state.entities.request.values()].find(
        (r) => r.threadId === threadId && r.state === "open",
      ),
    );
  }

  /** The agent's side of `/mcp`, with the credential `provider`'s newest session was given. */
  async agent(provider: ProviderId): Promise<Client> {
    const server = readFileSync(join(this.home, "fake-mcp.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as McpServerConfig & { provider: string })
      .findLast((s) => s.provider === provider);
    if (!server) throw new Error(`${provider} has opened no session`);
    const client = await connectAgent(server);
    this.#agents.push(client);
    return client;
  }

  /** The thread's timeline, oldest first. */
  items(threadId: string): readonly EntityOf<"item">[] {
    return this.state.threadItems.get(threadId) ?? [];
  }

  /** What the timeline says in its notices of one kind. */
  notices(threadId: string, kind: string): string[] {
    return this.items(threadId).flatMap((i) =>
      i.type === "notice" && i.notice === kind ? [i.text] : [],
    );
  }

  /** The provider calls (open, resume, send, answer) one engine process made, oldest first. */
  calls(pid: number): string[] {
    let log = "";
    try {
      log = readFileSync(join(this.home, "fake-calls.log"), "utf8");
    } catch {
      // Nothing was called yet.
    }
    return log
      .split("\n")
      .filter((l) => l.startsWith(`${pid} `))
      .map((l) => l.slice(`${pid} `.length));
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const { what } of this.#waiting) console.error(`The test ended while waiting for ${what}`);
    if (this.#waiting.size > 0) console.error(engineLog(this.home, this.engine?.pid));
    for (const a of this.#agents) await a.close().catch(() => {});
    this.#client?.close();
    await this.engine?.stop(10_000);
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();

/** A new repository on `main` with one commit: `notes.txt`, "hello". */
export function newRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "notes.txt"), "hello\n");
  initRepo(dir);
}

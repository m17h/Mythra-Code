// Scripts for the fake app-server (fake-server.ts) and the Codex contract harness. A recording
// becomes a script frame for frame, with the handshake it was recorded with; tests that need a
// moment no recording holds write their own steps in the same Codex shapes.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildProviderEnv,
  builtScript,
  type ContractHarness,
  type ContractScenario,
  createProcessLauncher,
  type Fixture,
  type OpenOptions,
  type RawFrame,
  readFixture,
} from "@mythra/provider-kit";
import { type CodexAdapter, type CodexAdapterOptions, createCodexAdapter } from "../adapter.ts";
import { classify, isObject } from "../wire.ts";

export type FakeStep =
  | { out: unknown }
  /** Text on stderr. */
  | { err: string }
  /** The `turn/start` reply (written automatically before the turn ends if no step does). */
  | { reply: true }
  | { sleep: number }
  /** Waits for the client's response to the server request with this id. */
  | { awaitResponse: number | string }
  | { awaitInterrupt: true }
  | { awaitSteer: true }
  | { exit: number; stderr?: string }
  | { complete: "completed" | "interrupted" | "failed"; error?: unknown };

export interface FakeTurn {
  id: string;
  steps: FakeStep[];
}

export interface FakeServerScript {
  threadId?: string;
  turns: FakeTurn[];
  resumeTurns?: FakeTurn[];
  /** A frame sent right behind the `thread/resume` reply. quirk: CODEX-078 */
  afterResume?: unknown;
  /** Recorded results by method, used in order (the last one repeats) in place of the made-up ones. */
  replies?: Record<string, unknown[]>;
  account?: unknown;
  /** The `account/rateLimits/read` result. */
  rateLimits?: unknown;
  models?: unknown;
  /** The thread's stored provider (`thread/read`, and `thread/resume` when its params name none). */
  modelProvider?: string;
  /** The provider `thread/start|resume` answers with, whatever the params name. */
  startProvider?: string;
  /** The server's own argv, and these variables of its environment, are written here as JSON. */
  probePath?: string;
  probeEnv?: string[];
  /** Every method received is appended here, one per line. */
  logPath?: string;
  /** The folder the server process started in is written here. quirk: CODEX-057 */
  cwdPath?: string;
  /** What `thread/backgroundTerminals/list` reports; `terminate` removes one. quirk: CODEX-051 */
  backgroundTerminals?: { itemId: string; processId: string; command?: string }[];
  /** What `account/login/start` answers, and how that sign-in ends; without an end it waits. */
  login?: { started: unknown; completed?: unknown };
  /** Exit (code 3) this long after starting. */
  exitAfterMs?: number;
  /** Exit when this method arrives, once per `crashOnceFile`. */
  crashOnMethod?: string;
  crashOnceFile?: string;
}

export const FAKE_SERVER_PATH = builtScript(new URL("./fake-server.ts", import.meta.url));
export const FIXTURES_DIR = fileURLToPath(new URL("../../fixtures/codex/", import.meta.url));

/** The app-server processes a recording holds, each from its `initialize` on. */
export function processesOf(fx: Fixture): RawFrame[][] {
  const out: RawFrame[][] = [];
  for (const frame of fx.frames) {
    const f = classify(frame.data);
    const starts = frame.dir === "in" && f.kind === "request" && f.method === "initialize";
    if (starts || out.length === 0) out.push([]);
    out.at(-1)?.push(frame);
  }
  return out;
}

/** The turns of one process as fake steps, and the thread they ran on. */
function turnsOf(frames: readonly RawFrame[]): { threadId: string; turns: FakeTurn[] } {
  const turns: FakeTurn[] = [];
  let threadId = "";
  let startId: unknown = null;
  let open = false;
  for (const frame of frames) {
    const steps = turns.at(-1)?.steps;
    const f = classify(frame.data);
    if (frame.dir === "in") {
      if (f.kind !== "request") continue;
      if (f.method === "turn/start") {
        startId = f.id;
        threadId = String(f.params.threadId);
        turns.push({ id: "", steps: [] });
        open = true;
      } else if (f.method === "turn/interrupt") steps?.push({ awaitInterrupt: true });
      else if (f.method === "turn/steer") steps?.push({ awaitSteer: true });
      continue;
    }
    if (!steps || !open) continue;
    if (frame.dir === "err") steps.push({ err: String(frame.data) });
    else if (f.kind === "response" && f.id === startId) {
      const turn = turns.at(-1) as FakeTurn;
      turn.id = (f.result as { turn?: { id?: string } } | undefined)?.turn?.id ?? "";
      steps.push({ reply: true });
    } else if (f.kind === "notification") {
      steps.push({ out: frame.data });
      open = f.method !== "turn/completed";
    } else if (f.kind === "request") steps.push({ out: frame.data }, { awaitResponse: f.id });
  }
  // A process that never completed its last turn died in it.
  if (open) turns.at(-1)?.steps.push({ exit: 1 });
  return { threadId, turns };
}

/** A recorded fixture's first turn as fake steps, and the thread it ran on. */
export function turnFromFixture(fx: Fixture): { threadId: string; turn: FakeTurn } {
  const { threadId, turns } = turnsOf(fx.frames);
  const turn = turns[0];
  if (!turn?.id) throw new Error("fixture has no turn/start reply");
  return { threadId, turn };
}

/**
 * A whole recording as a script. A fake process gives the recorded answers from the first on; the
 * turns of the recording's second process are the ones it plays after a `thread/resume`.
 */
export function recordedScript(name: string): FakeServerScript {
  const fx = readFixture(join(FIXTURES_DIR, `${name}.jsonl`));
  const asked = new Map<unknown, string>();
  const replies: Record<string, unknown[]> = {};
  for (const { dir, data } of fx.frames) {
    const f = classify(data);
    if (dir === "in" && f.kind === "request") asked.set(f.id, f.method);
    else if (dir === "out" && f.kind === "response" && !f.error) {
      const method = asked.get(f.id);
      if (method) replies[method] = [...(replies[method] ?? []), f.result];
    }
  }
  const [first, second] = processesOf(fx).map(turnsOf);
  return {
    ...(first?.threadId ? { threadId: first.threadId } : {}),
    turns: first?.turns ?? [],
    ...(second ? { resumeTurns: second.turns } : {}),
    replies,
  };
}

// ── Hand-written Codex frames ──────────────────────────────────────────────────────────────────

const T = "thr-fake-1";
export const note = (method: string, params: Record<string, unknown>, threadId = T): FakeStep => ({
  out: { method, params: { threadId, ...params } },
});
export const started = (turnId: string): FakeStep =>
  note("turn/started", { turn: { id: turnId, items: [], status: "inProgress", error: null } });
export const delta = (turnId: string, itemId: string, text: string): FakeStep =>
  note("item/agentMessage/delta", { turnId, itemId, delta: text });
export const message = (turnId: string, itemId: string, text: string): FakeStep =>
  note("item/completed", { turnId, item: { type: "agentMessage", id: itemId, text } });

/** A script whose turns hold their end back for `ms`. */
function heldBack(script: FakeServerScript, ms: number): FakeServerScript {
  const hold = (step: FakeStep): FakeStep[] =>
    "out" in step && isObject(step.out) && step.out.method === "turn/completed"
      ? [{ sleep: ms }, step]
      : [step];
  return {
    ...script,
    turns: script.turns.map((t) => ({ ...t, steps: t.steps.flatMap(hold) })),
  };
}

/** Every contract scenario, played from a recording of the installed Codex (0.177.1). */
function contractScripts(): Record<ContractScenario, FakeServerScript> {
  const plain = recordedScript("plain");
  return {
    stream: plain,
    slow: heldBack(plain, 400),
    longTool: recordedScript("interrupt"),
    approval: recordedScript("approval"),
    question: recordedScript("question"),
    crash: recordedScript("crash"),
    usageLimit: recordedScript("usagelimit"),
    resume: recordedScript("resume"),
    steer: recordedScript("steer"),
  };
}

/** Writes scripts to a temp dir and makes adapters that run the fake server on them. */
export class FakeCodex {
  readonly dir = mkdtempSync(join(tmpdir(), "mythra-codex-fake-"));
  readonly adapters: CodexAdapter[] = [];
  #n = 0;

  adapter(script: FakeServerScript, options: CodexAdapterOptions = {}): CodexAdapter {
    const path = join(this.dir, `script-${++this.#n}.json`);
    writeFileSync(path, JSON.stringify(script));
    const a = createCodexAdapter({
      command: {
        path: process.execPath,
        args: ["--disable-warning=ExperimentalWarning", FAKE_SERVER_PATH, path],
      },
      serverFolder: join(this.dir, "server"),
      supervisorOptions: { idleMs: 0, closeGraceMs: 500, restartGraceMs: 20 },
      ...options,
    });
    this.adapters.push(a);
    return a;
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.adapters.map((a) => a.dispose()));
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export function fakeOpenOptions(extra: Partial<OpenOptions> = {}): OpenOptions {
  return {
    cwd: process.cwd(),
    model: "fake-codex",
    effort: "low",
    permissionMode: "auto",
    env: buildProviderEnv({ parent: process.env }),
    launcher: createProcessLauncher(),
    ...extra,
  };
}

export function codexContractHarness(fake: FakeCodex): ContractHarness {
  const scripts = contractScripts();
  return {
    name: "codex (fake app-server replaying recordings)",
    open: (scenario) => fake.adapter(scripts[scenario]).open(fakeOpenOptions()),
    resume: (sessionId) => fake.adapter(scripts.resume).resume(sessionId, fakeOpenOptions()),
  };
}

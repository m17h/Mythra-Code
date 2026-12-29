// A fake `codex app-server` for tests: a Node child speaking the same newline-delimited JSON-RPC,
// playing a script of hand-written Codex frames or a whole recording.
//   node fake-server.ts <script.json>
// This file has no workspace imports so it starts fast under type stripping.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { FakeServerScript, FakeStep, FakeTurn } from "./fake-script.ts";

const script = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as FakeServerScript;
const threadId = script.threadId ?? "thr-fake-1";
let turns: FakeTurn[] = [...script.turns];
let active: {
  turn: FakeTurn;
  requestId: number | string;
  interrupted: boolean;
  steered: boolean;
  completed: boolean;
} | null = null;
let waiter: (() => void) | null = null;
const responses = new Set<string>();
const terminals = [...(script.backgroundTerminals ?? [])];

const write = (frame: unknown): undefined => {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
};
const wake = () => {
  const w = waiter;
  waiter = null;
  w?.();
};
const waitUntil = async (cond: () => boolean) => {
  while (!cond()) await new Promise<void>((r) => (waiter = r));
};

if (script.cwdPath) writeFileSync(script.cwdPath, process.cwd());
if (script.probePath) {
  const env = Object.fromEntries((script.probeEnv ?? []).map((k) => [k, process.env[k] ?? null]));
  writeFileSync(script.probePath, JSON.stringify({ argv: process.argv.slice(2), env }));
}
if (script.exitAfterMs !== undefined) setTimeout(() => process.exit(3), script.exitAfterMs);

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line) as Record<string, unknown>);
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(msg: Record<string, unknown>): undefined {
  const method = typeof msg.method === "string" ? msg.method : null;
  const id = msg.id as number | string | undefined;
  if (script.logPath) {
    const body = JSON.stringify(msg.params ?? msg.result ?? msg.error ?? null);
    appendFileSync(script.logPath, `${method ?? `response:${String(id)}`} ${body}\n`);
  }
  if (!method) {
    responses.add(String(id));
    wake();
    return;
  }
  if (id === undefined) return; // a notification (`initialized`)
  const params = (msg.params ?? {}) as Record<string, unknown>;
  if (
    script.crashOnMethod === method &&
    script.crashOnceFile &&
    !existsSync(script.crashOnceFile)
  ) {
    writeFileSync(script.crashOnceFile, "crashed");
    process.exit(5);
  }
  const recorded = script.replies?.[method];
  const reply = (result: unknown) => {
    const next = recorded && recorded.length > 1 ? recorded.shift() : recorded?.[0];
    return write({ id, result: next ?? result });
  };
  const fail = (message: string) => write({ id, error: { code: -32600, message } });
  switch (method) {
    case "initialize":
      return reply({
        userAgent: "mythra_code/0.177.1 (fake)",
        codexHome: "C:\\fake\\.codex",
        platformFamily: "windows",
        platformOs: "windows",
      });
    case "account/read":
      return reply(
        script.account ?? {
          account: { type: "chatgpt", email: null, planType: "plus", workspaceName: null },
          requiresOpenaiAuth: true,
          workspaceRouting: { chatgptAccountId: "acct-fake" },
        },
      );
    case "account/login/start":
      if (!script.login) return fail("no sign-in in this script");
      reply(script.login.started);
      if (script.login.completed) write(script.login.completed);
      return;
    case "account/login/cancel":
      return reply({ status: "canceled" });
    case "account/rateLimits/read":
      return reply(
        script.rateLimits ?? {
          rateLimits: {
            primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1797800000 },
          },
        },
      );
    case "config/read":
      return reply({ config: {} });
    case "model/list":
      return reply(
        script.models ?? {
          data: [
            {
              id: "fake-codex",
              displayName: "Fake Codex",
              hidden: false,
              isDefault: true,
              supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "ultra" }],
            },
          ],
          nextCursor: null,
        },
      );
    case "thread/start":
      // Codex starts the thread on the provider its params name, as 0.177.1 does.
      return reply({
        thread: { id: threadId, preview: "", status: { type: "idle" } },
        model: params.model ?? "fake-codex",
        modelProvider: script.startProvider ?? params.modelProvider ?? "openai",
      });
    case "thread/read":
      return params.threadId === threadId
        ? reply({
            thread: {
              id: threadId,
              status: { type: "notLoaded" },
              modelProvider: script.modelProvider ?? "openai",
            },
          })
        : fail(`no rollout found for thread id ${String(params.threadId)}`);
    case "thread/resume":
      if (params.threadId !== threadId) return fail("thread not found");
      turns = [...(script.resumeTurns ?? [])];
      reply({
        thread: { id: threadId },
        model: params.model ?? "fake-codex",
        modelProvider:
          script.startProvider ?? params.modelProvider ?? script.modelProvider ?? "openai",
      });
      if (script.afterResume) write(script.afterResume);
      return;
    case "thread/unsubscribe":
      return reply({ status: "unsubscribed" });
    case "turn/start": {
      const turn = turns.shift();
      if (!turn || active)
        return fail(active ? "a turn is already running" : "the fake has no more turns");
      active = { turn, requestId: id, interrupted: false, steered: false, completed: false };
      void play(active);
      return;
    }
    case "turn/interrupt":
      reply({});
      if (active) {
        active.interrupted = true;
        wake();
      }
      return;
    case "thread/backgroundTerminals/list":
      return reply({
        data: terminals.map((t) => ({ command: "cmd", cwd: "C:\\fake", ...t })),
        nextCursor: null,
      });
    case "thread/backgroundTerminals/terminate": {
      const at = terminals.findIndex((t) => t.processId === params.processId);
      if (at >= 0) terminals.splice(at, 1);
      return reply({ terminated: at >= 0 });
    }
    case "turn/steer":
      if (!active || params.expectedTurnId !== active.turn.id)
        return fail("expected turn id does not match the active turn");
      active.steered = true;
      reply({ turnId: active.turn.id });
      wake();
      return;
    default:
      return recorded ? reply({}) : fail(`Invalid request: unknown variant \`${method}\``);
  }
}

async function play(run: NonNullable<typeof active>): Promise<void> {
  const { turn } = run;
  let replied = false;
  const startReply = () => {
    if (replied) return;
    replied = true;
    write({
      id: run.requestId,
      result: { turn: { id: turn.id, items: [], status: "inProgress", error: null } },
    });
  };
  for (const step of turn.steps) {
    if (run.interrupted) break;
    if (!(await runStep(step, run, startReply))) break;
  }
  startReply();
  if (!run.completed) {
    write({
      method: "turn/completed",
      params: {
        threadId,
        turn: {
          id: turn.id,
          items: [],
          status: run.interrupted ? "interrupted" : "completed",
          error: null,
        },
      },
    });
  }
  active = null;
}

function isCompletion(frame: unknown): boolean {
  return (
    typeof frame === "object" &&
    frame !== null &&
    (frame as { method?: unknown }).method === "turn/completed"
  );
}

async function runStep(
  step: FakeStep,
  run: NonNullable<typeof active>,
  startReply: () => void,
): Promise<boolean> {
  if ("reply" in step) startReply();
  else if ("out" in step) {
    write(step.out);
    if (isCompletion(step.out)) {
      run.completed = true;
      return false;
    }
  } else if ("err" in step) process.stderr.write(step.err);
  else if ("sleep" in step) {
    const until = Date.now() + step.sleep;
    const timer = setTimeout(wake, step.sleep);
    await waitUntil(() => run.interrupted || Date.now() >= until);
    clearTimeout(timer);
  } else if ("awaitResponse" in step) {
    await waitUntil(() => run.interrupted || responses.has(String(step.awaitResponse)));
  } else if ("awaitInterrupt" in step) {
    await waitUntil(() => run.interrupted);
  } else if ("awaitSteer" in step) {
    await waitUntil(() => run.interrupted || run.steered);
  } else if ("exit" in step) {
    if (step.stderr) process.stderr.write(`${step.stderr}\n`);
    process.exit(step.exit);
  } else if ("complete" in step) {
    startReply();
    write({
      method: "turn/completed",
      params: {
        threadId,
        turn: { id: run.turn.id, items: [], status: step.complete, error: step.error ?? null },
      },
    });
    run.completed = true;
    return false;
  }
  return true;
}

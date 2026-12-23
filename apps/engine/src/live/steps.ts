// The live smoke's steps against a running engine. Each step throws on a failed check; the runner
// records the result and goes on. Tiny prompts on the cheapest models only.
import type { MythraClient } from "@mythra/client";
import { descendants, type EngineProcess, until, untilGone } from "../testing/engine-process.ts";
import {
  assistantText,
  CLAUDE,
  CODEX,
  itemsOf,
  requestsOf,
  state,
  summarize,
  turnOf,
  waitEnded,
} from "./drive.ts";

export interface Ctx {
  readonly engine: EngineProcess;
  /** One client for the whole run: it follows the engine across restarts. */
  c: MythraClient;
  projectId: string;
  log: (m: string) => void;
  /** Starts the engine again on the same home (after a kill). */
  restart(): Promise<void>;
}

type Binding = {
  provider: "claude" | "codex";
  model: string;
  effort: string;
  permissionMode: string;
};

export function check(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`check failed: ${what}`);
}

export async function newThread(
  x: Ctx,
  binding: Binding,
  text: string,
  title: string,
): Promise<{ threadId: string; turnId: string }> {
  const r = (
    await x.c.call("thread.create", {
      projectId: x.projectId,
      binding,
      checkout: { kind: "projectFolder" },
      title,
      message: { text },
    })
  ).result as { threadId: string; turnId: string };
  x.c.subscribe("thread", { threadId: r.threadId });
  return r;
}

async function plain(x: Ctx, binding: Binding, name: string): Promise<void> {
  const t0 = Date.now();
  const r = await newThread(x, binding, "Reply with exactly: pong. Do not use any tools.", name);
  const t = await waitEnded(x.c, r.turnId);
  x.log(`${name}: ${t.status}/${t.delivery} in ${Date.now() - t0} ms`);
  check(t.status === "completed" && t.delivery === "accepted", `${name} turn completed`);
  check(/pong/i.test(assistantText(x.c, r.threadId)), `${name} answered pong`);
}

export const claudePlain = (x: Ctx) => plain(x, CLAUDE, "claude");
export const codexPlain = (x: Ctx) => plain(x, CODEX, "codex");

/** A turn that asks to run a command; the approval is answered over the wire with `request.answer`. */
async function approval(x: Ctx, binding: Binding, name: string, prompt: string): Promise<void> {
  const r = await newThread(x, binding, prompt, `${name} approval`);
  const req = await until(
    () =>
      requestsOf(x.c, r.threadId).find((q) => q.state === "open") ??
      (TERMINAL_OR_UNRESOLVED(turnOf(x.c, r.turnId)?.status) ? "ended" : null),
    120_000,
    `${name} approval request`,
  );
  check(
    req !== "ended",
    `${name} asked for approval before its turn ended:\n${summarize(x.c, r.threadId)}`,
  );
  const allow = (req.options as { id: string; kind: string }[]).find((o) => o.kind === "allow");
  check(allow, `${name} approval has an allow option`);
  x.log(
    `${name}: approval ${JSON.stringify((req.prompt as { command?: string }).command ?? req.prompt)}`,
  );
  const answered = await x.c.call("request.answer", {
    requestId: req.id,
    answer: { kind: "approval", optionId: allow.id },
  });
  x.log(`${name}: answer → ${JSON.stringify(answered.result)}`);
  // A second answer must lose (I-R1).
  const again = await x.c
    .call("request.answer", { requestId: req.id, answer: { kind: "approval", optionId: allow.id } })
    .then(
      () => "accepted",
      (e: Error & { code?: string }) => e.code ?? e.message,
    );
  check(again !== "accepted", `${name}: a second answer is refused (got ${again})`);
  const t = await waitEnded(x.c, r.turnId);
  const finalReq = state(x.c).entities.request.get(req.id);
  x.log(`${name}: ${t.status}, request ${finalReq?.state}\n${summarize(x.c, r.threadId)}`);
  check(t.status === "completed", `${name} turn completed after approval`);
  check(finalReq?.state === "answered", `${name} request answered`);
  check(/smoke-ok/.test(assistantText(x.c, r.threadId)), `${name} reported the command output`);
}

const TERMINAL_OR_UNRESOLVED = (s: unknown) =>
  ["completed", "failed", "interrupted", "cancelled", "abandoned", "unresolved"].includes(
    String(s),
  );

export const claudeApproval = (x: Ctx) =>
  approval(
    x,
    CLAUDE,
    "claude",
    // Not `echo`: Claude Code runs read-only commands without asking.
    `Use the Bash tool to run exactly this command: node -e "console.log('smoke-ok')". Then reply with its output and nothing else.`,
  );
export const codexApproval = (x: Ctx) =>
  approval(
    x,
    CODEX,
    "codex",
    "Run exactly this shell command to create a file: node -e \"require('fs').writeFileSync('smoke.txt','smoke-ok');console.log('smoke-ok')\". Then reply with its output and nothing else.",
  );

const LONG_CMD = "ping -n 40 127.0.0.1";

/** Waits until the provider has started a long command, returning the tree recorded under the engine. */
export async function untilToolRunning(x: Ctx, threadId: string, turnId: string) {
  await until(
    () =>
      itemsOf(x.c, threadId).some(
        (i) =>
          i.type === "tool" &&
          i.turnId === turnId &&
          (i as { status: string }).status === "running",
      ) || TERMINAL_OR_UNRESOLVED(turnOf(x.c, turnId)?.status),
    120_000,
    "a running tool",
  );
  check(!TERMINAL_OR_UNRESOLVED(turnOf(x.c, turnId)?.status), "the turn is still running");
  // Give the shell a moment to actually start the command under the provider.
  await until(
    () => descendants(x.engine.pid).some((p) => /^PING\.EXE$/i.test(p.name)),
    20_000,
    "ping to start",
  );
  return descendants(x.engine.pid);
}

/** Stop mid-turn while the provider runs a long command: interrupted by the user, tree gone. */
async function stopMidTurn(x: Ctx, binding: Binding, name: string): Promise<void> {
  const r = await newThread(
    x,
    binding,
    `Run this shell command and wait for it to finish: ${LONG_CMD}`,
    `${name} stop`,
  );
  const tree = await untilToolRunning(x, r.threadId, r.turnId);
  const ping = tree.filter((p) => /^PING\.EXE$/i.test(p.name));
  const t0 = Date.now();
  const res = await x.c.call("turn.stop", { threadId: r.threadId, turnId: r.turnId });
  x.log(`${name} stop: turn.stop → ${JSON.stringify(res.result)}`);
  const t = await waitEnded(x.c, r.turnId, 60_000);
  x.log(
    `${name} stop: ${t.status}/${t.endReason} after ${Date.now() - t0} ms\n${summarize(x.c, r.threadId)}`,
  );
  check(t.status === "interrupted", "stopped turn is interrupted");
  check(t.endReason === "userStop", `endReason userStop (got ${t.endReason})`);
  const open = itemsOf(x.c, r.threadId).filter(
    (i) => i.type === "tool" && (i as { status: string }).status === "running",
  );
  check(open.length === 0, "no tool item left running");
  check((await untilGone(ping)).length === 0, "the stopped command's process exited");
}

export const claudeStop = (x: Ctx) =>
  stopMidTurn(x, { ...CLAUDE, permissionMode: "bypassPermissions" }, "claude");
export const codexStop = (x: Ctx) => stopMidTurn(x, { ...CODEX, permissionMode: "full" }, "codex");

/** Steer a running turn, and queue a second message behind it. */
export async function steerAndQueue(x: Ctx): Promise<void> {
  const full = { ...CLAUDE, permissionMode: "bypassPermissions" };
  const r = await newThread(
    x,
    full,
    "Use the Bash tool to run: ping -n 8 127.0.0.1 . When it finishes, reply with the single word DONE.",
    "steer",
  );
  await untilToolRunning(x, r.threadId, r.turnId);
  const steer = await x.c
    .call("turn.steer", {
      threadId: r.threadId,
      turnId: r.turnId,
      input: { text: "Also add the word STEERED to your final reply." },
    })
    .then(
      (v) => JSON.stringify(v.result),
      (e: Error & { code?: string }) => `error ${e.code} ${e.message}`,
    );
  x.log(`steer: turn.steer → ${steer}`);
  const queued = (
    await x.c.call("turn.send", {
      threadId: r.threadId,
      input: { text: "Reply with exactly: QUEUED-OK" },
    })
  ).result as { turnId?: string; queueEntryId?: string };
  x.log(`steer: second send → ${JSON.stringify(queued)}`);
  check(queued.queueEntryId, "a send during a running turn is queued");
  const t = await waitEnded(x.c, r.turnId);
  check(t.status === "completed", `steered turn completed (got ${t.status})`);
  const second = await until(
    () =>
      [...state(x.c).entities.turn.values()].find(
        (u) => u.threadId === r.threadId && u.id !== r.turnId && u.origin === "queue",
      ),
    60_000,
    "the queued entry to dispatch",
  );
  const t2 = await waitEnded(x.c, second.id);
  x.log(`steer: queued turn ${t2.status}\n${summarize(x.c, r.threadId)}`);
  check(t2.status === "completed", "queued turn completed");
  check(
    /STEERED/.test(assistantText(x.c, r.threadId, r.turnId)),
    "the steer reached the running turn",
  );
  check(/QUEUED-OK/.test(assistantText(x.c, r.threadId, second.id)), "the queued message ran");
}

export const RUN_CMD = `node -e "setInterval(()=>console.log('tick'),200)"`;

/** A Run session: output streams, Stop ends the whole tree. */
export async function runSession(x: Ctx): Promise<void> {
  const r = await newThread(x, CLAUDE, "Reply with exactly: ok", "run");
  await waitEnded(x.c, r.turnId);
  const save = [{ name: "App", run: RUN_CMD, beforeEachRun: null }];
  await x.c.call("runConfig.edit", { projectId: x.projectId, save });
  const s = (await x.c.call("runSession.start", { threadId: r.threadId })).result as {
    runSessionId: string;
    outputId: string;
  };
  x.c.subscribe("output", { outputId: s.outputId });
  await until(() => /tick/.test(outputText(x.c, s.outputId)), 20_000, "Run output");
  const tree = descendants(x.engine.pid).filter((p) =>
    ["node.exe", "cmd.exe", "mythra-spawn.exe"].includes(p.name.toLowerCase()),
  );
  const session = state(x.c).entities.runSession.get(s.runSessionId);
  x.log(
    `run: ${session?.status} pid ${session?.pid}, output ${outputText(x.c, s.outputId).length} bytes`,
  );
  check(session?.status === "running", "Run session running");
  await x.c.call("runSession.stop", { runSessionId: s.runSessionId });
  const ended = await until(
    () => {
      const v = state(x.c).entities.runSession.get(s.runSessionId);
      return v && ["exited", "failed", "lost"].includes(String(v.status)) ? v : null;
    },
    20_000,
    "Run to stop",
  );
  x.log(`run: stopped → ${ended.status} exit ${ended.exitCode}`);
  check(ended.status === "exited", "Run session exited");
  const runPid = Number(session?.pid);
  const runProc = tree.filter((p) => p.pid === runPid || p.ppid === runPid);
  check((await untilGone(runProc)).length === 0, "the Run tree exited");
}

export function outputText(c: MythraClient, outputId: string): string {
  const o = state(c).outputs.get(outputId) as { tail?: string; text?: string } | undefined;
  return String(o?.tail ?? o?.text ?? "");
}

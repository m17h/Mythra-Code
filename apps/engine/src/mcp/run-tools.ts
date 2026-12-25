// The Run button's tools (product.md §2.14): an agent saves the commands behind it and starts, stops
// and reads what runs. Whether it may is the engine's gate (core's delegation/run-gate.ts); each act
// is then the same command the UI sends, as the agent.
import { engine } from "@mythra/core";
import type { Principal, RunCommand, RunCommandDraft, RunSession } from "@mythra/protocol";
import type {
  RunCommandsArgs,
  RunCommandsOutcome,
  RunReadArgs,
  RunStartArgs,
  RunStartOutcome,
  RunStopArgs,
  RunStopOutcome,
} from "@mythra/protocol/mcp";
import { command, fail, type McpEngine, principalFor, query } from "./engine-calls.ts";

const TERMINAL_RUN = new Set(["exited", "failed", "lost"]);
/** How long `mythra_run_start` watches for an early end or an address before it answers. */
const SETTLE_MS = 6_000;
const SETTLE_STEP_MS = 200;
const SETTLE_BYTES = 4_000;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function gate<A extends engine.RunAct["action"]>(
  e: McpEngine,
  c: engine.AgentCaller,
  action: A,
  a: engine.RunGateAsk,
  signal: AbortSignal,
) {
  const g = await e.agent.runGate(c, a, signal);
  if (g.status === "go" && g.act.action !== action) {
    throw fail("refused", "That approval was for something else.");
  }
  if (g.status === "waiting") {
    const next =
      "The user hasn't approved yet. Call this tool again with only this requestId to keep waiting; ending your turn withdraws it.";
    return { ...g, next };
  }
  if (g.status === "declined") {
    const next = g.answered
      ? "The user said no. Go on without it, and don't ask again unless they bring it up."
      : "The approval closed without an answer.";
    return { status: g.status, next };
  }
  return g;
}

async function savedCommands(e: McpEngine, c: engine.AgentCaller) {
  const t = await e.store.get<{ project_id: string }>(
    "SELECT project_id FROM threads WHERE id = ?",
    [c.threadId],
  );
  const projectId = t?.project_id ?? "";
  return { projectId, commands: (await engine.loadRunConfig(e.store, projectId)).commands };
}

/** What a start runs, as the approval shows it. */
const whole = (c: RunCommand) => (c.beforeEachRun ? `${c.beforeEachRun} && ${c.run}` : c.run);

function named(commands: readonly RunCommand[], name: string): RunCommand {
  const found = commands.find((x) => same(x.name, name));
  if (found) return found;
  const names = commands.map((x) => x.name).join(", ") || "none";
  throw fail("not_found", `No Run command called ${name}. Saved: ${names}.`);
}

const listed = (commands: readonly RunCommand[]): RunCommandsOutcome["commands"] =>
  commands.map(({ id: _i, run, beforeEachRun, ...rest }, i) => ({
    ...rest,
    command: run,
    beforeEachRun,
    ...(i === 0 ? { default: true } : {}),
  }));

export async function runCommands(
  e: McpEngine,
  c: engine.AgentCaller,
  a: RunCommandsArgs,
  signal: AbortSignal,
): Promise<RunCommandsOutcome> {
  const p = await principalFor(e, c);
  const before = await savedCommands(e, c);
  let ask: engine.RunGateAsk;
  if (a.requestId) ask = { requestId: a.requestId };
  else {
    if (!a.save?.length && !a.remove?.length) {
      return { status: "ok", commands: listed(before.commands) };
    }
    const save = (a.save ?? []).map(
      ({ command: run, beforeEachRun = null, default: _d, ...rest }): RunCommandDraft => ({
        ...rest,
        run,
        beforeEachRun,
      }),
    );
    for (const name of a.remove ?? []) named(before.commands, name);
    const makeDefault = a.save?.find((s) => s.default)?.name;
    ask = {
      act: {
        kind: "runControl",
        action: "save",
        ...(save.length ? { save } : {}),
        ...(a.remove?.length ? { remove: a.remove } : {}),
        ...(makeDefault ? { makeDefault } : {}),
      },
    };
  }
  const g = await gate(e, c, "save", ask, signal);
  if (g.status !== "go") return { ...g, commands: listed(before.commands) };
  const { save = [], remove = [], makeDefault } = g.act;
  // By name on what is saved now: the user may have edited them while the agent waited.
  const now = await savedCommands(e, c);
  const idOf = (name: string) => now.commands.find((x) => same(x.name, name))?.id;
  const { config } = await command<{ config: { commands: RunCommand[] } }>(e, p, "runConfig.edit", {
    projectId: now.projectId,
    save: save.map((s) => ({ ...s, ...(idOf(s.name) ? { id: idOf(s.name) } : {}) })),
    remove: remove.flatMap((name) => idOf(name) ?? []),
    ...(makeDefault ? { makeDefault } : {}),
  });
  await e.agent.runCommandsChanged(c, changeWords(save, remove));
  return { status: "ok", commands: listed(config.commands) };
}

/** The thread's notice: "Set the Run commands Dev server (pnpm dev) and Tests (pnpm test)". */
function changeWords(save: readonly RunCommandDraft[], remove: readonly string[]): string {
  const and = (xs: string[]) =>
    xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? "");
  const noun = (n: number) => (n > 1 ? "Run commands" : "Run command");
  const parts = [
    ...(save.length
      ? [`Set the ${noun(save.length)} ${and(save.map((s) => `${s.name} (${s.run})`))}`]
      : []),
    ...(remove.length ? [`Removed the ${noun(remove.length)} ${and([...remove])}`] : []),
  ];
  return parts.join(". ");
}

async function runSessions(e: McpEngine, threadId: string): Promise<RunSession[]> {
  const s = (await e.snapshot("thread", { threadId })).snapshot as { runSessions?: RunSession[] };
  return s.runSessions ?? [];
}

async function findRun(e: McpEngine, threadId: string, id?: string): Promise<RunSession> {
  const all = await runSessions(e, threadId);
  const found = id
    ? all.find((r) => r.id === id)
    : (all.find((r) => !TERMINAL_RUN.has(r.status)) ?? all.at(-1));
  if (!found)
    throw fail("not_found", id ? `No Run ${id} on this thread.` : "This thread has no Run.");
  return found;
}

export async function runStart(
  e: McpEngine,
  c: engine.AgentCaller,
  a: RunStartArgs,
  signal: AbortSignal,
): Promise<RunStartOutcome> {
  const p = await principalFor(e, c);
  let ask: engine.RunGateAsk;
  if (a.requestId) ask = { requestId: a.requestId };
  else {
    const { commands } = await savedCommands(e, c);
    const found = a.name ? named(commands, a.name) : commands[0];
    if (!found) {
      throw fail(
        "invalid_state",
        "This project has no Run command yet.",
        "Work out how to start it and save that with mythra_run_commands.",
      );
    }
    const live = (await runSessions(e, c.threadId)).find((r) => !TERMINAL_RUN.has(r.status));
    if (live) {
      throw fail(
        "invalid_state",
        `${live.name ?? live.command} is already running here.`,
        "Read it with mythra_run_read, or stop it first with mythra_run_stop.",
      );
    }
    ask = {
      act: {
        kind: "runControl",
        action: "start",
        name: found.name,
        command: whole(found),
        commandId: found.id,
      },
    };
  }
  const g = await gate(e, c, "start", ask, signal);
  if (g.status !== "go") return g;
  // The command may have been edited while the user was asked: only what they saw starts (I-S4).
  const now = (await savedCommands(e, c)).commands.find((x) => x.id === g.act.commandId);
  if (!now || whole(now) !== g.act.command) {
    throw fail(
      "invalid_state",
      "That Run command was changed or removed while you waited for approval, so it didn't start.",
      "Call mythra_run_start again to ask for the command as it's saved now.",
    );
  }
  const r = await command<{ runSessionId: string }>(e, p, "runSession.start", {
    threadId: c.threadId,
    ...(g.act.commandId ? { commandId: g.act.commandId } : {}),
  });
  const run = await settled(e, c.threadId, r.runSessionId, signal);
  const page = await readOutput(e, p, run.outputId, undefined, SETTLE_BYTES);
  const ended = TERMINAL_RUN.has(run.status);
  return {
    runSessionId: run.id,
    status: run.status,
    ...(ended ? { exitCode: run.exitCode ?? null } : {}),
    output: page.output,
    links: urls(run),
    next: ended
      ? "It already ended. If that's a failure, fix it or correct the saved command."
      : "It keeps running, and the user can see and stop it. Read more with mythra_run_read.",
  };
}

const urls = (run: RunSession) => [
  ...new Set(run.links.filter((l) => l.kind === "url").map((l) => l.target)),
];

/** The new Run once it ended, printed an address or outlived the wait: early failures reach the agent. */
async function settled(e: McpEngine, threadId: string, id: string, signal: AbortSignal) {
  const end = Date.now() + SETTLE_MS;
  for (;;) {
    const run = await findRun(e, threadId, id);
    const told = TERMINAL_RUN.has(run.status) || urls(run).length > 0;
    if (told || signal.aborted || Date.now() >= end) return run;
    await new Promise((r) => setTimeout(r, SETTLE_STEP_MS));
  }
}

export async function runStop(
  e: McpEngine,
  c: engine.AgentCaller,
  a: RunStopArgs,
  signal: AbortSignal,
): Promise<RunStopOutcome> {
  const p = await principalFor(e, c);
  const run = await findRun(e, c.threadId, a.runSessionId);
  // What this thread's agent started is its own to stop.
  const own = run.startedBy.kind === "agent" && run.threadId === c.threadId;
  if (!own || a.requestId) {
    const act: engine.RunAct = {
      kind: "runControl",
      action: "stop",
      name: run.name ?? run.command,
      command: run.command,
    };
    const g = await gate(e, c, "stop", a.requestId ? { requestId: a.requestId } : { act }, signal);
    if (g.status !== "go") return g;
    if (g.act.command !== run.command) throw fail("invalid_state", "Something else runs here now.");
  }
  await command(e, p, "runSession.stop", { runSessionId: run.id });
  return { status: "stopping" };
}

export async function runRead(e: McpEngine, c: engine.AgentCaller, a: RunReadArgs) {
  const p = await principalFor(e, c);
  const run = await findRun(e, c.threadId, a.runSessionId);
  const page = await readOutput(e, p, run.outputId, a.offset, a.maxBytes);
  return {
    runSessionId: run.id,
    status: run.status,
    exitCode: run.exitCode ?? null,
    ...page,
    eof: page.eof && TERMINAL_RUN.has(run.status),
    links: run.links.map((l) => ({ kind: l.kind, target: l.target })),
  };
}

/** A page of output; without `offset`, the newest `maxBytes` (from the output topic's tail). */
async function readOutput(
  e: McpEngine,
  p: Principal,
  outputId: string,
  offset: number | undefined,
  maxBytes: number,
) {
  if (offset !== undefined) {
    const r = await query<{ data: string; offset: number; eof: boolean }>(e, p, "output.read", {
      outputId,
      offset,
      length: maxBytes,
    });
    return {
      output: r.data,
      offset: r.offset,
      nextOffset: r.offset + Buffer.byteLength(r.data),
      eof: r.eof,
    };
  }
  const s = (await e.snapshot("output", { outputId })).snapshot as {
    tail: string;
    tailOffset: number;
  };
  const bytes = Buffer.from(s.tail, "utf8");
  const from = Math.max(0, bytes.length - maxBytes);
  const end = s.tailOffset + bytes.length;
  return {
    output: bytes.subarray(from).toString("utf8"),
    offset: s.tailOffset + from,
    nextOffset: end,
    eof: true,
  };
}

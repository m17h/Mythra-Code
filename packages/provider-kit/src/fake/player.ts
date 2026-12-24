// Plays a FakeScript as a provider would: JSON lines in and out, over whatever pipes it's given. The
// fake adapter runs it as a process of its own (child.ts) or beside the test (local.ts).
// Ops in (adapter → player): init, send, steer, interrupt, respond.
// Frames out (player → adapter): ready, openFailed, resumeFailed, ev (a normalized event), req (an
// unknown request kind), steerRejected. Runtime imports stay dependency-free for a fast start.
import { existsSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { LineSplitter } from "../process/lines.ts";
import type { FakeScript, FakeStep, FakeTurn } from "./script.ts";

interface Running {
  n: number;
  interrupted: boolean;
  ignoreInterrupt: boolean;
  ended: boolean;
  wakers: Set<() => void>;
  steers: string[];
  answers: Map<string, unknown>;
  /** Default text item: a new one after anything but text (a tool, a request, a steer). */
  message: number;
  inText: boolean;
}

export interface PlayerPipes {
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  /** Ends the provider's process. */
  exit: (code: number) => void;
}

/** Re-checks every waiter; each one removes itself once its condition holds. */
function wake(t: Running): void {
  // Clearing them all here lost a sleep's waiter on a steer, so a later Stop never reached it.
  for (const w of [...t.wakers]) w();
}

const DEFAULT_TURN: FakeTurn = { steps: [{ op: "text", text: "ok" }] };

/** Starts playing; what it returns stops it where it is, as the end of its process would. */
export function play({ stdin, stdout, stderr, exit }: PlayerPipes): () => void {
  let script: FakeScript = { turns: [] };
  let turns: FakeTurn[] = [];
  let turnCount = 0;
  let current: Running | null = null;
  let ignoreEof = false;
  let stopped = false;
  let outChain: Promise<void> = Promise.resolve();

  function writeOut(obj: unknown): Promise<void> {
    const bytes = Buffer.from(`${JSON.stringify(obj)}\n`, "utf8");
    outChain = outChain.then(() => writeBytes(bytes));
    return outChain;
  }

  function writeRaw(line: string): Promise<void> {
    outChain = outChain.then(() => writeBytes(Buffer.from(`${line}\n`, "utf8")));
    return outChain;
  }

  async function writeBytes(bytes: Buffer): Promise<void> {
    if (stopped) return;
    const size = script.fragmentBytes ?? 0;
    if (size <= 0) {
      await new Promise<void>((r) => stdout.write(bytes, () => r()));
      return;
    }
    for (let i = 0; i < bytes.length; i += size) {
      await new Promise<void>((r) => stdout.write(bytes.subarray(i, i + size), () => r()));
      await new Promise((r) => setImmediate(r));
    }
  }

  const ev = (e: Record<string, unknown>) => writeOut({ k: "ev", ev: e });

  /** Resolves when `ready()` is true or the turn is interrupted. */
  function until(t: Running, ready: () => boolean, ms?: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const check = () => {
        if (stopped || ready() || (t.interrupted && !t.ignoreInterrupt)) {
          t.wakers.delete(check);
          if (timer) clearTimeout(timer);
          resolve();
          return true;
        }
        return false;
      };
      const timer =
        ms === undefined
          ? null
          : setTimeout(() => {
              t.wakers.delete(check);
              resolve();
            }, ms);
      if (!check()) t.wakers.add(check);
    });
  }

  async function endTurn(t: Running, e: Record<string, unknown>): Promise<void> {
    if (t.ended) return;
    t.ended = true;
    if (current === t) current = null;
    await ev({ type: "turn.ended", ...e });
  }

  async function runStep(s: FakeStep, t: Running): Promise<void> {
    switch (s.op) {
      case "start":
        return ev({ type: "turn.started", providerTurnId: `fake-turn-${t.n}` });
      case "text": {
        // Like Claude and Codex, words after a tool call or a steer are a new message, not more
        // of the last one; joining them ran sentences together ("…run it.Understood…").
        if (!t.inText) t.message += 1;
        t.inText = true;
        const id = s.id ?? (t.message === 1 ? `msg-${t.n}` : `msg-${t.n}-${t.message}`);
        const chunk = s.chunk && s.chunk > 0 ? s.chunk : s.text.length || 1;
        const chars = Array.from(s.text);
        for (let i = 0; i < chars.length; i += chunk) {
          await ev({
            type: "text.delta",
            channel: s.channel ?? "assistant",
            itemId: id,
            delta: chars.slice(i, i + chunk).join(""),
          });
          if (s.everyMs === undefined) continue;
          await until(t, () => false, s.everyMs);
          if (t.interrupted) return;
        }
        return;
      }
      case "toolStart": {
        const { op: _op, id, kind, cmd, parentId, ...rest } = s;
        return ev({
          type: "tool.started",
          itemId: id,
          tool: kind,
          ...rest,
          ...(parentId ? { parentItemId: parentId } : {}),
          ...(cmd ? { command: { cmd } } : {}),
        });
      }
      case "toolOutput":
        return ev({ type: "tool.updated", itemId: s.id, output: s.output });
      case "image":
        return ev({
          type: "image",
          itemId: s.id,
          source: s.source,
          image:
            s.path === undefined
              ? { kind: "base64", data: s.base64 ?? "", ...(s.mime ? { mime: s.mime } : {}) }
              : { kind: "path", path: s.path },
          ...(s.alt ? { alt: s.alt } : {}),
        });
      case "toolEnd":
        return ev({
          type: "tool.completed",
          itemId: s.id,
          status: s.status ?? "done",
          ...(s.exitCode === undefined ? {} : { exitCode: s.exitCode }),
        });
      case "approval":
      case "question":
      case "unknownRequest": {
        if (s.op === "unknownRequest") await writeOut({ k: "req", id: s.id, method: s.method });
        else if (s.op === "approval") {
          const prompt = {
            kind: "approval",
            action: s.action ?? "other",
            title: s.title,
            ...(s.command ? { command: s.command } : {}),
          };
          const options = [
            { id: "allow", label: "Allow", kind: "allow" },
            ...(s.session
              ? [{ id: "session", label: "Allow for this session", kind: "allowSession" }]
              : []),
            { id: "deny", label: "Deny", kind: "deny" },
          ];
          await ev({ type: "request.opened", requestId: s.id, prompt, options });
        } else {
          const options = s.options?.map((label, i) => ({ id: `o${i + 1}`, label }));
          const q = {
            id: "q1",
            text: s.text,
            multiSelect: false,
            allowText: true,
            ...(options ? { options } : {}),
          };
          await ev({
            type: "request.opened",
            requestId: s.id,
            prompt: { kind: "question", questions: s.questions ?? [q] },
            options: [],
          });
        }
        await until(t, () => t.answers.has(s.id));
        if (t.answers.has(s.id)) {
          await ev({
            type: "diagnostic",
            level: "info",
            message: `answered ${s.id}: ${JSON.stringify(t.answers.get(s.id))}`,
          });
        } else if (s.op !== "unknownRequest") {
          await ev({ type: "request.withdrawn", requestId: s.id, reason: "turnEnded" });
        }
        return;
      }
      case "plan":
        return ev({ type: "plan.updated", steps: s.steps });
      case "usage":
        return ev({
          type: "usage",
          usage: {
            inputTokens: s.input,
            outputTokens: s.output,
            cachedInputTokens: s.cached ?? 0,
            costUsdHint: s.cost ?? null,
            scope: s.scope ?? "turn",
          },
        });
      case "sleep":
        return until(t, () => false, s.ms);
      case "hold":
        while (!stopped && existsSync(s.file) && (!t.interrupted || t.ignoreInterrupt)) {
          await until(t, () => false, 10);
        }
        return;
      case "waitSteer": {
        const seen = t.steers.length;
        return until(t, () => t.steers.length > seen);
      }
      case "process": {
        const { spawn } = await import("node:child_process");
        // Detached, or Node would end it with this process, which no real provider does.
        spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], {
          detached: true,
          stdio: ["ignore", "inherit", "ignore"],
          windowsHide: true,
        }).unref();
        return;
      }
      case "garbage":
        return writeRaw(s.line);
      case "hang":
        t.ignoreInterrupt = true;
        ignoreEof = s.ignoreEof ?? false;
        // Keep the process alive with nothing to do; only a kill ends it.
        if (ignoreEof) setInterval(() => {}, 60_000);
        return new Promise<void>(() => {});
      case "exit":
        await outChain;
        if (s.stderr) await new Promise<void>((r) => stderr.write(`${s.stderr}\n`, () => r()));
        exit(s.code);
        return;
      case "end":
        return endTurn(t, s.error ? { status: s.status, error: s.error } : { status: s.status });
    }
  }

  async function runTurn(spec: FakeTurn, n: number): Promise<void> {
    const t: Running = {
      n,
      interrupted: false,
      ignoreInterrupt: false,
      ended: false,
      wakers: new Set(),
      steers: [],
      answers: new Map(),
      message: 0,
      inText: false,
    };
    current = t;
    if ((spec.start ?? "auto") === "auto") await runStep({ op: "start" }, t);
    for (const step of spec.steps) {
      if (stopped || (t.interrupted && !t.ended)) break;
      if (step.op !== "text" && step.op !== "sleep" && step.op !== "usage") t.inText = false;
      await runStep(step, t);
    }
    await endTurn(t, t.interrupted ? { status: "interrupted" } : { status: "completed" });
  }

  function handle(op: Record<string, unknown>): void {
    switch (op.op) {
      case "init": {
        script = op.script as FakeScript;
        const s = script.session ?? {};
        const resume = typeof op.resume === "string" ? op.resume : null;
        turns = resume ? (script.resumeTurns ?? script.turns) : script.turns;
        if (s.openError === "crash") {
          stderr.write("fake provider: crashed at startup\n", () => exit(3));
          return;
        }
        if (s.openError) {
          void writeOut({
            k: "openFailed",
            code: s.openError,
            message: `fake provider refused to open: ${s.openError}`,
          });
          return;
        }
        if (resume && s.resumable === false) {
          void writeOut({ k: "resumeFailed", message: `no session ${resume}` });
          return;
        }
        void writeOut({
          k: "ready",
          sessionId: resume ?? s.sessionId ?? "fake-session-1",
          model: s.model ?? "fake-model",
          version: s.version ?? "fake-1.0.0",
          billing: s.billing ?? "subscription",
          authLabel: s.authLabel ?? "Fake subscription",
        });
        if (resume && s.usedBefore) {
          const { input, output } = s.usedBefore;
          const usage = { inputTokens: input, outputTokens: output, cachedInputTokens: 0 };
          void ev({ type: "usage", usage: { ...usage, costUsdHint: null, scope: "cumulative" } });
        }
        return;
      }
      case "send": {
        const spec = turns[turnCount] ?? DEFAULT_TURN;
        turnCount++;
        void runTurn(spec, turnCount);
        return;
      }
      case "steer": {
        const t = current;
        const steerId = String(op.steerId);
        if (!t || t.ended || script.caps?.steerReply === "refuse") {
          void writeOut({ k: "steerRejected", steerId });
          return;
        }
        t.steers.push(String((op.input as { text?: string })?.text ?? ""));
        t.inText = false;
        void ev({ type: "steer.accepted", steerId });
        wake(t);
        return;
      }
      case "interrupt": {
        const t = current;
        if (!t || t.ignoreInterrupt) return;
        t.interrupted = true;
        wake(t);
        return;
      }
      case "respond": {
        const t = current;
        if (!t) return;
        t.answers.set(String(op.requestId), op.answer);
        wake(t);
        return;
      }
    }
  }

  const splitter = new LineSplitter();
  stdin.on("data", (chunk: Buffer) => {
    for (const line of splitter.push(chunk)) {
      try {
        handle(JSON.parse(line) as Record<string, unknown>);
      } catch (e) {
        stderr.write(`fake provider: bad input line: ${String(e)}\n`);
      }
    }
  });
  // Like `codex app-server`: stdin EOF means shut down, unless a `hang` step says otherwise.
  stdin.on("end", () => {
    if (!ignoreEof) void outChain.then(() => exit(0));
  });
  return () => {
    stopped = true;
    if (current) wake(current);
  };
}

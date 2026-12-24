// The fake provider without a process of its own: the same player behind the same supervision, on pipes
// in memory. Windows starts only so many processes a second, and a test of the engine needs a
// provider's answers, not its process. What only a process can do still gets one (`needsProcess`).
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { type ProcessSpec, type ProviderProcess, supervise } from "../process/spawn.ts";
import { play } from "./player.ts";
import type { FakeScript } from "./script.ts";

/** Whether the script dies, hangs or starts a program, which has to be a real process's doing. */
export function needsProcess(script: FakeScript): boolean {
  const steps = [...script.turns, ...(script.resumeTurns ?? [])].flatMap((t) => t.steps);
  return (
    script.session?.openError === "crash" ||
    steps.some((s) => s.op === "exit" || s.op === "hang" || s.op === "process")
  );
}

export function startLocal(spec: ProcessSpec): ProviderProcess {
  const pipes = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  };
  const child = Object.assign(new EventEmitter(), pipes, {
    pid: undefined,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: () => end(null, "SIGTERM"),
  });
  const end = (code: number | null, signal: NodeJS.Signals | null) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.exitCode = code;
    child.signalCode = signal;
    stop();
    pipes.stdout.end();
    pipes.stderr.end();
    pipes.stdin.destroy();
    setImmediate(() => child.emit("exit", code, signal));
  };
  const stop = play({ ...pipes, exit: (code) => end(code, null) });
  return supervise(child, spec, false);
}

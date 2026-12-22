// One shell command line, run to its end: what a check of either kind starts, and what a
// reproduction check sets its copy up with. The whole tree is killed at the time limit or an abort.
import { TextDecoder } from "node:util";
import type { Env, ExitInfo, Spawner } from "../spawner.ts";

export type CheckRunOutcome = "passed" | "failed" | "errored" | "timedOut" | "cancelled";

export const DEFAULT_TIMEOUT_SEC = 600;
/** cmd.exe's and POSIX shells' exit codes for "command not found". */
const NOT_FOUND = process.platform === "win32" ? 9009 : 127;

export interface LineRequest {
  spawner: Spawner;
  line: string;
  cwd: string;
  env: Env | undefined;
  timeoutMs: number;
  signal: AbortSignal | undefined;
  /** Output as it arrives, whole characters only. */
  onText(text: string): void;
  /** Arms the timeout (default `setTimeout`); returns a cancel. */
  setTimer?: ((ms: number, fire: () => void) => () => void) | undefined;
}

export interface LineEnd {
  info: ExitInfo;
  /** Why it was killed, if it was. */
  ended: "timedOut" | "cancelled" | null;
}

export async function runLine(req: LineRequest): Promise<LineEnd> {
  const proc = req.spawner.spawn({
    command: { kind: "shell", line: req.line },
    cwd: req.cwd,
    env: req.env ?? process.env,
  });
  const decoder = new TextDecoder("utf-8");
  const onData = (chunk: Buffer) => {
    const text = decoder.decode(chunk, { stream: true });
    if (text) req.onText(text);
  };
  proc.onStdout(onData);
  proc.onStderr(onData);

  let ended: LineEnd["ended"] = null;
  const stop = (why: "timedOut" | "cancelled") => {
    ended ??= why;
    void proc.killTree();
  };
  const setTimer =
    req.setTimer ??
    ((ms: number, fire: () => void) => {
      const t = setTimeout(fire, ms);
      return () => clearTimeout(t);
    });
  const cancelTimer = setTimer(req.timeoutMs, () => stop("timedOut"));
  const onAbort = () => stop("cancelled");
  req.signal?.addEventListener("abort", onAbort, { once: true });
  if (req.signal?.aborted) onAbort();
  try {
    const info = await proc.exited;
    const tail = decoder.decode();
    if (tail) req.onText(tail);
    return { info, ended };
  } finally {
    cancelTimer();
    req.signal?.removeEventListener("abort", onAbort);
  }
}

/** What a finished command line says as a check's result (K6, K7, K9). */
export function lineStatus({ info, ended }: LineEnd): {
  status: CheckRunOutcome;
  exitCode?: number;
  error?: string;
} {
  if (info.kind === "error") return { status: "errored", error: info.message };
  const code = info.code === null ? {} : { exitCode: info.code };
  if (ended) return { ...code, status: ended };
  if (info.code === NOT_FOUND) {
    return { ...code, status: "errored", error: "Command or tool not found" };
  }
  return { ...code, status: info.code === 0 ? "passed" : "failed" };
}

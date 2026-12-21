// One run of a reproduction check (M4.4, lifecycle.md K12-K14) in a throwaway copy of a tree: the
// project's worktree setup command, the approved scripts over whatever the tree holds, then the
// command. The base and every attempt go through exactly this, so a difference in the result comes
// from the attempt's changes. The scripts go in after the setup, which may run the tree's own code.
// The caller makes the copy and removes it; nothing in it outlives the run, so it isn't snapshotted.
import type { CheckDefinition } from "@mythra/protocol";
import { OutputBuffer } from "../output.ts";
import type { Env, Spawner } from "../spawner.ts";
import { type CheckRunOutcome, DEFAULT_TIMEOUT_SEC, lineStatus, runLine } from "./line.ts";
import { type Pin, placePins } from "./pins.ts";
import { insideCheckout } from "./runner.ts";
import { probeToolchain } from "./toolchain.ts";

export interface ReproductionRequest {
  spawner: Spawner;
  /** The copy, already holding the tree. */
  dir: string;
  definition: Pick<CheckDefinition, "command" | "cwd" | "timeoutSec">;
  pins: readonly Pin[];
  /** What a new worktree of the project is set up with, if anything. */
  setupCommand: string | null;
  setupTimeoutMs: number;
  env?: Env | undefined;
  signal?: AbortSignal | undefined;
  /** Full output spill file. */
  outputPath?: string;
  /** Output kept in memory. Default 4 MiB. */
  maxOutputBytes?: number;
  onOutput?: (data: string, offset: number) => void;
  /** The copy is set up and the command starts. */
  onRunning?: () => void;
}

export interface ReproductionRecord {
  status: CheckRunOutcome;
  exitCode?: number;
  toolchain: Record<string, string>;
  /** The command alone, without the setup. */
  durationMs: number;
  outputTruncated: boolean;
}

export async function runReproduction(req: ReproductionRequest): Promise<ReproductionRecord> {
  const output = new OutputBuffer({
    capacityBytes: req.maxOutputBytes ?? 4 * 1024 * 1024,
    ...(req.outputPath ? { spillPath: req.outputPath } : {}),
  });
  try {
    return await run(req, output);
  } finally {
    await output.end();
  }
}

async function run(req: ReproductionRequest, output: OutputBuffer): Promise<ReproductionRecord> {
  const def = req.definition;
  let toolchain: Record<string, string> = {};
  let durationMs = 0;
  const write = (text: string) => {
    const offset = output.append(text);
    req.onOutput?.(text, offset);
  };
  const end = (status: CheckRunOutcome, note?: string, exitCode?: number): ReproductionRecord => {
    if (note) write(`${note}\n`);
    return {
      status,
      ...(exitCode === undefined ? {} : { exitCode }),
      toolchain,
      durationMs,
      outputTruncated: output.truncated,
    };
  };
  const line = (command: string, cwd: string, timeoutMs: number) => {
    write(`$ ${command}\n`);
    const { spawner, env, signal } = req;
    return runLine({ spawner, line: command, cwd, env, timeoutMs, signal, onText: write });
  };

  if (req.setupCommand) {
    const setup = lineStatus(await line(req.setupCommand, req.dir, req.setupTimeoutMs));
    if (setup.status === "cancelled") return end("cancelled");
    if (setup.status !== "passed") {
      // Never "failed": the check didn't run, so this says nothing about the files.
      const slow = setup.status === "timedOut" ? "took too long" : "failed";
      const why = setup.error ?? `The setup command ${slow}`;
      return end("errored", `\n${why}. The check didn't run.`);
    }
    write("\n");
  }
  for (const p of await placePins(req.dir, def, req.pins)) {
    write(`Put the approved ${p} in place.\n`);
  }
  const cwd = insideCheckout(req.dir, def.cwd);
  if (cwd === null) return end("errored", "The check's folder is outside the checkout.");
  if (req.signal?.aborted) return end("cancelled");
  req.onRunning?.();
  const probed = probeToolchain(req.spawner, def.command, {
    cwd,
    ...(req.env ? { env: req.env } : {}),
  }).catch(() => ({}));
  const started = Date.now();
  const r = lineStatus(
    await line(def.command, cwd, (def.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000),
  );
  durationMs = Date.now() - started;
  toolchain = await probed;
  return end(r.status, r.error, r.exitCode);
}

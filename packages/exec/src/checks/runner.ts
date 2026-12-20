// One candidate check run (lifecycle.md §9.1, K2-K9): snapshot, verify the approved definition,
// run the command in the attempt's worktree with a timeout, snapshot again to catch mutations.
// The engine holds the writer lease around this call and maps the record onto a `CheckRun` row.
import path from "node:path";
import { TextDecoder } from "node:util";
import { captureSnapshot, diffTrees, type Git, treeIdentity } from "@mythra/git";
import type { CheckDefinition } from "@mythra/protocol";
import { OutputBuffer } from "../output.ts";
import type { Env, ExitInfo, Spawner } from "../spawner.ts";
import { type CheckInputs, verifyInputHashes } from "./definition.ts";
import { probeToolchain } from "./toolchain.ts";

export type CheckRunOutcome = "passed" | "failed" | "errored" | "timedOut" | "cancelled";

export interface CheckRunRequest {
  spawner: Spawner;
  git: Git;
  /** The attempt's checkout (worktree). */
  checkoutDir: string;
  definition: CheckInputs &
    Partial<Pick<CheckDefinition, "timeoutSec">> &
    Pick<CheckDefinition, "inputHashes">;
  /** Where the definition's input files are hashed. Default the checkout. */
  projectDir?: string;
  /** Snapshot ref scope, e.g. the attempt id. Default `checks`. */
  snapshotScope?: string;
  /** Full output spill file. */
  outputPath?: string;
  /** Output kept in the record. Default 4 MiB. */
  maxOutputBytes?: number;
  signal?: AbortSignal;
  env?: Env;
  onOutput?: (data: string, offset: number) => void;
  /** Toolchain versions; default probes allowlisted tools through the spawner. */
  probeToolchain?: (command: string, cwd: string) => Promise<Record<string, string>>;
  now?: () => number;
  /** Arms the timeout (default `setTimeout`); tests fire it when they choose. Returns a cancel. */
  setTimer?: (ms: number, fire: () => void) => () => void;
}

export interface CheckRunRecord {
  status: CheckRunOutcome;
  /** K4: the definition changed since approval; it needs re-approval and nothing ran. */
  needsReapproval?: string[];
  error?: string;
  command: string;
  cwd: string;
  /** Tree the check ran on (Git object id) and its identity, which staleness compares. */
  tree: string;
  treeIdentity: string;
  snapshotBefore: string;
  treeAfter?: string;
  treeAfterIdentity?: string;
  snapshotAfter?: string;
  mutated?: boolean;
  mutatedFiles?: string[];
  toolchain: Record<string, string>;
  exitCode?: number;
  durationMs: number;
  output: string;
  outputSize: number;
  outputTruncated: boolean;
  startedAt: number;
  endedAt: number;
}

const DEFAULT_TIMEOUT_SEC = 600;
const MAX_MUTATED_FILES = 200;
/** cmd.exe's and POSIX shells' exit codes for "command not found". */
const NOT_FOUND = process.platform === "win32" ? 9009 : 127;

function insideCheckout(checkoutDir: string, rel: string | undefined): string | null {
  const cwd = path.resolve(checkoutDir, rel ?? ".");
  const r = path.relative(path.resolve(checkoutDir), cwd);
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)) ? cwd : null;
}

export async function runCheck(req: CheckRunRequest): Promise<CheckRunRecord> {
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

async function run(req: CheckRunRequest, output: OutputBuffer): Promise<CheckRunRecord> {
  const now = req.now ?? Date.now;
  const startedAt = now();
  const def = req.definition;
  const scope = req.snapshotScope ?? "checks";

  // K2: the tree the result is bound to.
  const before = await captureSnapshot(req.git, req.checkoutDir, { scope, label: "checkBefore" });
  const base = {
    command: def.command,
    cwd: path.resolve(req.checkoutDir, def.cwd ?? "."),
    tree: before.tree,
    treeIdentity: treeIdentity(before),
    snapshotBefore: before.ref,
    toolchain: {} as Record<string, string>,
  };
  const finish = async (rest: Partial<CheckRunRecord> & { status: CheckRunOutcome }) => {
    await output.end();
    const endedAt = now();
    return {
      ...base,
      ...rest,
      durationMs: endedAt - startedAt,
      output: output.text(),
      outputSize: output.size,
      outputTruncated: output.truncated,
      startedAt,
      endedAt,
    } satisfies CheckRunRecord;
  };

  // K3/K4: only the definition Morgan approved runs.
  const inputs = await verifyInputHashes(req.projectDir ?? req.checkoutDir, def);
  if (!inputs.ok) return finish({ status: "cancelled", needsReapproval: inputs.changed });
  const cwd = insideCheckout(req.checkoutDir, def.cwd);
  if (cwd === null)
    return finish({ status: "errored", error: "The check's cwd is outside the checkout" });
  if (req.signal?.aborted) return finish({ status: "cancelled" });

  const toolchainP = (
    req.probeToolchain ??
    ((command, at) =>
      probeToolchain(req.spawner, command, { cwd: at, ...(req.env ? { env: req.env } : {}) }))
  )(def.command, cwd).catch(() => ({}));

  const proc = req.spawner.spawn({
    command: { kind: "shell", line: def.command },
    cwd,
    env: req.env ?? process.env,
  });
  const decoder = new TextDecoder("utf-8");
  const onData = (chunk: Buffer) => {
    const text = decoder.decode(chunk, { stream: true });
    if (!text) return;
    const offset = output.append(text);
    req.onOutput?.(text, offset);
  };
  proc.onStdout(onData);
  proc.onStderr(onData);

  let ended: "timedOut" | "cancelled" | null = null;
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
  const cancelTimer = setTimer((def.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000, () =>
    stop("timedOut"),
  );
  const onAbort = () => stop("cancelled");
  req.signal?.addEventListener("abort", onAbort, { once: true });
  let info: ExitInfo;
  try {
    info = await proc.exited;
  } finally {
    cancelTimer();
    req.signal?.removeEventListener("abort", onAbort);
  }
  const tail = decoder.decode();
  if (tail) output.append(tail);
  base.toolchain = await toolchainP;

  // K5/K6: what the check left behind.
  const after = await captureSnapshot(req.git, req.checkoutDir, { scope, label: "checkAfter" });
  const mutated = after.tree !== before.tree;
  const mutatedFiles = mutated
    ? (
        await diffTrees(req.git, req.checkoutDir, before.tree, after.tree, {
          maxFiles: MAX_MUTATED_FILES,
          renames: false,
        })
      ).files.map((f) => f.path)
    : [];
  const verify = {
    treeAfter: after.tree,
    treeAfterIdentity: treeIdentity(after),
    snapshotAfter: after.ref,
    mutated,
    mutatedFiles,
  };

  if (info.kind === "error") return finish({ ...verify, status: "errored", error: info.message });
  const exitCode = info.code ?? undefined;
  const code = exitCode === undefined ? {} : { exitCode };
  if (ended) return finish({ ...verify, ...code, status: ended });
  if (exitCode === NOT_FOUND) {
    return finish({ ...verify, ...code, status: "errored", error: "Command or tool not found" });
  }
  return finish({ ...verify, ...code, status: exitCode === 0 ? "passed" : "failed" });
}

// Runs the SDK's Claude process through provider-kit's launcher (`mythra-spawn`: a Job Object on
// Windows, a process group on macOS), so killing it kills shells, MCP servers and language servers
// the CLI started. The SDK only kills its direct child.
// quirk: CLAUDE-016
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import type { ProcessLauncher, ProviderProcess } from "@mythra/provider-kit";

export interface BridgedProcess {
  readonly sdk: SpawnedProcess;
  readonly proc: ProviderProcess;
}

/**
 * Starts the process the SDK asked for and adapts it to the SDK's `SpawnedProcess`. Stdout is
 * read through provider-kit's supervised line reader, which never waits on pipe EOF and drains
 * stderr so a chatty child can't block (CLAUDE-029 is obsolete with the SDK, but we supply the
 * spawn here, so we keep draining).
 * quirk: CLAUDE-016
 */
export function bridgeSpawn(
  launcher: ProcessLauncher,
  o: SpawnOptions,
  onStderr: (text: string) => void,
): BridgedProcess {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.env)) if (v !== undefined) env[k] = v;
  // The SDK runs cli.js installs as `node cli.js`; a bare name can't be launched.
  // quirk: CLAUDE-056
  const command = o.command === "node" ? process.execPath : o.command;
  const proc = launcher.spawn({
    command,
    args: o.args,
    cwd: o.cwd ?? process.cwd(),
    env,
    onStderr,
  });
  const events = new EventEmitter();
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  let killed = false;

  const stdout = new Readable({ read() {} });
  void (async () => {
    try {
      for await (const line of proc.lines) stdout.push(`${line}\n`);
    } finally {
      stdout.push(null);
    }
  })();

  const stdin = new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      proc.write(typeof chunk === "string" ? chunk : chunk.toString("utf8")).then(
        () => cb(),
        (err: unknown) => cb(err instanceof Error ? err : new Error(String(err))),
      );
    },
    final(cb) {
      proc.endInput();
      cb();
    },
  });
  stdin.on("error", () => {});

  void proc.exited.then((info) => {
    exitCode = info.code;
    signalCode = (info.signal as NodeJS.Signals | null) ?? null;
    if (info.spawnError) events.emit("error", new Error(info.spawnError));
    events.emit("exit", info.code, signalCode);
  });

  const sdk: SpawnedProcess = {
    stdin,
    stdout,
    get killed() {
      return killed;
    },
    get exitCode() {
      return exitCode;
    },
    get signalCode() {
      return signalCode;
    },
    kill(signal?: NodeJS.Signals | number) {
      // The SDK sends SIGTERM first on close, then SIGKILL 5 s later. SIGTERM would cut off the
      // transcript save, and its stdin is already closed, so only the escalation kills.
      // quirk: CLAUDE-015
      if (signal === "SIGTERM") return true;
      killed = true;
      // Kills the child we spawned (the helper, hence the tree); never by PID or image name.
      proc.kill();
      return true;
    },
    on: (event: "exit" | "error", listener: (...args: never[]) => void) => {
      events.on(event, listener as (...a: unknown[]) => void);
    },
    once: (event: "exit" | "error", listener: (...args: never[]) => void) => {
      events.once(event, listener as (...a: unknown[]) => void);
    },
    off: (event: "exit" | "error", listener: (...args: never[]) => void) => {
      events.off(event, listener as (...a: unknown[]) => void);
    },
  } as SpawnedProcess;
  return { sdk, proc };
}

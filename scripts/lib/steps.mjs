// Named steps for the release and staging scripts (AGENTS.md › Releases): every step has a hard time
// limit, and one that hits it stops and prints its name and its log. Nothing waits indefinitely.
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { killTree } from "./proc.mjs";

const TAIL_LINES = 20;

/** A step that failed or hit its limit. What went wrong is already printed. */
export class StepError extends Error {}

/** The command line asked for nothing, or for something unclear. Exits with 64. */
export class UsageError extends Error {}

export function duration(ms) {
  return ms < 90_000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60_000).toFixed(1)} min`;
}

/**
 * Runs a command inside a step: its output goes to the step's log, and the step's limit ends its
 * whole process tree.
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function exec(cmd, args, { log, signal, cwd, env }) {
  log.write(`> ${[cmd, ...args].join(" ")}\n\n`);
  return new Promise((done, fail) => {
    const stdio = ["ignore", "pipe", "pipe"];
    const child = spawn(cmd, args, { cwd, env, stdio, windowsHide: true });
    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) {
      child[name].setEncoding("utf8").on("data", (text) => {
        output[name] += text;
        log.write(text);
      });
    }
    signal.addEventListener("abort", () => {
      killTree(child);
      // A grandchild that got away would keep the pipes, and this process, open.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    });
    child.on("error", fail);
    child.on("close", (code) => done({ code, ...output }));
  });
}

/**
 * @param {{ logDir: string, print?: (line: string) => void }} options `logDir` holds one file per step
 *   of this run; the last run's are deleted
 */
export function createSteps({ logDir, print = console.log }) {
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });
  let count = 0;

  /** Runs `work` as step `name`; `work` gets the step's log and a signal that fires at the limit. */
  async function step(name, limitMs, work) {
    count += 1;
    const slug = name.toLowerCase().replace(/[^a-z0-9.]+/g, "-");
    const file = join(logDir, `${String(count).padStart(2, "0")}-${slug}.log`);
    const log = createWriteStream(file);
    // Work that was stopped at its limit may still write once.
    log.on("error", () => {});
    const started = performance.now();
    const limit = new AbortController();
    let timer;
    const atLimit = new Promise((_, reject) => {
      timer = setTimeout(() => {
        limit.abort();
        reject(new Error(`stopped at its limit of ${duration(limitMs)}`));
      }, limitMs);
    });
    try {
      const result = await Promise.race([work({ log, signal: limit.signal }), atLimit]);
      print(`✔ ${name} (${duration(performance.now() - started)})`);
      return result;
    } catch (e) {
      print(`✖ ${name}: ${e.message}`);
      log.write(`\n${e.stack ?? e}\n`);
      log.end();
      await finished(log).catch(() => {});
      const lines = readFileSync(file, "utf8").trimEnd().split(/\r?\n/).slice(-TAIL_LINES);
      for (const line of lines) print(`  │ ${line}`);
      print(`  log: ${file}`);
      throw new StepError(`${name}: ${e.message}`);
    } finally {
      clearTimeout(timer);
      log.end();
    }
  }

  return {
    /** In-process work: `work({ log, signal })`. */
    task: step,

    /** A command. Its output goes to the log; resolves with its stdout. */
    run(name, cmd, args, { limitMs, cwd, env }) {
      return step(name, limitMs, async ({ log, signal }) => {
        const { code, stdout } = await exec(cmd, args, { log, signal, cwd, env });
        if (code !== 0) throw new Error(`exit code ${code}`);
        return stdout;
      });
    },
  };
}

/** Runs a script's main function: a step that failed has already said why. */
export async function runMain(main) {
  try {
    await main();
  } catch (e) {
    if (!(e instanceof StepError)) console.error(`✖ ${e.message}`);
    // Whatever a stopped step left behind must not keep the script alive.
    process.exit(e instanceof UsageError ? 64 : 1);
  }
}

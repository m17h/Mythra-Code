// Small process helpers for the repo scripts. Every child gets a hard timeout: nothing in
// `pnpm check` (or later, release tooling) may wait indefinitely.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** True when the module at `moduleUrl` is the script Node was started with. */
export function isMain(moduleUrl) {
  if (!process.argv[1]) return false;
  const norm = (p) => {
    const real = realpathSync(p);
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return norm(fileURLToPath(moduleUrl)) === norm(process.argv[1]);
}

/** Absolute path of a JS bin from a root devDependency, so it runs with `node` (no .cmd shims). */
export function binPath(pkgName, binName = pkgName) {
  const pkgDir = join(repoRoot, "node_modules", pkgName);
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[binName];
  if (!rel) throw new Error(`${pkgName} has no bin named ${binName}`);
  return join(pkgDir, rel);
}

/** Kill a child we spawned and still own, with its whole tree (tsc/biome start native children). */
export function killTree(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") {
    const args = ["/pid", String(child.pid), "/T", "/F"];
    spawnSync("taskkill", args, { stdio: "ignore", timeout: 10_000, windowsHide: true });
  } else {
    const below = descendants(child.pid);
    child.kill("SIGKILL");
    for (const pid of below) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ended with its parent.
      }
    }
  }
}

/** The PIDs below `root` right now, on a system without `taskkill /T`. */
function descendants(root) {
  const args = ["-axo", "pid=,ppid="];
  const { stdout } = spawnSync("ps", args, { encoding: "utf8", timeout: 10_000 });
  const table = (stdout ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const found = [root];
  for (const parent of found) {
    for (const [pid, ppid] of table) if (ppid === parent) found.push(pid);
  }
  return found.slice(1);
}

/**
 * Run `node <args>` and capture its output.
 * @returns {Promise<{ code: number | null, output: string, ms: number, timedOut: boolean }>}
 */
export function runNode(args, { timeoutMs, cwd = repoRoot, env = process.env } = {}) {
  const started = performance.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...env, FORCE_COLOR: env.FORCE_COLOR ?? "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let timedOut = false;
    child.stdout.on("data", (d) => {
      output += d;
    });
    child.stderr.on("data", (d) => {
      output += d;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on("error", (err) => {
      output += `${err.stack ?? err}\n`;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, output, ms: performance.now() - started, timedOut });
    });
  });
}

/** Map over items with at most `limit` promises in flight. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

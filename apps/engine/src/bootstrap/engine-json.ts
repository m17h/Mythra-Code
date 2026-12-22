// `engine.json` (protocol.md §1): written atomically after the engine listens, removed on a clean
// exit. It holds the bootstrap secret, so it lives in the user-only state folder and is created
// with mode 0600 (which only matters off Windows; there the folder's protected DACL does the work).
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { EngineJson } from "@mythra/protocol";

export function writeEngineJson(path: string, data: EngineJson): void {
  const valid = EngineJson.parse(data);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(valid, null, 2)}\n`, { mode: 0o600 });
  try {
    replaceFile(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const SHARING = new Set(["EPERM", "EACCES", "EBUSY"]);

// quirk: PLATFORM-029
// Windows refuses to rename over a file another process has open, and the shell and clients read
// `engine.json` all the time (a dead engine's copy is still there after a crash). Retry for a
// bounded time rather than fail start-up; anything else, or a hold past the budget, still throws.
// Pollers wake on the OS timer tick, as a sleeping retry does, so a retry right after a sleep lands
// on their read: each round tries again for a few milliseconds, and the sleeps are jittered.
function replaceFile(from: string, to: string, budgetMs = 10_000): void {
  const end = Date.now() + budgetMs;
  for (;;) {
    let last: unknown;
    const burstEnd = performance.now() + 3;
    do {
      try {
        renameSync(from, to);
        return;
      } catch (e) {
        if (!SHARING.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
        last = e;
      }
    } while (performance.now() < burstEnd);
    if (Date.now() >= end) throw last;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1 + Math.random() * 9);
  }
}

/** The parsed file, or null when it's missing or malformed. */
export function readEngineJson(path: string): EngineJson | null {
  try {
    const parsed = EngineJson.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Remove the file only if it still describes this engine instance. */
export function removeEngineJsonIfOurs(path: string, instanceId: string): void {
  if (readEngineJson(path)?.instanceId === instanceId) rmSync(path, { force: true });
}

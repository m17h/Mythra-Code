// The engine's own log (lifecycle.md B5: "redacted rotating log"). Its stdio is NUL once detached,
// so this file is the only place start-up failures show. Callers never pass secrets, tickets or
// user content; one rotation at 5 MB keeps it bounded.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export type Log = (msg: string) => void;

const MAX_BYTES = 5 * 1024 * 1024;
const CHECK_EVERY = 200;

export function createFileLog(dir: string, name = "engine.log"): Log {
  const file = join(dir, name);
  let writes = 0;
  return (msg) => {
    try {
      if (writes++ % CHECK_EVERY === 0) {
        mkdirSync(dir, { recursive: true });
        const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
        if (size > MAX_BYTES) renameSync(file, `${file}.1`);
      }
      appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${msg}\n`);
    } catch {
      // Logging must never take the engine down.
    }
  };
}

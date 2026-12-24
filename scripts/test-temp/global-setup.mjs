// Everything the tests put in the temp folder goes into one folder per run, deleted when the run ends.
// Each test still removes its own; this is for a run that `pnpm check` stops at its limit, or that
// crashes: what it left goes in one piece, in a later run.
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MARKER, PREFIX, sweep } from "./sweep.mjs";

export default async function setup() {
  // An engine's socket has to fit in 104 characters on macOS, whose own temp folder takes half of them.
  // /tmp is a link there, and Git gives real paths, which the tests compare with the ones they made.
  const parent = process.platform === "win32" ? tmpdir() : realpathSync("/tmp");
  const dir = mkdtempSync(join(parent, PREFIX));
  writeFileSync(join(dir, MARKER), String(process.pid));
  // The test workers, and what they start, get this environment.
  const names = ["TEMP", "TMP", "TMPDIR"];
  const before = names.map((name) => [name, process.env[name]]);
  for (const name of names) process.env[name] = dir;
  // Beside the tests, so they don't wait for it.
  const swept = sweep(parent);
  return async () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await swept;
    // Something may still have a file open; then a later run removes it.
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  };
}

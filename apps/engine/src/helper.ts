// `mythra-spawn` as this engine process finds it, and the state folder it makes user-only.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { type SecureDir, secureDirWith } from "./bootstrap/secure-dir.ts";
import { BUNDLED } from "./version.ts";

export const HELPER_NAME = process.platform === "win32" ? "mythra-spawn.exe" : "mythra-spawn";
export const helperPath = process.env.MYTHRA_SPAWN || join(dirname(process.execPath), HELPER_NAME);
export const haveHelper = BUNDLED || existsSync(helperPath);

const run = secureDirWith(helperPath);
let early: { dir: string; done: Promise<void> } | null = null;

/** Starts securing the state folder before the engine is there to wait for it (`secureDir`). */
export function secureEarly(dir: string): void {
  early = { dir, done: run(dir) };
  early.done.catch(() => {}); // the engine's start reports it
}

/** Resolves once `dir` is user-only, on the run `secureEarly` started if there was one. */
export const secureDir: SecureDir = (dir) => (early?.dir === dir ? early.done : run(dir));

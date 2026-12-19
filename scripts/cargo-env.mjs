// One shared Cargo target directory for every checkout and worktree (PLAN.md section 6), so
// worktrees never grow their own multi-GB target/. Tauri and cargo scripts spawn with
// `cargoEnv()`; an explicit CARGO_TARGET_DIR in the environment always wins.
//
//   node scripts/cargo-env.mjs          prints the directory
//   import { cargoEnv } from "./cargo-env.mjs"; spawn("cargo", args, { env: cargoEnv() })
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { isMain } from "./lib/proc.mjs";

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} platform
 * @param {string} home
 */
export function cargoTargetDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.CARGO_TARGET_DIR) return env.CARGO_TARGET_DIR;
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    return win32.join(localAppData, "mythra-dev", "cargo-target");
  }
  if (platform === "darwin") {
    return posix.join(home, "Library", "Caches", "mythra-dev", "cargo-target");
  }
  return posix.join(env.XDG_CACHE_HOME || posix.join(home, ".cache"), "mythra-dev", "cargo-target");
}

/** A copy of `env` with CARGO_TARGET_DIR set. */
export function cargoEnv(env = process.env) {
  return { ...env, CARGO_TARGET_DIR: cargoTargetDir(env) };
}

if (isMain(import.meta.url)) console.log(cargoTargetDir());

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
 * This project's per-user folder for build output, caches and release files, outside every checkout.
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} platform
 * @param {string} home
 */
export function devDir(env = process.env, platform = process.platform, home = homedir()) {
  if (platform === "win32") {
    return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "mythra-dev");
  }
  if (platform === "darwin") return posix.join(home, "Library", "Caches", "mythra-dev");
  return posix.join(env.XDG_CACHE_HOME || posix.join(home, ".cache"), "mythra-dev");
}

/** @param {Parameters<typeof devDir>} args */
export function cargoTargetDir(...args) {
  const [env = process.env, platform = process.platform] = args;
  if (env.CARGO_TARGET_DIR) return env.CARGO_TARGET_DIR;
  return (platform === "win32" ? win32 : posix).join(devDir(...args), "cargo-target");
}

/**
 * A copy of `env` with CARGO_TARGET_DIR set. On a Mac cargo doesn't strip: what its own tool leaves
 * can't always be loaded, macros included. macos-sign.mjs strips our programs with Apple's.
 */
// quirk: PLATFORM-104
export function cargoEnv(env = process.env) {
  const strip = process.platform === "darwin" ? { CARGO_PROFILE_RELEASE_STRIP: "false" } : {};
  return { ...env, ...strip, CARGO_TARGET_DIR: cargoTargetDir(env) };
}

if (isMain(import.meta.url)) console.log(cargoTargetDir());

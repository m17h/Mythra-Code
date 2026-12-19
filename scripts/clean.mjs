// Build hygiene (PLAN.md section 6): this PC must not slowly fill up with build output.
//
//   pnpm clean              dist/ (Vite builds and the esbuild engine bundle), Vite and tool caches,
//                           *.tsbuildinfo, staged sidecars, stray in-repo target/ dirs, and Tauri
//                           bundles in the shared Cargo target
//   pnpm clean:deep         all of the above, plus `pnpm store prune` and the whole shared Cargo target
//   ... --dry-run           list what would go, delete nothing
//
// Inside the repo, a path is removed only if git ignores it and tracks nothing under it.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, parse, relative } from "node:path";
import { cargoTargetDir } from "./cargo-env.mjs";
import { isMain, repoRoot } from "./lib/proc.mjs";

const REMOVE_DIRS = new Set(["dist", "dist-ssr", "coverage", ".vite", ".cache", "target"]);
const CACHE_DIRS_IN_NODE_MODULES = [".vite", ".vite-temp", ".cache", ".vitest"];
const SKIP = new Set([".git", "legacy", "docs", "assets"]);
const STAGED_SIDECARS = join("apps", "desktop", "src-tauri", "binaries");

/** Paths under `root` that `pnpm clean` removes. */
export function findCleanTargets(root = repoRoot) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 8) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir === root && SKIP.has(entry.name)) continue;
        if (entry.name === "node_modules") {
          for (const cache of CACHE_DIRS_IN_NODE_MODULES) {
            if (existsSync(join(full, cache))) found.push(join(full, cache));
          }
          continue;
        }
        if (REMOVE_DIRS.has(entry.name)) found.push(full);
        else walk(full, depth + 1);
      } else if (entry.name.endsWith(".tsbuildinfo")) {
        found.push(full);
      }
    }
  };
  walk(root, 0);
  const sidecars = join(root, STAGED_SIDECARS);
  if (existsSync(sidecars)) found.push(sidecars);
  return found;
}

/** Keep only paths git ignores and tracks nothing under, so source is never deleted. */
export function onlyIgnored(paths, root = repoRoot) {
  if (paths.length === 0) return [];
  const rel = paths.map((p) => relative(root, p).replaceAll("\\", "/"));
  const git = (args, input) =>
    spawnSync("git", args, { cwd: root, input, encoding: "utf8", timeout: 30_000 });
  const ignored = new Set(git(["check-ignore", "--stdin"], rel.join("\n")).stdout.split(/\r?\n/));
  return paths.filter((_, i) => {
    if (!ignored.has(rel[i])) return false;
    return git(["ls-files", "--", rel[i]]).stdout.trim() === "";
  });
}

/** Tauri bundle folders inside the shared Cargo target (`<target>[/<triple>]/<profile>/bundle`). */
export function findTauriBundles(target) {
  if (!existsSync(target)) return [];
  const out = [];
  const profiles = (dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(dir, e.name, "bundle"))
      .filter(existsSync);
  out.push(...profiles(target));
  for (const e of readdirSync(target, { withFileTypes: true })) {
    if (e.isDirectory() && e.name.includes("-")) out.push(...profiles(join(target, e.name)));
  }
  return out;
}

/** Refuse to delete anything that doesn't look like a dedicated Cargo target directory. */
export function assertSafeCargoTarget(path) {
  const { root } = parse(path);
  const bad = [root, homedir(), dirname(homedir())].map((p) => p.toLowerCase());
  if (!/target/i.test(basename(path)) || bad.includes(path.toLowerCase())) {
    throw new Error(`Refusing to delete ${path}: it doesn't look like a Cargo target directory`);
  }
}

function pnpmStorePrune(dryRun) {
  if (dryRun) return console.log("would run: pnpm store prune");
  // npm_execpath is pnpm's own JS entry when this runs as a pnpm script; no .cmd shim needed.
  const viaNode =
    process.env.npm_execpath?.endsWith(".js") || process.env.npm_execpath?.endsWith(".cjs");
  const [cmd, args] = viaNode
    ? [process.execPath, [process.env.npm_execpath, "store", "prune"]]
    : ["pnpm", ["store", "prune"]];
  const r = spawnSync(cmd, args, {
    stdio: "inherit",
    timeout: 300_000,
    shell: !viaNode && process.platform === "win32",
  });
  if (r.status !== 0)
    console.error(`pnpm store prune failed (${r.error?.message ?? `exit ${r.status}`})`);
}

function main() {
  const deep = process.argv.includes("--deep");
  const dryRun = process.argv.includes("--dry-run");
  const cargoTarget = cargoTargetDir();
  const targets = onlyIgnored(findCleanTargets());
  if (deep) {
    if (existsSync(cargoTarget)) {
      assertSafeCargoTarget(cargoTarget);
      targets.push(cargoTarget);
    }
  } else {
    targets.push(...findTauriBundles(cargoTarget));
  }

  for (const path of targets) {
    const label = path.startsWith(repoRoot) ? relative(repoRoot, path) : path;
    console.log(`${dryRun ? "would remove" : "removing"} ${label}`);
    if (!dryRun) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  }
  if (deep) pnpmStorePrune(dryRun);
  console.log(
    `clean${deep ? ":deep" : ""}: ${targets.length} paths ${dryRun ? "found" : "removed"}`,
  );
}

if (isMain(import.meta.url)) main();

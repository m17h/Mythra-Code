// Desktop packaging (0001 §2.1-2.3). `pnpm desktop:dev` / `pnpm desktop:build` run this.
//
//   stage [--dev]   Node (pinned, SHA-256 checked, cached outside the repo), mythra-spawn and the
//                   esbuild engine bundle, staged in src-tauri/binaries/ (git-ignored)
//   dev             stage --dev, then `tauri dev` with the dev identity (com.mythra.code.dev)
//   perf            the shell `pnpm perf` measures in (com.mythra.code.perf): the built UI in a debug
//                   shell, no sidecars (the harness starts its own engine), never bundled
//   build [--flavor beta|release|staging] [--config <file>]...
//                   stage, then `tauri build`: the NSIS installer, or on a Mac the signed app
//                   (macos-sign.mjs). Older ones of this product are deleted first, so only the latest
//                   stays. The flavor is the identity it's
//                   built with (beta by default); `pnpm release:build` and the staging kit use the
//                   others. Extra config files are merged last. `--qa` adds the Mac's test driver
//                   (src-tauri/src/mac/driver.rs), never in a release.
//
// Every cargo and tauri command gets the shared CARGO_TARGET_DIR. Steps have hard time limits.
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cargoEnv, cargoTargetDir } from "../../../scripts/cargo-env.mjs";
import { isMain, killTree } from "../../../scripts/lib/proc.mjs";
import { readOAuthApp } from "../../engine/src/github/oauth-app.ts";
import { signApp } from "./macos-sign.mjs";
import { ensureNode, NODE_VERSION, nodePin } from "./node-runtime.mjs";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(desktopDir, "..", "..");
const tauriDir = join(desktopDir, "src-tauri");
const binDir = join(tauriDir, "binaries");
const require = createRequire(join(desktopDir, "package.json"));

const MIN = 60_000;

/**
 * The identities a build can have: config files merged over tauri.conf.json, which is the beta.
 * Only the release and staging builds have an update feed (PLAN.md section 4).
 */
const FLAVORS = {
  dev: ["tauri.dev.conf.json"],
  beta: [],
  release: [
    "tauri.release.conf.json",
    `tauri.release.${process.platform === "darwin" ? "macos" : "windows"}.conf.json`,
  ],
  staging: ["tauri.staging.conf.json"],
};

/** JSON Merge Patch (RFC 7396), which is how Tauri merges `--config` files. */
function merge(into, patch) {
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const out = { ...into };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = isObject(value) ? merge(isObject(out[key]) ? out[key] : {}, value) : value;
  }
  return out;
}

/** tauri.conf.json with `configs` (paths, or names in src-tauri) merged over it. */
export function readConf(configs = []) {
  return ["tauri.conf.json", ...configs]
    .map((file) => JSON.parse(readFileSync(resolve(tauriDir, file), "utf8")))
    .reduce(merge);
}

/** The full config of a flavor's build. */
export const flavorConf = (flavor, configs = []) => readConf([...FLAVORS[flavor], ...configs]);

/** Run a command with a hard time limit; on timeout, name the step and stop. */
function run(step, cmd, args, { cwd = desktopDir, env = process.env, timeoutMs } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env, stdio: "inherit", windowsHide: true });
    const timer =
      timeoutMs &&
      setTimeout(() => {
        console.error(`✖ ${step}: stopped after ${timeoutMs / MIN} min`);
        killTree(child);
      }, timeoutMs);
    child.on("error", fail);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) done();
      else fail(new Error(`${step} failed (exit ${code})`));
    });
  });
}

async function buildSpawn(triple) {
  await run("cargo build mythra-spawn", "cargo", ["build", "-p", "mythra-spawn", "--release"], {
    env: cargoEnv(),
    timeoutMs: 10 * MIN,
  });
  const exe = process.platform === "win32" ? ".exe" : "";
  const built = join(cargoTargetDir(), "release", `mythra-spawn${exe}`);
  copyFileSync(built, join(binDir, `mythra-spawn-${triple}${exe}`));
}

/**
 * Says so when the engine is about to be built without Mythra's GitHub OAuth App (decisions/0017). The
 * build goes on: signing in to GitHub is off in it. Never prints the ID or the secret.
 */
export function warnWithoutGitHub(print = console.warn) {
  const { problem } = readOAuthApp();
  if (problem)
    print(`\n⚠ GITHUB SIGN-IN IS OFF IN THIS BUILD: ${problem}. See apps/desktop/README.md.\n`);
}

/**
 * `import { z } from "zod"` brings Zod's error messages in some fifty languages, a sixth of the
 * engine's own bundle. Zod sets the English ones itself; nothing here asks for another.
 */
const onlyEnglish = {
  name: "zod-only-english",
  setup(b) {
    b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({
      contents: 'export { default as en } from "./en.js";',
    }));
  },
};

async function bundleEngine({ version, identifier }, dev) {
  const { build } = require("esbuild");
  const github = readOAuthApp().app;
  warnWithoutGitHub();
  const out = join(binDir, "engine");
  rmSync(out, { recursive: true, force: true });
  await build({
    absWorkingDir: repoRoot,
    entryPoints: {
      engine: join(repoRoot, "apps", "engine", "src", "boot.ts"),
      // The store's SQLite worker runs as its own file; main.ts points the store at it.
      "db-worker": join(repoRoot, "packages", "core", "src", "store", "worker.ts"),
      // The usage-history scan worker (decisions/0012); main.ts points the feature at it.
      "usage-worker": join(repoRoot, "packages", "usage", "src", "history", "worker.ts"),
    },
    outdir: out,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outExtension: { ".js": ".mjs" },
    minify: true,
    legalComments: "none",
    // Some dependencies call require() at runtime; give the ESM output a real one.
    banner: {
      js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);",
    },
    define: {
      __MYTHRA_ENGINE_VERSION__: JSON.stringify(version),
      __MYTHRA_APP_ID__: JSON.stringify(identifier),
      __MYTHRA_DEV_BUILD__: String(dev),
      // Only ever in the bundle, which is git-ignored.
      __MYTHRA_GITHUB_CLIENT_ID__: JSON.stringify(github?.clientId ?? ""),
      __MYTHRA_GITHUB_CLIENT_SECRET__: JSON.stringify(github?.clientSecret ?? ""),
    },
    // Native modules esbuild can't inline; stageNative copies them next to engine.mjs.
    external: NATIVE.map((n) => n.name),
    plugins: [onlyEnglish],
    logLevel: "warning",
  });
  stageNative(join(out, "node_modules"));
  console.log(`engine ${version} for ${identifier}${dev ? " (dev)" : ""} bundled into ${out}`);
}

// Packages the engine loads at runtime with a `.node` binary (packages/voice/README.md for the
// keyring; packages/exec/src/terminal.ts loads node-pty). `from` is the workspace package that
// depends on it; `platform` lists the per-platform packages resolved next to it.
const NATIVE = [
  {
    name: "@napi-rs/keyring",
    from: "packages/voice",
    platform: ["@napi-rs/keyring-win32-x64-msvc", "@napi-rs/keyring-darwin-arm64"],
  },
  { name: "node-pty", from: "packages/exec", platform: [] },
];

function packageDir(name, fromDir) {
  const req = createRequire(join(fromDir, "package.json"));
  return dirname(req.resolve(`${name}/package.json`));
}

function stageNative(modules) {
  const keep = (src) => {
    const base = src.replaceAll("\\", "/");
    if (/\.(pdb|map)$|\.test\.js$/.test(base)) return false;
    // node-pty: only the runtime (lib/ and this platform's prebuilds), no sources or build scripts.
    if (/\/node-pty\/(src|deps|third_party|scripts|typings)(\/|$)|\/binding\.gyp$/.test(base))
      return false;
    const pre = base.match(/\/prebuilds\/([^/]+)/);
    return !pre || pre[1] === `${process.platform}-${process.arch}`;
  };
  // quirk: PLATFORM-105
  const helper = join(modules, "node-pty", "prebuilds", "darwin-arm64", "spawn-helper");
  for (const mod of NATIVE) {
    const dir = packageDir(mod.name, join(repoRoot, mod.from));
    cpSync(dir, join(modules, mod.name), { recursive: true, filter: keep, dereference: true });
    for (const plat of mod.platform) {
      if (!plat.includes(`${process.platform}-${process.arch}`)) continue;
      cpSync(packageDir(plat, dir), join(modules, plat), {
        recursive: true,
        filter: keep,
        dereference: true,
      });
    }
  }
  if (existsSync(helper)) chmodSync(helper, 0o755);
}

async function stage(conf, dev = false) {
  const pin = nodePin();
  mkdirSync(binDir, { recursive: true });
  const [node] = await Promise.all([ensureNode(), buildSpawn(pin.triple), bundleEngine(conf, dev)]);
  const exe = process.platform === "win32" ? ".exe" : "";
  const target = join(binDir, `mythra-node-${pin.triple}${exe}`);
  if (!existsSync(target) || statSync(target).size !== pin.size) copyFileSync(node, target);
  console.log(`staged Node ${NODE_VERSION}, mythra-spawn and the engine in ${binDir}`);
}

export function tauriBin() {
  const pkg = require("@tauri-apps/cli/package.json");
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.tauri;
  return join(dirname(require.resolve("@tauri-apps/cli/package.json")), bin);
}

const MAC = process.platform === "darwin";
const bundleDir = () => join(cargoTargetDir(), "release", "bundle", MAC ? "macos" : "nsis");

/** Keep only the latest build: delete this product's older NSIS installers, or its app, first. */
function removeOldBuilds({ productName }) {
  const dir = bundleDir();
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const old = MAC ? name === `${productName}.app` : name.startsWith(`${productName}_`);
    if (old) rmSync(join(dir, name), { force: true, recursive: true });
  }
}

const builtPath = ({ productName, version }) =>
  join(bundleDir(), MAC ? `${productName}.app` : `${productName}_${version}_x64-setup.exe`);

/**
 * One packaging run at a time on this machine. The Cargo target is shared, and Tauri's bundler works
 * at fixed paths inside it (the exe, installer.nsi), so two runs at once could put one build's
 * files into the other's installer. A loopback port is the lock: the OS frees it when we exit.
 */
async function takePackagingLock(limitMs = 40 * MIN) {
  const deadline = Date.now() + limitMs;
  for (let waiting = false; ; waiting = true) {
    const server = createServer();
    const taken = await new Promise((done) => {
      server.once("error", () => done(false));
      server.listen({ host: "127.0.0.1", port: 47_371, exclusive: true }, () => done(true));
    });
    if (taken) return server.unref();
    if (Date.now() > deadline) {
      throw new Error(`packaging lock: another build still holds it after ${limitMs / MIN} min`);
    }
    if (!waiting) console.log("waiting for another packaging run to finish");
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function buildFlavor(flavor, configs, qa) {
  const conf = flavorConf(flavor, configs);
  await takePackagingLock();
  await stage(conf);
  removeOldBuilds(conf);
  const files = [...FLAVORS[flavor], ...configs].map((file) => resolve(tauriDir, file));
  const args = [tauriBin(), "build", ...files.flatMap((file) => ["--config", file])];
  if (qa) args.push("--features", "qa-driver");
  // Tauri would sign and notarize by itself with these, in its own way (macos-sign.mjs).
  const { APPLE_SIGNING_IDENTITY, APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID, ...env } = cargoEnv();
  await run("tauri build", process.execPath, args, { env, timeoutMs: 20 * MIN });
  const installer = builtPath(conf);
  if (MAC) {
    await signApp(installer);
    return console.log(`app: ${installer}`);
  }
  console.log(`installer: ${installer} (${(statSync(installer).size / 2 ** 20).toFixed(1)} MiB)`);
}

async function buildPerfShell() {
  // Debug, so it never touches the release output an installer is made from. Only our own crate
  // drops its debug assertions: that makes it a window program with no console, like the release.
  const windowed = "profile.dev.package.mythra-code.debug-assertions=false";
  const config = join(tauriDir, "tauri.perf.conf.json");
  // A program alone finds none of its resources on a Mac, and `pnpm perf` has no other way into its
  // window there than the driver.
  const how = MAC ? ["--bundles", "app", "--features", "qa-driver"] : ["--no-bundle"];
  const args = [tauriBin(), "build", "--debug", ...how, "--config", config];
  await takePackagingLock();
  await run("tauri build (perf)", process.execPath, [...args, "--", "--config", windowed], {
    env: cargoEnv(),
    timeoutMs: 20 * MIN,
  });
  const built = MAC ? join("bundle", "macos", "Mythra Code Perf.app") : "mythra-code-perf.exe";
  console.log(`perf shell: ${join(cargoTargetDir(), "debug", built)}`);
}

/**
 * For other scripts: `build` as one named step with its output in the step's log. Returns the
 * path of the installer, or of the signed app on a Mac. `qa` adds the Mac's test driver.
 */
export async function buildInstaller(steps, { flavor, configs = [], qa = false }) {
  const conf = flavorConf(flavor, configs);
  const script = fileURLToPath(import.meta.url);
  const args = [script, "build", "--flavor", flavor, ...configs.flatMap((c) => ["--config", c])];
  if (qa) args.push("--qa");
  await steps.run(`build ${conf.productName} ${conf.version}`, process.execPath, args, {
    cwd: desktopDir,
    limitMs: 75 * MIN,
  });
  return builtPath(conf);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dev: { type: "boolean", default: false },
      flavor: { type: "string", default: "beta" },
      config: { type: "string", multiple: true, default: [] },
      qa: { type: "boolean", default: false },
    },
  });
  const [command] = positionals;
  if (command === "stage") return stage(flavorConf(values.dev ? "dev" : "beta"), values.dev);
  if (command === "dev") {
    await stage(flavorConf("dev"), true);
    const config = join(tauriDir, "tauri.dev.conf.json");
    return run("tauri dev", process.execPath, [tauriBin(), "dev", "--config", config], {
      env: cargoEnv(),
    });
  }
  if (command === "perf") return buildPerfShell();
  if (command === "build" && values.flavor !== "dev" && Object.hasOwn(FLAVORS, values.flavor)) {
    if (values.qa && values.flavor === "release") throw new Error("a release has no test driver");
    return buildFlavor(values.flavor, values.config, values.qa);
  }
  console.error(
    "usage: node scripts/desktop.mjs stage [--dev] | dev | perf | build [--flavor beta|release|staging]",
  );
  process.exitCode = 64;
}

if (isMain(import.meta.url)) await main();

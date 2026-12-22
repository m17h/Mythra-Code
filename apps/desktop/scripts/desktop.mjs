// Desktop packaging (0001 §2.1-2.3). `pnpm desktop:dev` / `pnpm desktop:build` run this.
//
//   stage [--dev]   Node (pinned, SHA-256 checked, cached outside the repo), mythra-spawn and the
//                   esbuild engine bundle, staged in src-tauri/binaries/ (git-ignored)
//   dev             stage --dev, then `tauri dev` with the dev identity (com.mythra.code.dev)
//   perf            the shell `pnpm perf` measures in (com.mythra.code.perf): the built UI in a debug
//                   shell, no sidecars (the harness starts its own engine), never bundled
//   build           stage, then `tauri build`: the NSIS installer (com.mythra.code.beta). Older
//                   installers of this product are deleted first, so only the latest stays.
//
// Every cargo and tauri command gets the shared CARGO_TARGET_DIR. Steps have hard time limits.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { cargoEnv, cargoTargetDir } from "../../../scripts/cargo-env.mjs";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(desktopDir, "..", "..");
const tauriDir = join(desktopDir, "src-tauri");
const binDir = join(tauriDir, "binaries");
const require = createRequire(join(desktopDir, "package.json"));

// One place for the pinned runtime. A re-download that differs fails the build.
// SHA-256 from SHASUMS256.txt, whose signature was checked with gpgv against nodejs/release-keys.
const NODE = {
  version: "v24.24.0",
  "win32-x64": {
    file: "win-x64/node.exe",
    sha256: "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
    size: 91_081_032,
    triple: "x86_64-pc-windows-msvc",
  },
};

const MIN = 60_000;
const tauriConf = () => JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8"));

function platformKey() {
  const key = `${process.platform}-${process.arch}`;
  if (!NODE[key]) {
    throw new Error(`no pinned Node for ${key} yet (Windows x64 only in Alpha 1; Mac is M0.9)`);
  }
  return key;
}

function cacheDir() {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return join(local, "mythra-dev", "cache");
  }
  return join(homedir(), "Library", "Caches", "mythra-dev", "cache");
}

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** The pinned node binary, from the cache or freshly downloaded and checked. */
async function ensureNode() {
  const pin = NODE[platformKey()];
  const cached = join(cacheDir(), "node", NODE.version, pin.file);
  if (existsSync(cached) && (await sha256(cached)) === pin.sha256) return cached;

  // A fresh, empty directory per download; the file moves into the cache only once it checks out.
  mkdirSync(cacheDir(), { recursive: true });
  const tmp = mkdtempSync(join(cacheDir(), "download-"));
  try {
    const url = `https://nodejs.org/dist/${NODE.version}/${pin.file}`;
    console.log(`downloading ${url}`);
    const res = await fetch(url, { signal: AbortSignal.timeout(10 * MIN) });
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    const file = join(tmp, "node.bin");
    await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
    const got = await sha256(file);
    if (got !== pin.sha256 || statSync(file).size !== pin.size) {
      throw new Error(`node ${NODE.version} failed verification: sha256 ${got}`);
    }
    mkdirSync(dirname(cached), { recursive: true });
    renameSync(file, cached);
    return cached;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Run a command with a hard time limit; on timeout, name the step and stop. */
function run(step, cmd, args, { cwd = desktopDir, env = process.env, timeoutMs } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env, stdio: "inherit", windowsHide: true });
    const timer =
      timeoutMs &&
      setTimeout(() => {
        console.error(`✖ ${step}: stopped after ${timeoutMs / MIN} min`);
        child.kill();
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

async function bundleEngine(dev) {
  const { build } = require("esbuild");
  const out = join(binDir, "engine");
  rmSync(out, { recursive: true, force: true });
  const version = tauriConf().version;
  await build({
    absWorkingDir: repoRoot,
    entryPoints: {
      engine: join(repoRoot, "apps", "engine", "src", "main.ts"),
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
      __MYTHRA_DEV_BUILD__: String(dev),
    },
    // Native modules esbuild can't inline; stageNative copies them next to engine.mjs.
    external: NATIVE.map((n) => n.name),
    logLevel: "warning",
  });
  stageNative(join(out, "node_modules"));
  console.log(`engine ${version}${dev ? " (dev)" : ""} bundled into ${out}`);
}

// Packages the engine loads at runtime with a `.node` binary (packages/voice/README.md for the
// keyring; packages/exec/src/terminal.ts loads node-pty). `from` is the workspace package that
// depends on it; `platform` lists the per-platform packages resolved next to it.
const NATIVE = [
  {
    name: "@napi-rs/keyring",
    from: "packages/voice",
    platform: ["@napi-rs/keyring-win32-x64-msvc"],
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
}

async function stage(dev) {
  const pin = NODE[platformKey()];
  mkdirSync(binDir, { recursive: true });
  const [node] = await Promise.all([ensureNode(), buildSpawn(pin.triple), bundleEngine(dev)]);
  const exe = process.platform === "win32" ? ".exe" : "";
  const target = join(binDir, `mythra-node-${pin.triple}${exe}`);
  if (!existsSync(target) || statSync(target).size !== pin.size) copyFileSync(node, target);
  console.log(`staged Node ${NODE.version}, mythra-spawn and the engine in ${binDir}`);
}

function tauriBin() {
  const pkg = require("@tauri-apps/cli/package.json");
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.tauri;
  return join(dirname(require.resolve("@tauri-apps/cli/package.json")), bin);
}

/** Keep only the latest installer: delete this product's older NSIS bundles first. */
function removeOldInstallers() {
  const dir = join(cargoTargetDir(), "release", "bundle", "nsis");
  if (!existsSync(dir)) return;
  const prefix = `${tauriConf().productName}_`;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(prefix)) rmSync(join(dir, name), { force: true });
  }
}

function latestInstaller() {
  const dir = join(cargoTargetDir(), "release", "bundle", "nsis");
  const prefix = `${tauriConf().productName}_`;
  const found = existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(prefix)) : [];
  return found.map((n) => join(dir, n));
}

async function main() {
  const [command] = process.argv.slice(2);
  if (command === "stage") return stage(process.argv.includes("--dev"));
  if (command === "dev") {
    await stage(true);
    const config = join(tauriDir, "tauri.dev.conf.json");
    return run("tauri dev", process.execPath, [tauriBin(), "dev", "--config", config], {
      env: cargoEnv(),
    });
  }
  if (command === "perf") {
    const config = join(tauriDir, "tauri.perf.conf.json");
    // Debug, so it never touches the release output an installer is made from. Only our own crate
    // drops its debug assertions: that makes it a window program with no console, like the release.
    const windowed = "profile.dev.package.mythra-code.debug-assertions=false";
    const args = [
      "build",
      "--debug",
      "--no-bundle",
      "--config",
      config,
      "--",
      "--config",
      windowed,
    ];
    await run("tauri build (perf)", process.execPath, [tauriBin(), ...args], {
      env: cargoEnv(),
      timeoutMs: 20 * MIN,
    });
    const exe = process.platform === "win32" ? ".exe" : "";
    console.log(`perf shell: ${join(cargoTargetDir(), "debug", `mythra-code-perf${exe}`)}`);
    return;
  }
  if (command === "build") {
    await stage(false);
    removeOldInstallers();
    await run("tauri build", process.execPath, [tauriBin(), "build"], {
      env: cargoEnv(),
      timeoutMs: 20 * MIN,
    });
    for (const file of latestInstaller()) {
      console.log(`installer: ${file} (${(statSync(file).size / 2 ** 20).toFixed(1)} MiB)`);
    }
    return;
  }
  console.error("usage: node scripts/desktop.mjs stage [--dev] | dev | perf | build");
  process.exitCode = 64;
}

await main();

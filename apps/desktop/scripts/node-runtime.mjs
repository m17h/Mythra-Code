// The Node the engine runs on: one pinned version per platform, downloaded once into the per-user
// cache and checked. A re-download that differs fails the build. The SHA-256 of what is downloaded is
// from SHASUMS256.txt, whose signature was checked with gpgv against nodejs/release-keys.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { devDir } from "../../../scripts/cargo-env.mjs";

export const NODE_VERSION = "v24.24.0";

const WINDOWS_NODE = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e";
const PINS = {
  "win32-x64": {
    /** What to download, and its SHA-256. */
    url: "win-x64/node.exe",
    download: WINDOWS_NODE,
    /** The program itself. */
    file: "win-x64/node.exe",
    sha256: WINDOWS_NODE,
    size: 91_081_032,
    triple: "x86_64-pc-windows-msvc",
  },
  "darwin-arm64": {
    url: `node-${NODE_VERSION}-darwin-arm64.tar.gz`,
    download: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    /** Where the program is in the archive. */
    inside: `node-${NODE_VERSION}-darwin-arm64/bin/node`,
    file: "darwin-arm64/node",
    sha256: "83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37",
    size: 122_846_176,
    triple: "aarch64-apple-darwin",
  },
};

export function nodePin() {
  const key = `${process.platform}-${process.arch}`;
  const pin = PINS[key];
  if (!pin)
    throw new Error(`no pinned Node for ${key}: Mythra ships for Windows x64 and Apple silicon`);
  return pin;
}

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** The pinned node program, from the cache or freshly downloaded and checked. */
export async function ensureNode() {
  const pin = nodePin();
  const cache = join(devDir(), "cache");
  const cached = join(cache, "node", NODE_VERSION, pin.file);
  if (existsSync(cached) && (await sha256(cached)) === pin.sha256) return cached;

  // A fresh, empty directory per download; the program moves into the cache only once it checks out.
  mkdirSync(cache, { recursive: true });
  const tmp = mkdtempSync(join(cache, "download-"));
  try {
    const url = `https://nodejs.org/dist/${NODE_VERSION}/${pin.url}`;
    console.log(`downloading ${url}`);
    const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    const got = join(tmp, "download.bin");
    await pipeline(Readable.fromWeb(res.body), createWriteStream(got));
    if ((await sha256(got)) !== pin.download) {
      throw new Error(`node ${NODE_VERSION}: ${pin.url} failed verification`);
    }
    let file = got;
    if (pin.inside) {
      execFileSync("tar", ["-xzf", got, "-C", tmp, pin.inside], { timeout: 2 * 60_000 });
      file = join(tmp, pin.inside);
    }
    if ((await sha256(file)) !== pin.sha256 || statSync(file).size !== pin.size) {
      throw new Error(`node ${NODE_VERSION}: ${basename(pin.file)} isn't the pinned one`);
    }
    mkdirSync(dirname(cached), { recursive: true });
    renameSync(file, cached);
    return cached;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

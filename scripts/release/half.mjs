// What the release scripts share. Each machine builds and signs its own half of a release (PLAN.md
// section 4) into this project's dev folder:
//
//   release/<version>/windows/   half.json, the NSIS installer and its .sig
//   release/<version>/macos/     half.json, the .app.tar.gz and its .sig, and the DMG (M7.4)
//
// To publish, copy the other machine's folder next to this one's.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { readConf } from "../../apps/desktop/scripts/desktop.mjs";
import { devDir } from "../cargo-env.mjs";
import { verifyFile } from "./minisign.mjs";

export const releaseRoot = join(devDir(), "release");

const conf = (platform) =>
  readConf(["tauri.release.conf.json", `tauri.release.${platform}.conf.json`]);

/** The app every script releases, read from the config it's built with. */
export function releaseApp() {
  const { productName, version, plugins } = conf("windows");
  const [endpoint] = plugins.updater.endpoints;
  return {
    productName,
    version,
    /** "owner/name", from the feed every install polls. */
    repo: endpoint.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\//)[1],
    /** The two halves. `target` is the updater's name for the platform in latest.json. */
    platforms: {
      windows: { target: "windows-x86_64", pubkey: plugins.updater.pubkey },
      macos: { target: "darwin-aarch64", pubkey: conf("macos").plugins.updater.pubkey },
    },
  };
}

/** Asset names have been `MythraCode_<version>_<suffix>` since 1.x. */
export const assetName = ({ productName, version }, suffix) =>
  `${productName.replaceAll(" ", "")}_${version}_${suffix}`;

async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Writes `half.json`. `updater` is the file installs download; its `.sig` is next to it. */
export async function writeHalf(dir, { platform, version, commit, updater, files }) {
  const listed = [];
  for (const name of files) {
    const file = join(dir, name);
    listed.push({ name, size: statSync(file).size, sha256: await sha256(file) });
  }
  const builtAt = new Date().toISOString();
  const half = { platform, version, commit, builtAt, updater, files: listed };
  writeFileSync(join(dir, "half.json"), `${JSON.stringify(half, null, 2)}\n`);
}

/**
 * Reads a half and checks that it's whole: every file is the one that was built, and the updater's
 * file is signed by the key installs trust, as this version.
 * @returns {Promise<{ half?: object, signature?: string, problem?: string }>}
 */
export async function readHalf(dir, { version, pubkey }) {
  if (!existsSync(join(dir, "half.json"))) return { problem: `not built (nothing in ${dir})` };
  const half = JSON.parse(readFileSync(join(dir, "half.json"), "utf8"));
  for (const { name, sha256: expected } of half.files) {
    const file = join(dir, name);
    if (!existsSync(file)) return { half, problem: `${name} is missing` };
    if ((await sha256(file)) !== expected) return { half, problem: `${name} was changed` };
  }
  try {
    const signature = readFileSync(join(dir, `${half.updater}.sig`), "utf8").trim();
    await verifyFile(join(dir, half.updater), signature, pubkey, version);
    return { half, signature };
  } catch (e) {
    return { half, problem: `${half.updater}: ${e.message}` };
  }
}

/** The updater feed. 1.x installs read it too, so its shape is fixed. */
export function manifest({ app, notes, halves }) {
  const base = `https://github.com/${app.repo}/releases/download/v${app.version}`;
  const platforms = {};
  for (const { half, signature } of halves) {
    const { target } = app.platforms[half.platform];
    platforms[target] = { signature, url: `${base}/${half.updater}` };
  }
  return { version: app.version, notes, pub_date: new Date().toISOString(), platforms };
}

// The staging kit (M7.5): builds of Mythra Code under an identity of their own ("Mythra Code
// Staging", com.mythra.code.staging, data in ~/.mythra/code-staging) whose updater reads a feed on
// this machine and trusts only a throwaway key made here. Nothing in it can reach the real identity,
// key or feed, and everything it makes lives in one folder that `pnpm staging:clean` deletes.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { buildInstaller, readConf, tauriBin } from "../../apps/desktop/scripts/desktop.mjs";
import { devDir } from "../cargo-env.mjs";
import { signFile } from "../release/sign.mjs";
import { buildLegacy, LEGACY } from "./legacy.mjs";

const MIN = 60_000;

/** Fixed, because it's compiled into the staging builds. Loopback only. */
export const FEED_PORT = 47_370;
export const FEED_URL = `http://127.0.0.1:${FEED_PORT}`;

/** Everything the kit makes: key, sources, installers, logs. */
export const workDir = join(devDir(), "staging");

const { productName, mainBinaryName, identifier } = readConf(["tauri.staging.conf.json"]);
export const IDENTITY = { productName, mainBinaryName, identifier };

const keyPath = join(workDir, "throwaway.key");
export const artifactsDir = join(workDir, "artifacts");

/** The updater section of every staging build, 1.x and 2.0. */
const updater = () => ({
  pubkey: readFileSync(`${keyPath}.pub`, "utf8").trim(),
  endpoints: [`${FEED_URL}/latest.json`],
});

/** Makes the throwaway key pair. It has no password: it protects nothing, and goes with the folder. */
export async function ensureKey(steps) {
  if (existsSync(keyPath)) return;
  mkdirSync(workDir, { recursive: true });
  const args = [tauriBin(), "signer", "generate", "--ci", "--password", "", "-w", keyPath];
  await steps.run("make the throwaway key", process.execPath, args, { limitMs: MIN });
}

const artifact = (version) => join(artifactsDir, `MythraCodeStaging_${version}_x64-setup.exe`);

/** Puts a finished installer in the feed's folder, signed with the throwaway key. */
async function addArtifact(steps, installer, version) {
  mkdirSync(artifactsDir, { recursive: true });
  copyFileSync(installer, artifact(version));
  await signFile(steps, artifact(version), version, { path: keyPath, password: "" });
  return artifact(version);
}

/** The staging 1.37.3 installer. The drill installs it by hand; the feed never offers it. */
export async function ensureLegacy(steps) {
  const file = artifact(LEGACY.version);
  if (existsSync(file)) return file;
  await ensureKey(steps);
  const built = await buildLegacy({ steps, workDir, identity: IDENTITY, updater: updater() });
  mkdirSync(artifactsDir, { recursive: true });
  copyFileSync(built, file);
  // Several GB, and never needed again.
  rmSync(join(workDir, "legacy"), { recursive: true, force: true, maxRetries: 3 });
  rmSync(join(workDir, "legacy-target"), { recursive: true, force: true, maxRetries: 3 });
  return file;
}

/** Deletes the 2.0 installers, which are only as new as the checkout they were built from. */
export function removeBuilds() {
  if (!existsSync(artifactsDir)) return;
  for (const name of readdirSync(artifactsDir)) {
    if (!name.includes(`_${LEGACY.version}_`)) rmSync(join(artifactsDir, name));
  }
}

/** A staging installer of this checkout, reporting itself as `version`. */
export async function ensureBuild(steps, version) {
  const file = artifact(version);
  if (existsSync(`${file}.sig`)) return file;
  await ensureKey(steps);
  const overlay = join(workDir, `staging-${version}.conf.json`);
  const conf = {
    version,
    plugins: {
      updater: {
        ...updater(),
        requireSignedVersion: true,
        dangerousInsecureTransportProtocol: true,
      },
    },
  };
  writeFileSync(overlay, `${JSON.stringify(conf, null, 2)}\n`);
  const installer = await buildInstaller(steps, { flavor: "staging", configs: [overlay] });
  return addArtifact(steps, installer, version);
}

/** What the feed answers for `version`: the shape `release:publish` writes, for this platform only. */
export function manifestFor(version) {
  const file = artifact(version);
  return {
    version,
    notes: `Staging ${version}`,
    pub_date: new Date().toISOString(),
    platforms: {
      "windows-x86_64": {
        signature: readFileSync(`${file}.sig`, "utf8").trim(),
        url: `${FEED_URL}/${basename(file)}`,
      },
    },
  };
}

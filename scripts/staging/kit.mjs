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
import { developerId, makeDmg, packApp } from "../../apps/desktop/scripts/macos-sign.mjs";
import { devDir } from "../cargo-env.mjs";
import { signFile } from "../release/sign.mjs";
import { buildLegacy, LEGACY } from "./legacy.mjs";

const MIN = 60_000;
const MAC = process.platform === "darwin";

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

/** What the updater downloads: the installer, or on a Mac the packed app. */
const artifact = (version) =>
  join(
    artifactsDir,
    `MythraCodeStaging_${version}_${MAC ? "aarch64.app.tar.gz" : "x64-setup.exe"}`,
  );

/** The disk image a new user would download, made with the app of the version. Only on a Mac. */
export const diskImage = (version) =>
  join(artifactsDir, `MythraCodeStaging_${version}_aarch64.dmg`);

/** Signed with Apple's certificate, as a release is, or the update wouldn't be tried as it will happen. */
async function findIdentity(steps) {
  if (!MAC || process.env.APPLE_SIGNING_IDENTITY) return;
  process.env.APPLE_SIGNING_IDENTITY = await steps.task("find what signs it", MIN, developerId);
}

/** Puts what was built in `artifacts`. A built app goes: macOS would list it as one more copy. */
async function keep(steps, built, version, dmg = false) {
  mkdirSync(artifactsDir, { recursive: true });
  if (!MAC) return copyFileSync(built, artifact(version));
  await steps.task(`pack ${version}`, 15 * MIN, async () => {
    if (dmg) await makeDmg(built, diskImage(version), productName);
    await packApp(built, artifact(version));
    rmSync(built, { recursive: true });
  });
}

/** Puts a finished build in the feed's folder, signed with the throwaway key. */
async function addArtifact(steps, built, version) {
  await keep(steps, built, version, true);
  await signFile(steps, artifact(version), version, { path: keyPath, password: "" });
  return artifact(version);
}

/** The staging 1.37.3. The drill installs it by hand; the feed never offers it. */
export async function ensureLegacy(steps) {
  const file = artifact(LEGACY.version);
  if (existsSync(file)) return file;
  await ensureKey(steps);
  await findIdentity(steps);
  const built = await buildLegacy({ steps, workDir, identity: IDENTITY, updater: updater() });
  await keep(steps, built, LEGACY.version);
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
  await findIdentity(steps);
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
  // Nothing else can look into its window or answer its questions on a Mac (mac/driver.mjs).
  const built = await buildInstaller(steps, { flavor: "staging", configs: [overlay], qa: MAC });
  return addArtifact(steps, built, version);
}

/** What the feed answers for `version`: the shape `release:publish` writes, for this platform only. */
export function manifestFor(version) {
  const file = artifact(version);
  return {
    version,
    notes: `Staging ${version}`,
    pub_date: new Date().toISOString(),
    platforms: {
      [MAC ? "darwin-aarch64" : "windows-x86_64"]: {
        signature: readFileSync(`${file}.sig`, "utf8").trim(),
        url: `${FEED_URL}/${basename(file)}`,
      },
    },
  };
}

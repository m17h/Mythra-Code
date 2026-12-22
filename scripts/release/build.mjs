// `pnpm release:build`: this machine's half of a release (half.mjs says where it goes). Builds the
// committed tree with the real identity, signs it for the updater, and checks the signature against
// the public key in this repo. It runs no tests and publishes nothing.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildInstaller, warnWithoutGitHub } from "../../apps/desktop/scripts/desktop.mjs";
import { isMain, repoRoot } from "../lib/proc.mjs";
import { createSteps, runMain } from "../lib/steps.mjs";
import { assetName, releaseApp, releaseRoot, writeHalf } from "./half.mjs";
import { verifyFile } from "./minisign.mjs";
import { signFile, windowsUpdaterKey } from "./sign.mjs";

const MIN = 60_000;

/** What each machine makes. Returns the half's files and which of them the updater downloads. */
const HALVES = {
  /**
   * The NSIS installer; the updater runs the same file. With a `bundle.windows.signCommand` Tauri also
   * signs it for Windows while building it (docs/operations/releasing.md). That changes the file, so the
   * updater's signature comes last.
   */
  async windows({ steps, app, dir }) {
    const built = await buildInstaller(steps, { flavor: "release" });
    const updater = assetName(app, "x64-setup.exe");
    copyFileSync(built, join(dir, updater));
    rmSync(built);
    await signFile(steps, join(dir, updater), app.version, windowsUpdaterKey());
    return { updater, files: [updater, `${updater}.sig`] };
  },

  /**
   * M7.4 goes here. It returns `{ updater, files }` like Windows does, with
   * `MythraCode_<version>_aarch64.app.tar.gz` as `updater`, and that, its `.sig` and
   * `MythraCode_<version>_aarch64.dmg` as `files`. Everything after it is shared.
   */
  async macos() {
    throw new Error("the Mac half isn't built yet: signing, notarizing and the DMG are M7.4");
  },
};

/** Only the version being released stays on disk. */
function removeOlderReleases(version) {
  for (const name of readdirSync(releaseRoot)) {
    const dir = join(releaseRoot, name);
    const isRelease = Object.keys(HALVES).some((p) => existsSync(join(dir, p, "half.json")));
    if (isRelease && name !== version) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const app = releaseApp();
  const platform = process.platform === "darwin" ? "macos" : "windows";
  const steps = createSteps({ logDir: join(releaseRoot, "logs", "build") });
  const git = (name, args) => steps.run(name, "git", args, { cwd: repoRoot, limitMs: MIN });

  const changes = await git("look for uncommitted changes", ["status", "--porcelain"]);
  if (changes) throw new Error("commit first: a release is built from a commit, not from changes");
  const commit = (await git("read the commit", ["rev-parse", "HEAD"])).trim();

  const dir = join(releaseRoot, app.version, platform);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(dir, { recursive: true });
  const { updater, files } = await HALVES[platform]({ steps, app, dir });
  await steps.task("check the signature", 2 * MIN, async () => {
    const signature = readFileSync(join(dir, `${updater}.sig`), "utf8").trim();
    const { pubkey } = app.platforms[platform];
    await verifyFile(join(dir, updater), signature, pubkey, app.version);
    await writeHalf(dir, { platform, version: app.version, commit, updater, files });
  });
  removeOlderReleases(app.version);
  console.log(`\n${app.productName} ${app.version} for ${platform}, built and signed:\n${dir}`);
  // The build's own warning is in the step's log.
  warnWithoutGitHub();
}

if (isMain(import.meta.url)) await runMain(main);

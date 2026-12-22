// The 1.x end of the update drill: the released 1.37.3, rebuilt from this repo's own Git history
// under the staging identity, with the throwaway key and the local feed. The updater, the update
// notice and the installer are 1.x's real ones.
//
// It only ever starts in 1.x's own release-QA mode, which keeps its data in a folder of its own and
// blocks providers, sign-ins, the keychain and the network. The patches below let that mode use the
// updater, and nothing else.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "../lib/proc.mjs";

const MIN = 60_000;

/** "Release 1.37.3 (#381)", the last 1.x release. In this repo's history since the 2.0 rewrite. */
export const LEGACY = { version: "1.37.3", commit: "a50aedc40803ff1844a5aeb89c53b5b2721218df" };

/** Exact replacements in the extracted copy. Each must match once, or the source isn't 1.37.3. */
const patches = (identifier) => [
  {
    file: "src-tauri/src/lib.rs",
    why: "never open the real app's keychain entries, even by mistake",
    from: 'const KEYRING_SERVICE: &str = "com.kiwi.harness";',
    to: `const KEYRING_SERVICE: &str = "${identifier}";`,
  },
  {
    file: "src-tauri/src/release_qa.rs",
    why: "QA mode blocks the updater; the drill is about the updater",
    from: '    for command in [\n        "plugin:event|listen",',
    to: `    for command in [
        "plugin:app|version",
        "plugin:updater|check",
        "plugin:updater|download",
        "plugin:updater|install",
        "plugin:resources|close",
        "plugin:event|listen",`,
  },
  {
    file: "src-tauri/src/release_qa.rs",
    why: "keep the WebView2 profile where a real 1.x keeps it, because 2.0 takes that folder over",
    from: '        builder = builder.data_directory(profile.root.join("webview"));',
    to: "        let _ = profile;",
  },
];

/**
 * Builds the staging 1.37.3 installer and returns its path.
 * @param {{ steps: ReturnType<typeof import("../lib/steps.mjs").createSteps>, workDir: string,
 *           identity: { productName: string, mainBinaryName: string, identifier: string },
 *           updater: { pubkey: string, endpoints: string[] } }} options
 */
export async function buildLegacy({ steps, workDir, identity, updater }) {
  const src = join(workDir, "legacy");
  const target = join(workDir, "legacy-target");
  const tauriDir = join(src, "src-tauri");

  await steps.task("extract 1.37.3", 2 * MIN, async ({ log }) => {
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    log.write(`from ${LEGACY.commit}\n`);
  });
  const tar = join(workDir, "legacy.tar");
  await steps.run("git archive 1.37.3", "git", ["archive", "-o", tar, LEGACY.commit], {
    cwd: repoRoot,
    limitMs: 2 * MIN,
  });
  await steps.run("unpack 1.37.3", tarBin(), ["-xf", tar, "-C", src], { limitMs: 2 * MIN });
  rmSync(tar);

  const overlay = join(tauriDir, "staging.conf.json");
  await steps.task("patch 1.37.3 for staging", MIN, async ({ log }) => {
    for (const p of patches(identity.identifier)) {
      const file = join(src, p.file);
      const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
      const found = text.split(p.from).length - 1;
      if (found !== 1) throw new Error(`${p.file}: expected one match, found ${found} (${p.why})`);
      writeFileSync(
        file,
        text.replace(p.from, () => p.to),
      );
      log.write(`${p.file}: ${p.why}\n`);
    }
    // The real key and feed leave the copy altogether, not just by being overridden.
    for (const name of ["tauri.conf.json", "tauri.windows.conf.json"]) {
      const file = join(tauriDir, name);
      const conf = JSON.parse(readFileSync(file, "utf8"));
      conf.plugins.updater = { ...updater, dangerousInsecureTransportProtocol: true };
      if (name === "tauri.conf.json") {
        if (conf.version !== LEGACY.version) throw new Error(`this is ${conf.version}, not 1.37.3`);
        Object.assign(conf, identity);
      }
      writeFileSync(file, `${JSON.stringify(conf, null, 2)}\n`);
    }
    writeFileSync(overlay, JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
  });

  await steps.run(
    "npm ci (1.37.3)",
    process.execPath,
    [npmCli(), "ci", "--no-audit", "--no-fund"],
    {
      cwd: src,
      limitMs: 10 * MIN,
    },
  );
  const cli = join(src, "node_modules", "@tauri-apps", "cli", "tauri.js");
  const args = [cli, "build", "--config", overlay, "--bundles", "nsis"];
  await steps.run("tauri build (1.37.3)", process.execPath, args, {
    cwd: src,
    // Its own target: 1.x's crate has the same name as ours, and this folder goes after the drill.
    env: { ...process.env, CARGO_TARGET_DIR: target },
    limitMs: 40 * MIN,
  });
  const name = `${identity.productName}_${LEGACY.version}_x64-setup.exe`;
  const installer = join(target, "release", "bundle", "nsis", name);
  if (!existsSync(installer)) throw new Error(`no installer at ${installer}`);
  return installer;
}

/** npm's own entry point, so no `.cmd` shim is needed. */
function npmCli() {
  const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (!existsSync(cli)) throw new Error(`npm not found next to Node (${cli})`);
  return cli;
}

/** Windows' own bsdtar: Git's GNU tar reads "C:\..." as a remote host. */
function tarBin() {
  return process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
}

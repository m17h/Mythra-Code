// Signs and notarizes the Mac app with everything in it, and the disk image it comes on.
//
//   node scripts/macos-sign.mjs sign <app>       signs it, from the inside out
//   node scripts/macos-sign.mjs notarize <app>   sends it to Apple, waits, and staples the answer to it
//
// `sign` takes APPLE_SIGNING_IDENTITY, "Developer ID Application: …", or signs for this Mac only without
// one. `notarize` takes APPLE_ID, APPLE_TEAM_ID and APPLE_PASSWORD, an app-specific password, or without
// them what `xcrun notarytool store-credentials mythra-notary` keeps in the login keychain. Over SSH that
// keychain has to be unlocked first (apps/desktop/README.md). Tauri could do both, but it gives every
// program in the app the app's own entitlements and doesn't sign what's in Resources.
// quirk: PLATFORM-103
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../../scripts/lib/proc.mjs";

const tauriDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri");
const entitlements = join(tauriDir, "entitlements");
const dmgLayout = join(tauriDir, "dmg", "layout.DS_Store");
/** Made once per Mac: `xcrun notarytool store-credentials`. */
const NOTARY_PROFILE = "mythra-notary";
const MIN = 60_000;
/** Apple usually answers in a few minutes. */
const NOTARIZE_MS = 45 * MIN;

/** Runs a program with a hard limit; what it says is in the error when it fails. */
function run(file, args, timeout, input, env = process.env) {
  return new Promise((done, fail) => {
    // Without a terminal of its own, notarytool reads the password from its input.
    const detached = input !== undefined;
    const options = { timeout, killSignal: "SIGKILL", detached, env, maxBuffer: 2 ** 26 };
    const child = execFile(file, args, options, (err, stdout, stderr) => {
      if (!err) return done(stdout + stderr);
      const why = err.killed ? `stopped after ${timeout / MIN} min` : `exit ${err.code}`;
      fail(new Error(`${basename(file)} ${args[0]}: ${why}\n${stdout}${stderr}`));
    });
    child.stdin.end(input);
  });
}

/** The programs and native modules in the app's Resources, which nothing else signs. */
function nativeFiles(app) {
  const dir = join(app, "Contents", "Resources");
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && (f.name.endsWith(".node") || f.name === "spawn-helper"))
    .map((f) => join(f.parentPath, f.name));
}

/** The certificate Apple gave for apps outside its store, from this Mac's keychain. */
export async function developerId() {
  if (process.env.APPLE_SIGNING_IDENTITY) return process.env.APPLE_SIGNING_IDENTITY;
  const found = await run("security", ["find-identity", "-v", "-p", "codesigning"], MIN);
  const name = found.match(/"(Developer ID Application: [^"]+)"/)?.[1];
  if (!name) throw new Error("the keychain has no Developer ID Application certificate");
  return name;
}

export async function signApp(app, identity = process.env.APPLE_SIGNING_IDENTITY || "-") {
  const local = identity === "-";
  // The hardened runtime loads only what the same team signed, and a signature for this Mac has no team.
  const how = local ? ["--timestamp=none"] : ["--timestamp", "--options", "runtime"];
  const sign = (file, extra = []) =>
    run("codesign", ["--force", "--sign", identity, ...how, ...extra, file], 5 * MIN);
  const programs = join(app, "Contents", "MacOS");
  // Ours, which cargo leaves unstripped here (PLATFORM-104). Node's own is the published one.
  for (const name of readdirSync(programs)) {
    if (name !== "mythra-node") await run("strip", [join(programs, name)], MIN);
  }
  for (const file of nativeFiles(app)) await sign(file);
  await sign(join(programs, "mythra-spawn"));
  // V8 compiles as it runs; the runtime allows that only by name.
  await sign(join(programs, "mythra-node"), ["--entitlements", join(entitlements, "node.plist")]);
  // The app last: its signature covers the others.
  await sign(app, ["--entitlements", join(entitlements, "app.plist")]);
  await run("codesign", ["--verify", "--deep", "--strict", app], 5 * MIN);
  console.log(`signed ${basename(app)} ${local ? "for this Mac only" : `as ${identity}`}`);
}

/** Who asks Apple: the environment, or what this Mac's keychain has under `NOTARY_PROFILE`. */
function notaryAccount() {
  const { APPLE_ID, APPLE_TEAM_ID, APPLE_PASSWORD } = process.env;
  if (!APPLE_PASSWORD) return { args: ["--keychain-profile", NOTARY_PROFILE], input: "" };
  if (!APPLE_ID || !APPLE_TEAM_ID)
    throw new Error("notarizing needs APPLE_ID and APPLE_TEAM_ID too");
  // The password isn't among the arguments, which every program on the Mac can read.
  return {
    args: ["--apple-id", APPLE_ID, "--team-id", APPLE_TEAM_ID],
    input: `${APPLE_PASSWORD}\n`,
  };
}

const notary = (args, limit) => {
  const { args: account, input } = notaryAccount();
  return run("xcrun", ["notarytool", ...args, ...account], limit, input);
};

/** Fails when Apple doesn't know the account, before a build that takes minutes. */
export const checkNotary = () => notary(["history"], 2 * MIN);

/** Sends a zip or a disk image to Apple and waits for its yes. */
async function submit(file) {
  const said = await notary(["submit", file, "--wait", "--output-format", "json"], NOTARIZE_MS);
  const { id, status } = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1));
  if (status === "Accepted") return id;
  throw new Error(`Apple said ${status} (${id}):\n${await notary(["log", id], 5 * MIN)}`);
}

/** Apple's check of a signed app. The answer is stapled to it, so it also opens offline. */
export async function notarizeApp(app) {
  const dir = mkdtempSync(join(tmpdir(), "mythra-notarize-"));
  try {
    const zip = join(dir, "app.zip");
    await run("ditto", ["-c", "-k", "--keepParent", app, zip], 10 * MIN);
    const id = await submit(zip);
    await run("xcrun", ["stapler", "staple", app], 5 * MIN);
    await run("spctl", ["--assess", "--type", "execute", "--verbose", app], 5 * MIN);
    console.log(`notarized and stapled ${basename(app)} (${id})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The same for a disk image, signed first. Gatekeeper looks at the image before the app on it. */
export async function signAndNotarizeDmg(dmg, identity) {
  await run("codesign", ["--force", "--sign", identity, "--timestamp", dmg], 5 * MIN);
  const id = await submit(dmg);
  await run("xcrun", ["stapler", "staple", dmg], 5 * MIN);
  const assess = ["--assess", "--type", "open", "--context", "context:primary-signature"];
  await run("spctl", [...assess, "--verbose", dmg], 5 * MIN);
  console.log(`notarized and stapled ${basename(dmg)} (${id})`);
}

/**
 * A disk image with the app beside a link to Applications. The window's size and the icons' places are
 * in a `.DS_Store` that was made once (apps/desktop/README.md), for an app of this name.
 */
export async function makeDmg(app, dmg, name) {
  const dir = mkdtempSync(join(tmpdir(), "mythra-dmg-"));
  try {
    // The image takes the folder's own mode over, and a temporary one is closed to everyone else.
    chmodSync(dir, 0o755);
    // `ditto` keeps the signature and the stapled answer as they are.
    await run("ditto", [app, join(dir, basename(app))], 10 * MIN);
    symlinkSync("/Applications", join(dir, "Applications"));
    copyFileSync(dmgLayout, join(dir, ".DS_Store"));
    rmSync(dmg, { force: true });
    const how = ["-volname", name, "-srcfolder", dir, "-fs", "HFS+", "-format", "UDZO"];
    await run("hdiutil", ["create", ...how, "-imagekey", "zlib-level=9", dmg], 10 * MIN);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What the updater downloads: the app alone, without the `._` files Apple's tar adds by itself. */
export async function packApp(app, archive) {
  const env = { ...process.env, COPYFILE_DISABLE: "1" };
  const args = ["--no-xattrs", "-czf", archive, "-C", dirname(app), basename(app)];
  await run("tar", args, 10 * MIN, undefined, env);
}

if (isMain(import.meta.url)) {
  const [command, app] = process.argv.slice(2);
  const work = { sign: signApp, notarize: notarizeApp }[command];
  if (!work || !app) {
    console.error("usage: node scripts/macos-sign.mjs sign|notarize <app>");
    process.exit(64);
  }
  await work(resolve(app)).catch((e) => {
    console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  });
}

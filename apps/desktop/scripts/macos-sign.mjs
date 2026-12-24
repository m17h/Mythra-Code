// Signs and notarizes the Mac app with everything in it.
//
//   node scripts/macos-sign.mjs sign <app>       signs it, from the inside out
//   node scripts/macos-sign.mjs notarize <app>   sends it to Apple, waits, and staples the answer to it
//
// `sign` takes APPLE_SIGNING_IDENTITY, "Developer ID Application: …", or signs for this Mac only without
// one. `notarize` takes APPLE_ID, APPLE_TEAM_ID and APPLE_PASSWORD, an app-specific password. Over SSH the
// login keychain has to be unlocked first (apps/desktop/README.md). Tauri could do both, but it gives every
// program in the app the app's own entitlements and doesn't sign what's in Resources.
// quirk: PLATFORM-103
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../../scripts/lib/proc.mjs";

const entitlements = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri/entitlements");
const MIN = 60_000;
/** Apple usually answers in a few minutes. */
const NOTARIZE_MS = 45 * MIN;

/** Runs a program with a hard limit; what it says is in the error when it fails. */
function run(file, args, timeout, input) {
  return new Promise((done, fail) => {
    // Without a terminal of its own, notarytool reads the password from its input.
    const options = { timeout, killSignal: "SIGKILL", detached: input !== undefined };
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

/** Apple's check of a signed app. The answer is stapled to it, so it also opens offline. */
export async function notarizeApp(app) {
  const missing = ["APPLE_ID", "APPLE_TEAM_ID", "APPLE_PASSWORD"].filter((n) => !process.env[n]);
  if (missing.length) throw new Error(`notarizing needs ${missing.join(", ")}`);
  const dir = mkdtempSync(join(tmpdir(), "mythra-notarize-"));
  try {
    const zip = join(dir, "app.zip");
    await run("ditto", ["-c", "-k", "--keepParent", app, zip], 10 * MIN);
    const account = ["--apple-id", process.env.APPLE_ID, "--team-id", process.env.APPLE_TEAM_ID];
    // Not among the arguments, which every program on the Mac can read.
    const password = `${process.env.APPLE_PASSWORD}\n`;
    const notary = (args, limit) =>
      run("xcrun", ["notarytool", ...args, ...account], limit, password);
    const said = await notary(["submit", zip, "--wait", "--output-format", "json"], NOTARIZE_MS);
    const { id, status } = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1));
    if (status !== "Accepted") {
      const log = await notary(["log", id], 5 * MIN);
      throw new Error(`Apple said ${status} (${id}):\n${log}`);
    }
    await run("xcrun", ["stapler", "staple", app], 5 * MIN);
    await run("spctl", ["--assess", "--type", "execute", "--verbose", app], 5 * MIN);
    console.log(`notarized and stapled ${basename(app)} (${id})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

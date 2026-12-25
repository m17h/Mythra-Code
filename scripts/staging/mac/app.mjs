// The staging app on a Mac, as the drill sees it: what app.mjs is on Windows. Nothing here kills a
// process: the app is asked to quit and its engine to drain, the way Mythra Work does it.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { exec } from "../../lib/steps.mjs";
import { until } from "../app.mjs";
import { readyEngine } from "../engine.mjs";
import { IDENTITY, workDir } from "../kit.mjs";
import * as data from "./data.mjs";
import * as driver from "./driver.mjs";

const MIN = 60_000;
const { productName, mainBinaryName, identifier } = IDENTITY;

export const bundle = join("/Applications", `${productName}.app`);
const programs = join(bundle, "Contents", "MacOS");
const exe = join(programs, mainBinaryName);
export const shotsDir = join(workDir, "shots");

async function run(cmd, args, step) {
  const { code, stdout, stderr } = await exec(cmd, args, step);
  if (code !== 0) throw new Error(`${basename(cmd)} ${args[0]}: exit code ${code}\n${stderr}`);
  return stdout;
}

/** The staging app's own processes, by the programs in its bundle. */
export async function processes(step) {
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,comm="], step);
  return stdout
    .split("\n")
    .map((line) => line.trim().match(/^(\d+) (.*)$/))
    .filter((found) => found?.[2].startsWith(`${programs}/`))
    .map(([, pid, program]) => ({ pid: Number(pid), program: basename(program) }));
}

/** The version of the installed app, or `undefined`. */
export async function installedVersion(step) {
  const plist = join(bundle, "Contents", "Info.plist");
  if (!existsSync(plist)) return undefined;
  const args = ["-extract", "CFBundleShortVersionString", "raw", plist];
  const { code, stdout } = await exec("/usr/bin/plutil", args, step);
  return code === 0 ? stdout.trim() : undefined;
}

/** Whether both the shell (its menu bar icon) and the page are connected to that port. */
async function bothConnected(port, shell, step) {
  const page = await driver.pageProcesses(step);
  const args = ["-nP", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fp"];
  const { stdout } = await exec("/usr/sbin/lsof", args, step);
  const pids = stdout.split("\n").map((line) => Number(line.slice(1)));
  return Boolean(page) && pids.includes(shell) && pids.includes(page.network);
}

/** Waits until `version` is installed and open, and its window and shell talk to its engine. */
export const running = (version, step) =>
  until(async () => {
    if ((await installedVersion(step)) !== version) return undefined;
    const shells = (await processes(step)).filter((p) => p.program === mainBinaryName);
    const engine = await readyEngine();
    if (shells.length !== 1 || engine?.version !== version) return undefined;
    const works = await bothConnected(engine.port, shells[0].pid, step);
    return works && { shell: shells[0], engine };
  }, step);

/** Opens the app as a click on it does, with `args` for a second launch. */
export const open = (step, args = []) =>
  run("/usr/bin/open", [...(args.length ? ["-n"] : []), bundle, "--args", ...args], step);

/** Waits for a question of the app's with `button` and presses it. Returns what it said. */
export const answer = (button, step, shot) =>
  until(async () => {
    if (shot) await capture(shot, step);
    return driver.press(button, step);
  }, step);

/** Asks the running app for an update, as its menu bar entry does, and accepts it. */
export async function acceptUpdate(step, shot) {
  await open(step, ["--update"]);
  await answer("Update and restart", step, shot);
}

/** The app window's own picture, in `shots/`. */
export async function capture(name, step) {
  const png = await driver.picture(step);
  if (!png) return undefined;
  mkdirSync(shotsDir, { recursive: true });
  const file = join(shotsDir, `${name}.png`);
  writeFileSync(file, png);
  return file;
}

/** Whether Apple's tools find the installed app whole and signed by us. Throws if not. */
export async function checkSignature(step) {
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], step);
  const { stderr } = await exec("/usr/bin/codesign", ["-dv", bundle], step);
  if (!/^TeamIdentifier=[A-Z0-9]{10}$/m.test(stderr)) throw new Error("no team signed this app");
}

/** Puts the app of a packed archive in Applications. */
export const unpack = (steps, name, archive) =>
  steps.run(name, "/usr/bin/tar", ["-xzf", archive, "-C", "/Applications"], { limitMs: 3 * MIN });

/** Installs from the disk image, as the window it opens says to: the app goes into Applications. */
export const installFrom = (steps, name, image) =>
  steps.task(name, 3 * MIN, async (step) => {
    const at = join(workDir, "image");
    await run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-mountpoint", at, image], step);
    try {
      const from = join(at, `${productName}.app`);
      await run("/usr/bin/ditto", [from, bundle], step);
    } finally {
      await run("/usr/bin/hdiutil", ["detach", at], step);
    }
    await checkSignature(step);
  });

/** `--installer-status`: 0 when the app is closed, or what its running work makes of it. */
export async function status(step) {
  const { code, stdout } = await exec(exe, ["--installer-status", identifier], step);
  return { code, said: stdout.trim() };
}

/** What Mythra Work runs before it updates or removes the app. Returns once nothing of it runs. */
export async function drain(step, mode = "stop") {
  if (!existsSync(join(programs, "mythra-node"))) return;
  const args = ["--installer-drain", identifier, mode, "90", join(workDir, "no-such-program")];
  await run(exe, args, step);
  const left = (await processes(step)).filter((p) => p.program !== "mythra-spawn");
  if (left.length > 0) {
    throw new Error(`still open: ${left.map((p) => `${p.program} ${p.pid}`).join(", ")}`);
  }
  // It ends what the engine had started, a moment after the engine.
  await until(async () => (await processes(step)).length === 0, step);
}

/** Removes the app the way a user does, by its bundle. Its data stays. */
export async function uninstall(step) {
  await drain(step);
  rmSync(bundle, { recursive: true, force: true });
}

/** Removes the app and its data: nothing of it is left on this Mac. */
export async function removeEverything(step) {
  await uninstall(step);
  // The web view's own processes end a moment after the app, and write until then.
  await until(async () => {
    await exec("/usr/bin/defaults", ["delete", identifier], step);
    for (const path of data.leftovers()) {
      step.log.write(`removing ${path}\n`);
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    return data.leftovers().length === 0;
  }, step);
  await data.removeKey();
}

const BACKGROUND = 48;

/** The pixels of a PNG: macOS turns it into a bitmap, whose bytes can be read as they are. */
async function pixels(file, step) {
  const bmp = join(tmpdir(), `mythra-drill-${process.pid}.bmp`);
  try {
    await run("/usr/bin/sips", ["-s", "format", "bmp", file, "--out", bmp], step);
    const bytes = readFileSync(bmp);
    const [start, width, high, bits] = [
      bytes.readUInt32LE(10),
      bytes.readInt32LE(18),
      Math.abs(bytes.readInt32LE(22)),
      bytes.readUInt16LE(28),
    ];
    const size = bits / 8;
    const row = Math.ceil((width * size) / 4) * 4;
    const all = [];
    // Without the edges, where the window's own buttons are.
    for (let y = BACKGROUND * 2; y < high - BACKGROUND * 2; y += 2) {
      for (let x = BACKGROUND * 2; x < width - BACKGROUND * 2; x += 2) {
        all.push(bytes.readUIntLE(start + y * row + x * size, 3));
      }
    }
    return all;
  } finally {
    rmSync(bmp, { force: true });
  }
}

const far = (a, b) =>
  [0, 8, 16].some((shift) => Math.abs(((a >> shift) & 255) - ((b >> shift) & 255)) > 12);
const share = (list, test) => Math.round((1000 * list.filter(test).length) / list.length);

/** Whether the system plays sound for one of the page's processes. */
async function heard(step) {
  const page = await driver.pageProcesses(step);
  const { stdout } = await exec("/usr/bin/pmset", ["-g", "assertions"], step);
  const playing = stdout.split(/\n(?= {3}pid )/).filter((part) => part.includes("audio-out"));
  const pids = playing.map((part) => Number(part.match(/Created for PID: (\d+)/)?.[1]));
  return page !== undefined && pids.some((pid) => Object.values(page).includes(pid));
}

/** Whether the staging app is the one in front. */
async function inFront(step) {
  const { stdout: front } = await exec("/usr/bin/lsappinfo", ["front"], step);
  const { stdout } = await exec("/usr/bin/lsappinfo", ["info", "-only", "pid", front.trim()], step);
  const pid = Number(stdout.match(/pid = (\d+)/)?.[1]);
  return (await processes(step)).some((p) => p.pid === pid);
}

/** Presses the button with this name in the app's page, as a screen reader does. */
export const begin = (name, step) =>
  driver.inPage(
    `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(name)})?.click();
     return true;`,
    step,
  );

/** What the app window shows now, for `missing` in drawn.mjs, and its picture. */
export async function look(step, shot) {
  const names = await driver.inPage(
    `const labels = [...document.querySelectorAll("[aria-label]")].map((e) => e.ariaLabel);
     return [...labels, ...document.body.innerText.split("\\n").map((t) => t.trim())];`,
    step,
  );
  const first = names && (await capture(shot, step));
  if (!first) return undefined;
  const before = await pixels(first, step);
  await new Promise((r) => setTimeout(r, 700));
  const second = await capture(shot, step);
  if (!second) return undefined;
  const after = await pixels(second, step);
  const counts = new Map();
  for (const p of after) counts.set(p, (counts.get(p) ?? 0) + 1);
  const [background] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
  return {
    names,
    inFront: await inFront(step),
    drawn: share(after, (p) => far(p, background)),
    moved: share(after, (p, i) => far(p, before[i])),
    sound: (await heard(step)) ? 1000 : 0,
  };
}

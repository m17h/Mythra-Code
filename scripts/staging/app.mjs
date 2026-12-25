// The staging app on this PC, as the drill sees it: installing it, starting it, what's running, its
// message boxes, and removing every trace of it. Nothing here kills a process: the app is asked to
// quit and its engine to drain, the way setup does it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec } from "../lib/steps.mjs";
import { dataRoot, leftovers, local, removeKeys } from "./data.mjs";
import { IDENTITY, workDir } from "./kit.mjs";

const MIN = 60_000;
const { productName, mainBinaryName, identifier } = IDENTITY;

export const installDir = join(local, productName);
export const exe = join(installDir, `${mainBinaryName}.exe`);
export const shotsDir = join(workDir, "shots");
/** Where the updater puts the installers it downloads. */
const downloads = join(tmpdir(), `${productName}-*`);
/** An uninstaller goes on from a copy of itself in here, so that it can delete the original. */
const uninstallers = join(tmpdir(), "~nsu*.tmp");
const WINDOWS = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion";
const UNINSTALL = `${WINDOWS}\\Uninstall\\${productName}`;
/** The registry keys an uninstall leaves: the installer's own, and what Windows notes on its toasts. */
const KEYS = [
  `HKCU\\Software\\mythra\\${productName}`,
  `${WINDOWS}\\Notifications\\Settings\\${identifier}`,
];

/** Polls `check` until it gives something, or the step hits its limit. */
export async function until(check, step) {
  while (!step.signal.aborted) {
    const found = await check();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function windows(action, step, params = {}) {
  const script = fileURLToPath(new URL("./windows.ps1", import.meta.url));
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script];
  const given = { Action: action, Folders: `${installDir}|${downloads}`, ...params };
  for (const [name, value] of Object.entries(given)) args.push(`-${name}`, value);
  const { code, stdout } = await exec("powershell.exe", args, step);
  if (code !== 0) throw new Error(`windows.ps1 ${action} failed (exit code ${code})`);
  return stdout.trim() ? JSON.parse(stdout) : undefined;
}

/** The staging app's processes and running setups, with their versions and windows. */
export const processes = (step) => windows("list", step);

/** Whether both the shell (its tray) and its window's web view are connected to that port. */
export async function bothConnected(port, step) {
  const names = await windows("clients", step, { Port: String(port) });
  return names.includes(`${mainBinaryName}.exe`) && names.includes("msedgewebview2.exe");
}

/** Runs a command line the way the user would: in their session, not as a child of the drill. */
export const start = (command, step) => windows("start", step, { Command: command });

/** Asks `windows` for a picture in `shots/`, if there's a name for one. */
function picture(name) {
  if (!name) return {};
  mkdirSync(shotsDir, { recursive: true });
  return { File: join(shotsDir, `${name}.png`) };
}

/** The app window's own picture. */
export const capture = (name, step) => windows("capture", step, picture(name));

/** What the app window shows now (drawn.mjs), and its picture. `null` without a window. */
export const look = (step, shot) => windows("look", step, picture(shot));

/** Presses the button with this name in the app's page, as a screen reader does. */
export const begin = (name, step) => windows("begin", step, { Button: name });

/** Presses `button` if a message box with it is open now. Returns what the box said. */
export async function press(button, step, shot) {
  const box = await windows("dialog", step, { Button: button, ...picture(shot) });
  return box?.pressed && box;
}

/**
 * Waits for a message box with `button` and presses it. Returns what it said. A box without that
 * button is the last one, still closing, or a surprise that the step's log then ends with.
 */
export const answer = (button, step, shot) => until(() => press(button, step, shot), step);

/**
 * Does `work` while the engine's program is opened again and again, the way Defender and Windows' app
 * inventory do it after an app has exited (PLATFORM-025).
 */
export async function whileScanned(step, work) {
  const done = new AbortController();
  const signal = AbortSignal.any([step.signal, done.signal]);
  const File = join(installDir, "mythra-node.exe");
  try {
    // The scan only ends when it's stopped, or by failing.
    return await Promise.race([work(), windows("hold", { ...step, signal }, { File })]);
  } finally {
    done.abort();
  }
}

async function reg(args, step) {
  const { code, stdout } = await exec("reg.exe", args, step);
  return code === 0 ? stdout : "";
}

/** The version Windows lists in Settings › Apps, or `undefined`. */
export async function installedVersion(step) {
  const text = await reg(["query", UNINSTALL, "/v", "DisplayVersion"], step);
  return text.match(/DisplayVersion\s+REG_SZ\s+(\S+)/)?.[1];
}

export function engineJson() {
  try {
    return JSON.parse(readFileSync(join(dataRoot, "engine.json"), "utf8"));
  } catch {
    return undefined;
  }
}

/** Runs a setup without its window. */
export const install = (steps, name, setup) => steps.run(name, setup, ["/S"], { limitMs: 3 * MIN });

/** Asks the app to quit and the engine to stop, and waits until both are gone. */
async function stop(step) {
  // 1.37.3 has no engine, and its shell doesn't know the helper's flags.
  if (![exe, join(installDir, "mythra-node.exe")].every(existsSync)) return;
  // From a copy, as setup does it: a running program can't wait for its own file to come free.
  const helper = join(workDir, "drain-helper.exe");
  mkdirSync(workDir, { recursive: true });
  copyFileSync(exe, helper);
  const args = ["--installer-drain", identifier, "stop", "90", exe];
  const { code } = await exec(helper, args, step);
  if (code !== 0) throw new Error(`the staging app didn't stop (code ${code})`);
}

const uninstaller = join(installDir, "uninstall.exe");
/** The uninstaller goes on from its copy, so the exit of the one that was started says nothing. */
const uninstalled = (step) =>
  until(async () => !existsSync(exe) && !(await installedVersion(step)), step);

/** Uninstalls the app without a window. Its data stays. */
export async function uninstall(step) {
  await stop(step);
  if (!existsSync(uninstaller)) return;
  await windows("clear-toasts", step, { AppId: identifier });
  await exec(uninstaller, ["/S"], step);
  await uninstalled(step);
}

/** Presses `button` in the uninstaller's window as soon as it can be. Returns what the window said. */
const pressInUninstaller = (button, step, params) =>
  until(async () => {
    const window = { Folders: uninstallers, Title: `${productName} Uninstall` };
    const now = await windows("uninstaller", step, { ...window, Button: button, ...params });
    return now?.pressed && now;
  }, step);

/**
 * Uninstalls the running app in the window that Settings › Apps opens, with the box ticked that deletes
 * the data too. Returns what the box says, and the question that follows.
 */
export async function uninstallWithData(step, shots) {
  await windows("clear-toasts", step, { AppId: identifier });
  await exec(uninstaller, [], step);
  const ticked = { Tick: "yes", ...picture(shots.page) };
  const { box } = await pressInUninstaller("Uninstall", step, ticked);
  const question = await pressInUninstaller("Yes", step, picture(shots.question));
  await pressInUninstaller("Show details", step);
  await pressInUninstaller("Close", step, picture(shots.done));
  await uninstalled(step);
  return { box, question: question.texts.join("\n") };
}

/** Whether `path` could be deleted. The web view closes after the app, and writes until it has. */
function removed(path, step) {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch (e) {
    if (!["ENOTEMPTY", "EBUSY", "EPERM"].includes(e.code)) throw e;
    step.log.write(`not yet: ${e.message}\n`);
  }
}

/** Uninstalls the app and deletes its data: nothing of it is left on this PC. */
export async function removeEverything(step) {
  await uninstall(step);
  for (const path of [installDir, ...leftovers()]) {
    if (!existsSync(path)) continue;
    step.log.write(`removing ${path}\n`);
    await until(() => removed(path, step), step);
  }
  for (const key of KEYS) await reg(["delete", key, "/f"], step);
  await removeKeys();
}

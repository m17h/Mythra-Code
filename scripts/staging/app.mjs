// The staging app on this PC, as the drill sees it: installing it, starting it, what's running, its
// message boxes, and removing every trace of it. Nothing here kills a process: the app is asked to
// quit and its engine to drain, the way setup does it.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec } from "../lib/steps.mjs";
import { IDENTITY, workDir } from "./kit.mjs";

const MIN = 60_000;
const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const { productName, mainBinaryName, identifier } = IDENTITY;

export const installDir = join(local, productName);
export const exe = join(installDir, `${mainBinaryName}.exe`);
export const dataRoot = join(homedir(), ".mythra", "code-staging");
export const shotsDir = join(workDir, "shots");
/** Where the updater puts the installers it downloads. */
const downloads = join(tmpdir(), `${productName}-*`);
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

/** The app window's own picture, in `shots/`. */
export function capture(name, step) {
  mkdirSync(shotsDir, { recursive: true });
  return windows("capture", step, { File: join(shotsDir, `${name}.png`) });
}

/** Presses `button` if a message box with it is open now. Returns what the box said. */
export async function press(button, step, shot) {
  mkdirSync(shotsDir, { recursive: true });
  const File = shot ? { File: join(shotsDir, `${shot}.png`) } : {};
  const box = await windows("dialog", step, { Button: button, ...File });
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

/** Uninstalls the app the way Settings › Apps does. Its data stays. */
export async function uninstall(step) {
  await stop(step);
  const uninstaller = join(installDir, "uninstall.exe");
  if (!existsSync(uninstaller)) return;
  await windows("clear-toasts", step, { AppId: identifier });
  // The uninstaller goes on from a copy of itself, so its own exit says nothing.
  await exec(uninstaller, ["/S"], step);
  await until(async () => !existsSync(exe) && !(await installedVersion(step)), step);
}

/** Everything the staging app keeps outside its program folder. */
export function leftovers() {
  const inFolder = (dir, prefix) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((name) => name.startsWith(prefix))
          .map((name) => join(dir, name))
      : [];
  return [
    ...inFolder(join(homedir(), ".mythra"), "code-staging"),
    ...inFolder(local, identifier),
    ...inFolder(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), identifier),
    ...inFolder(tmpdir(), `${productName}-`),
  ];
}

/** Uninstalls the app and deletes its data: nothing of it is left on this PC. */
export async function removeEverything(step) {
  await uninstall(step);
  for (const path of [installDir, ...leftovers()]) {
    if (!existsSync(path)) continue;
    step.log.write(`removing ${path}\n`);
    rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
  for (const key of KEYS) await reg(["delete", key, "/f"], step);
}

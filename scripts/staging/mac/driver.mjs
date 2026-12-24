// The staging app's window on a Mac, asked through the `qa-driver` its builds have
// (apps/desktop/src-tauri/src/mac/driver.rs): there's no debugging port, and looking at other programs'
// windows or clicking in them needs a permission only the user can give. The folder lies beside the data
// root, where an app that has just updated itself finds it too.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataRoot } from "../data.mjs";

export const driverDir = `${dataRoot}-qa`;
const ANSWER_MS = 10_000;
let count = 0;

/** Has to be there before the app starts. */
export function prepareDriver() {
  mkdirSync(driverDir, { recursive: true });
}

/** One request. Its answer is a file, or `undefined`: no app, or one that's just closing. */
async function ask(kind, text, step) {
  count += 1;
  const file = (extension) => join(driverDir, `${process.pid}-${count}.${extension}`);
  writeFileSync(file("tmp"), text);
  renameSync(file("tmp"), file(kind));
  const deadline = Date.now() + ANSWER_MS;
  try {
    while (!step.signal.aborted && Date.now() < deadline) {
      const answer = [file("png"), file("out")].find(existsSync);
      if (answer) return readFileSync(answer);
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    // The next version would still do what this one didn't.
    for (const extension of [kind, "png", "out"]) rmSync(file(extension), { force: true });
  }
}

/** Runs `script`, the body of a function, in the page, and gives what it returns. */
export async function inPage(script, step) {
  const answer = (
    await ask("js", `return JSON.stringify((() => {${script}})())`, step)
  )?.toString();
  if (!answer || answer.startsWith("error:")) {
    if (answer) step.log.write(`${answer}\n`);
    return undefined;
  }
  return JSON.parse(answer);
}

/** A picture of the window as it is on the screen, as PNG. */
export async function picture(step) {
  const png = await ask("window", "", step);
  return png?.subarray(1, 4).toString() === "PNG" ? png : undefined;
}

/** Presses `button` if a question of the app's with it is open now. Returns what the question said. */
export const press = async (button, step) => (await ask("press", button, step))?.toString();

/** The processes of the page: what draws it, what has the GPU and the sound, what has the network. */
export async function pageProcesses(step) {
  const [page, gpu, network] = ((await ask("pids", "", step))?.toString() ?? "")
    .split(" ")
    .map(Number);
  return network ? { page, gpu, network } : undefined;
}

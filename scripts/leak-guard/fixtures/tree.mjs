// A shell with a node process below it, the way a check or a Run command looks to a test.
import { spawn } from "node:child_process";
import { once } from "node:events";

/** Starts the two and waits until the lower one runs. Returns the shell, the test's own child. */
export async function startTree() {
  const shell = spawn(`node hold.mjs ${process.env.LEAK_TEST_PORT} && echo done`, {
    cwd: import.meta.dirname,
    shell: true,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  await once(shell.stdout, "data");
  return shell;
}

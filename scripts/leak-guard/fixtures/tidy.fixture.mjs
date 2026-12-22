import { spawn } from "node:child_process";
import { once } from "node:events";
import { it } from "vitest";

it("ends its process without waiting for it to be gone", async () => {
  const child = spawn(process.execPath, ["hold.mjs", process.env.LEAK_TEST_PORT], {
    cwd: import.meta.dirname,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  await once(child.stdout, "data");
  child.kill();
});

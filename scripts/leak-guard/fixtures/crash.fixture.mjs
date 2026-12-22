import { it } from "vitest";
import { startTree } from "./tree.mjs";

it("dies with a process running", async () => {
  await startTree();
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => {});
});

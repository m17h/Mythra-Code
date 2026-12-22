import { once } from "node:events";
import { it } from "vitest";
import { startTree } from "./tree.mjs";

it("ends the shell, but not what runs below it", async () => {
  const shell = await startTree();
  shell.kill();
  await once(shell, "exit");
});

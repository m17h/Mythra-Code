import { afterAll, it } from "vitest";
import { startTree } from "./tree.mjs";

afterAll(() => {
  throw new Error("the cleanup broke");
});

it("starts a process its cleanup should end", async () => {
  await startTree();
});

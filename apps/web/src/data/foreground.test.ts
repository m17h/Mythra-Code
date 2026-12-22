// "Open in editor" opened Cursor behind Mythra, so it looked like nothing happened (PLATFORM-047).
import type { MythraClient } from "@mythra/client";
import { expect, it } from "vitest";
import { openingInFront } from "./foreground.ts";

it("has the shell let the window come to the front before the engine opens it", async () => {
  const order: string[] = [];
  const engine = {
    call: async (method: string) => {
      order.push(method);
      return {};
    },
  } as unknown as MythraClient;
  const client = openingInFront(engine, async (command) => {
    // The permission has to be there first, so a slow answer holds the call.
    await Promise.resolve();
    order.push(command);
    // A shell that refuses doesn't keep the window from opening.
    throw new Error("not in front");
  });
  await client.call("host.openInEditor", { path: "C:\\dev\\app" });
  await client.call("presets.list", {});
  expect(order).toEqual(["shell_allow_foreground", "host.openInEditor", "presets.list"]);
});

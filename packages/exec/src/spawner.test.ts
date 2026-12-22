// The Node fallback's tree kill, with real processes. Each process of the tree holds a connection to
// the test, so "it ended" is that connection closing, never a look at a PID.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer, type Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createNodeSpawner } from "./spawner.ts";

/** Connects to the test, starts a copy of itself once, and ends if the test goes away. */
const TREE = `
const { connect } = require("node:net");
const { spawn } = require("node:child_process");
const [port, depth] = process.argv.slice(2);
connect(Number(port), "127.0.0.1").on("error", () => {}).on("close", () => process.exit()).resume();
if (depth !== "0") spawn(process.execPath, [__filename, port, "0"], { stdio: "ignore" });
`;

// quirk: PLATFORM-037
it("ends the whole tree when taskkill takes longer than the wait for it", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mythra-exec-tree-"));
  writeFileSync(path.join(dir, "tree.js"), TREE);
  const sockets: Socket[] = [];
  const server = createServer((s) => void sockets.push(s.on("error", () => {})));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const port = (server.address() as AddressInfo).port;
    const p = createNodeSpawner({ killWaitMs: 1 }).spawn({
      command: { kind: "shell", line: `node tree.js ${port} 1` },
      cwd: dir,
    });
    while (sockets.length < 2) await new Promise((r) => setTimeout(r, 10));
    const gone = sockets.map((s) => new Promise((done) => s.once("close", done)));

    await p.killTree();

    // Waits only for ends that come: with the tree orphaned, this is where the test hangs.
    await Promise.all(gone);
    expect((await p.exited).kind).toBe("exit");
  } finally {
    for (const s of sockets) s.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

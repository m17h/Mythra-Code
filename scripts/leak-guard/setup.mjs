// The leak guard in a test file (a Vitest setup file): when the file's last hook is done, nothing it
// started may still run. On Dec 19, 2026 one test run left 36 idle node processes behind; they sat
// there for two days.
//
// On Windows the worker joins a Job Object of its own before the test file loads, so the check sees
// every descendant, also one whose parents are gone (which is what those 36 were). Elsewhere it
// covers the worker's direct children. What is left is ended, and the file fails and says which
// test started it.
import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { connect } from "node:net";
import { afterAll, expect, inject } from "vitest";
import { lineClient } from "./lines.mjs";
import { readEnded, report } from "./report.mjs";

/** For processes that were told to stop and are still on their way out. */
const GRACE_MS = Number(process.env.MYTHRA_LEAK_GRACE_MS ?? 10_000);

/** What the file started itself, and in which test: the newest one, where tests run side by side. */
const started = [];
subscribe("child_process", ({ process: child }) => {
  started.push({ child, test: expect.getState().currentTestName });
});

const guard = process.platform === "win32" ? await joinJob(inject("leakGuard")) : directChildren();

afterAll(async () => {
  const end = Date.now() + GRACE_MS;
  while ((await guard.running()) > 0) {
    if (Date.now() > end) {
      const ended = await guard.end();
      const by = started.map((s) => ({
        pid: s.child.pid,
        command: s.child.spawnargs?.join(" ") ?? "",
        test: s.test,
      }));
      if (ended.length > 0) throw new Error(report("This test file left", ended, by));
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  await guard.close();
});

async function joinJob(pipe) {
  const socket = connect(pipe);
  await once(socket, "connect");
  socket.unref();
  const ask = lineClient(socket, socket);
  const job = randomUUID();
  await ask("join", job, process.pid, encodeURIComponent(expect.getState().testPath ?? "a file"));
  const close = () => ask("close", job);
  return {
    running: async () => (await ask("list", job)).split(",").filter(Boolean).length,
    async end() {
      const ended = readEnded(await ask("end", job));
      await close();
      return ended;
    },
    close,
  };
}

function directChildren() {
  const alive = () =>
    started
      .map((s) => s.child)
      .filter((c) => c.pid !== undefined && c.exitCode === null && c.signalCode === null);
  return {
    running: async () => alive().length,
    async end() {
      const left = alive();
      // Not reaped yet, so the PID is still this child's.
      for (const c of left) c.kill("SIGKILL");
      return left.map((c) => ({ pid: c.pid, command: c.spawnargs.join(" ") }));
    },
    close: async () => {},
  };
}

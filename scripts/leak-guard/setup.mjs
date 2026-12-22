// The leak guard in a test file (a Vitest setup file): when the file's last hook is done, nothing it
// started may still run. On Dec 19, 2026 one test run left 36 idle node processes behind; they sat
// there for two days.
//
// On Windows the test worker joins a Job Object of its own before its first file loads, so the check
// sees every descendant, also one whose parents are gone (which is what those 36 were). Files that
// share a worker run one after the other, so what is left at the end of one is that file's.
// Elsewhere it covers the worker's direct children. What is left is ended, and the file fails and
// says which test started it.
import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { connect } from "node:net";
import { afterAll, expect, inject } from "vitest";
import { lineClient } from "./lines.mjs";
import { readEnded, report } from "./report.mjs";

/** For processes that were told to stop and are still on their way out. */
const GRACE_MS = Number(process.env.MYTHRA_LEAK_GRACE_MS ?? 10_000);

/** The worker's guard, made for its first file. */
const KEY = Symbol.for("mythra.leakGuard");
globalThis[KEY] ??= await guardWorker();
const guard = globalThis[KEY];
/** What this file starts itself, and in which test: the newest one, where tests run side by side. */
guard.started = [];
guard.testName = () => expect.getState().currentTestName;
await guard.begin(expect.getState().testPath ?? "a file");

afterAll(async () => {
  const end = Date.now() + GRACE_MS;
  while ((await guard.running()) > 0) {
    if (Date.now() > end) {
      const ended = await guard.end();
      await guard.done();
      const by = guard.started.map((s) => ({
        pid: s.child.pid,
        command: s.child.spawnargs?.join(" ") ?? "",
        test: s.test,
      }));
      if (ended.length > 0) throw new Error(report("This test file left", ended, by));
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  await guard.done();
});

async function guardWorker() {
  const worker = { started: [], testName: () => undefined };
  subscribe("child_process", ({ process: child }) => {
    worker.started.push({ child, test: worker.testName() });
  });
  const windows = process.platform === "win32";
  return Object.assign(worker, windows ? await joinJob(inject("leakGuard")) : ownChildren(worker));
}

async function joinJob(pipe) {
  const socket = connect(pipe);
  await once(socket, "connect");
  socket.unref();
  const ask = lineClient(socket, socket);
  const job = randomUUID();
  await ask("join", job, process.pid);
  return {
    begin: (file) => ask("begin", job, encodeURIComponent(file)),
    running: async () => (await ask("list", job)).split(",").filter(Boolean).length,
    end: async () => readEnded(await ask("end", job)),
    done: () => ask("done", job),
  };
}

function ownChildren(worker) {
  const alive = () =>
    worker.started
      .map((s) => s.child)
      .filter((c) => c.pid !== undefined && c.exitCode === null && c.signalCode === null);
  return {
    begin: async () => {},
    running: async () => alive().length,
    async end() {
      const left = alive();
      // Not reaped yet, so the PID is still this child's.
      for (const c of left) c.kill("SIGKILL");
      return left.map((c) => ({ pid: c.pid, command: c.spawnargs.join(" ") }));
    },
    done: async () => {},
  };
}

// The user's terminals and Run where the engine is slow or refuses: what reaches a shell that isn't
// there yet, why one didn't start, what Stop does before anything runs, and that nothing a thread
// started is left running where nobody can stop it.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PtyLoader } from "@mythra/exec";
import type { ThreadSnapshot } from "@mythra/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

interface Shell {
  size: [number, number];
  typed: string;
  killed: boolean;
  exit(code: number): void;
}

let h: FeatureHarness;
let shells: Shell[];
let threadId: string;
let refuse: string | null;

const loadPty: PtyLoader = async () => ({
  spawn(_file, _args, o) {
    if (refuse) throw new Error(refuse);
    let ended = (_: { exitCode: number }) => {};
    const shell: Shell = {
      size: [o.cols, o.rows],
      typed: "",
      killed: false,
      exit: (exitCode) => ended({ exitCode }),
    };
    shells.push(shell);
    return {
      pid: 0,
      onData: () => {},
      onExit: (l) => {
        ended = l;
      },
      write: (data) => {
        shell.typed += data;
      },
      resize: (cols, rows) => {
        shell.size = [cols, rows];
      },
      kill: () => {
        shell.killed = true;
      },
    };
  },
});

beforeEach(async () => {
  shells = [];
  refuse = null;
  h = await FeatureHarness.start({ loadPty });
  const projectId = await h.project();
  threadId = (await h.thread(projectId)).threadId;
  writeFileSync(join(h.projectDir, "app.js"), "require('fs').writeFileSync('ran.txt', 'x');\n");
  const save = [{ name: "App", run: "node app.js", beforeEachRun: null }];
  await h.ok("runConfig.edit", { projectId, save });
});

afterEach(async () => {
  await h.close();
});

const snap = async () =>
  (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
const open = () =>
  h.ok<{ terminalId: string; outputId: string }>("terminal.open", { threadId, cols: 80, rows: 24 });
const status = async (id: string) =>
  (await snap()).terminals.find((t) => t.id === id)?.status ?? "gone";
const is = (id: string, want: string) => until(async () => (await status(id)) === want);

/** Holds the checkout's lease back, as a busy thread does, until the returned function is called. */
function busyCheckout(): () => void {
  const { lease } = h.host;
  let free = () => {};
  const wait = new Promise<void>((resolve) => {
    free = resolve;
  });
  h.host.lease = async (o) => {
    await wait;
    return lease.call(h.host, o);
  };
  return free;
}

it("gives a shell that starts late the window's size and what was typed meanwhile", async () => {
  const free = busyCheckout();
  const { terminalId } = await open();
  h.features.terminal?.stream?.("terminal.resize", { terminalId, cols: 132, rows: 40 });
  h.features.terminal?.stream?.("terminal.input", { terminalId, data: "git st" });
  h.features.terminal?.stream?.("terminal.input", { terminalId, data: "atus\r" });
  expect(shells).toEqual([]);
  free();
  await is(terminalId, "open");
  expect(shells).toMatchObject([{ size: [132, 40], typed: "git status\r" }]);
});

it("says in the terminal why its shell didn't start", async () => {
  refuse = "File not found";
  const { terminalId, outputId } = await open();
  await is(terminalId, "exited");
  const out = (await h.engine.snapshot("output", { outputId })).snapshot as { tail: string };
  expect(out.tail).toMatch(/Couldn't start .*: File not found/);
});

it("forgets an ended terminal when it's closed, and at the next start", async () => {
  const ended = async () => {
    const { terminalId } = await open();
    await is(terminalId, "open");
    shells.at(-1)?.exit(0);
    await is(terminalId, "exited");
    return terminalId;
  };
  const closed = await ended();
  await h.ok("terminal.close", { terminalId: closed });
  const left = await ended();
  expect((await snap()).terminals.map((t) => t.id)).toEqual([left]);
  await h.restart();
  expect((await snap()).terminals).toEqual([]);
});

it("never starts a Run that was stopped while its checkout was busy", async () => {
  const free = busyCheckout();
  const { runSessionId } = await h.ok("runSession.start", { threadId });
  // The end can't be written before the checkout answers, as when both come at once.
  const { commit } = h.host;
  let write = () => {};
  const held = new Promise<void>((resolve) => {
    write = resolve;
  });
  let ending = false;
  h.host.commit = async (tx) => {
    ending = true;
    await held;
    return commit.call(h.host, tx);
  };
  await h.ok("runSession.stop", { runSessionId });
  await until(() => ending);
  free();
  await new Promise((r) => setTimeout(r, 50));
  write();
  await until(async () => (await snap()).runSessions[0]?.status === "exited");
  await until(async () => (await snap()).checkout?.lease.shared.runSessions === 0);
  expect((await snap()).runSessions[0]?.pid).toBeUndefined();
  expect(existsSync(join(h.projectDir, "ran.txt"))).toBe(false);
});

it("archives no thread whose terminal or Run would go on where nobody can stop it", async () => {
  const archive = async (id = threadId) => {
    const row = await h.engine.store.get<{ rev: number }>("SELECT rev FROM threads WHERE id = ?", [
      id,
    ]);
    const args = { threadId: id, archived: true };
    const r = await h.dispatch("thread.archive", args, { expectRev: row?.rev ?? 0 });
    return r.ok ? "archived" : (r.error.data as { details: { state: string } }).details.state;
  };
  const { terminalId } = await open();
  await is(terminalId, "open");
  expect(await archive()).toBe("terminalOpen");
  await h.ok("terminal.close", { terminalId });
  expect(shells[0]?.killed).toBe(true);

  writeFileSync(join(h.projectDir, "app.js"), "setInterval(() => {}, 1000);\n");
  const { runSessionId } = await h.ok("runSession.start", { threadId });
  await until(async () => (await snap()).runSessions[0]?.status === "running");
  expect(await archive()).toBe("runLive");
  // Another thread in the same folder shows the Run too, with its Stop.
  const other = await h.thread((await snap()).thread.projectId);
  expect(await archive()).toBe("archived");
  expect(await archive(other.threadId)).toBe("runLive");
  await h.ok("runSession.stop", { runSessionId });
  await until(async () => (await snap()).runSessions[0]?.status === "exited");
  expect(await archive(other.threadId)).toBe("archived");
});

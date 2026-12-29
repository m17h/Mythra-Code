// A hidden terminal comes and goes by itself, so nobody would notice one that stays: closing it ends the
// program, and whoever waits for the screen is let go. Through the real node-pty, whose internals the
// quiet close reaches into.
import os from "node:os";
import { expect, it } from "vitest";
import { HiddenTerminals } from "./hidden-terminal.ts";
import { loadNodePty, type PtyProcess } from "./node-pty.ts";

const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

// quirk: PLATFORM-027
it.runIf(process.platform === "win32")("ends its program when closed, with no helper", async () => {
  let pty: (PtyProcess & { _agent: { _getConsoleProcessList(): Promise<number[]> } }) | undefined;
  const terminals = new HiddenTerminals({
    loadPty: async () => {
      const real = await loadNodePty();
      return {
        spawn(...a) {
          pty = real.spawn(...a) as typeof pty;
          return pty as PtyProcess;
        },
      };
    },
  });
  const t = await terminals.open({
    file: "cmd.exe",
    args: ["/d", "/q", "/k", "echo ready"],
    cwd: os.tmpdir(),
    env: process.env,
    cols: 80,
    rows: 20,
  });
  const never = new AbortController().signal;
  expect(await t.until((l) => l.includes("ready"), never)).toBe(true);
  const pid = pty?.pid ?? 0;
  expect(isRunning(pid)).toBe(true);
  // node-pty's own answer comes from the helper, and names the whole console.
  expect(await pty?._agent._getConsoleProcessList()).toEqual([pid]);
  const waiting = t.until(() => false, never);
  await t.close();
  expect(await waiting).toBe(false);
  expect(isRunning(pid)).toBe(false);
  await terminals.dispose();
  await expect(
    terminals.open({ file: "cmd.exe", args: [], cwd: os.tmpdir(), env: {}, cols: 80, rows: 20 }),
  ).rejects.toThrow("shutting down");
});

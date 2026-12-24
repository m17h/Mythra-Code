import type { EventEmitter } from "node:events";
import os from "node:os";
import { describe, expect, it, vi } from "vitest";
import { loadNodePty, type PtyModule, type PtyProcess } from "./node-pty.ts";
import { type TerminalEvent, TerminalManager, TerminalUnavailableError } from "./terminal.ts";
import { until } from "./testing/until.ts";

/** What the tests below reach for in the real node-pty. */
interface RealPty extends PtyProcess {
  _agent: {
    _exitCode?: number;
    _inSocket: EventEmitter;
    _outSocket: EventEmitter & { destroy(): void };
    _conoutSocketWorker: { _worker: EventEmitter };
  };
}

/** A terminal running `args` in cmd.exe through the real node-pty, and that node-pty terminal. */
async function openCmd(args: string[], log: (message: string, err: unknown) => void = () => {}) {
  let pty: RealPty | undefined;
  const terms = new TerminalManager({
    shell: { file: "cmd.exe", args: ["/d", "/q", ...args] },
    log,
    loadPty: async () => {
      const real = await loadNodePty();
      return {
        spawn(...a) {
          pty = real.spawn(...a) as RealPty;
          return pty;
        },
      };
    },
  });
  const { id, pid = 0 } = await terms.open({ cwd: os.tmpdir(), cols: 100, rows: 30 });
  return { terms, id, pid, pty: pty as RealPty };
}

const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe("TerminalManager", () => {
  it("fails with a clear error when node-pty can't load, and recovers on a later try", async () => {
    let attempts = 0;
    const terms = new TerminalManager({
      loadPty: async () => {
        attempts++;
        throw new Error("The module was compiled against a different Node.js version");
      },
    });
    expect(await terms.available()).toEqual({
      ok: false,
      error: expect.stringMatching(/node-pty didn't load \(The module was compiled/),
    });
    await expect(terms.open({ cwd: os.tmpdir(), cols: 80, rows: 24 })).rejects.toBeInstanceOf(
      TerminalUnavailableError,
    );
    expect(attempts).toBe(2);
    expect(terms.list()).toEqual([]);
  });

  // quirk: PLATFORM-020
  it("starts no shell once shutdown began, also when node-pty was still loading", async () => {
    let loaded = (_: PtyModule) => {};
    const spawn = vi.fn();
    const terms = new TerminalManager({ loadPty: () => new Promise((r) => (loaded = r)) });
    const opening = terms.open({ cwd: os.tmpdir(), cols: 80, rows: 24 });
    terms.dispose();
    loaded({ spawn });
    await expect(opening).rejects.toThrow(/shutting down/);
    expect(spawn).not.toHaveBeenCalled();
  });

  // The real native module, as it will be packaged: prebuilds load, the shell runs, links are found,
  // and a shell that exits by itself is reported with its code.
  // quirk: PLATFORM-105
  it.skipIf(process.platform === "linux")("runs a real shell through node-pty", async () => {
    const cmd = { file: "cmd.exe", args: ["/d", "/q", "/k"] };
    const shell = process.platform === "win32" ? cmd : { file: "/bin/sh", args: [] };
    const terms = new TerminalManager({ shell });
    const events: TerminalEvent[] = [];
    terms.on((e) => events.push(e));
    const t = await terms.open({ cwd: os.tmpdir(), cols: 100, rows: 30 });
    expect(t.status).toBe("open");
    terms.input(t.id, "echo serving http://localhost:5173\r");
    await until(() => events.some((e) => e.type === "links"));
    expect(terms.resize(t.id, 120, 40)).toBe(true);
    terms.input(t.id, "exit 7\r");
    await until(() => terms.get(t.id)?.status === "exited");
    expect(terms.get(t.id)).toMatchObject({ status: "exited", exitCode: 7, cols: 120, rows: 40 });
    expect(terms.scrollback(t.id).text).toContain("serving");
    expect(terms.input(t.id, "late\r")).toBe(false);
    terms.dispose();
  });

  // quirk: PLATFORM-042
  // An error nobody handles fails this file, as it ended the engine.
  describe.runIf(process.platform === "win32")("whatever happens to a terminal", () => {
    it("logs a pipe that breaks, and the terminal just ends", async () => {
      const logged: unknown[] = [];
      const t = await openCmd(["/k"], (_message, err) => logged.push(err));
      const { _agent: agent } = t.pty;
      t.terms.input(t.id, "for /l %i in (1,1,100000000) do @echo line %i\r");
      await until(() => t.terms.scrollback(t.id).text.includes("line 50"));

      const broken = Object.assign(new Error("broken"), { code: "EPIPE" });
      const pipes = [agent._inSocket, agent._outSocket, agent._conoutSocketWorker._worker];
      for (const pipe of pipes) pipe.emit("error", broken);
      expect(logged).toEqual([broken, broken, broken]);

      // For real: the engine's end of the output closes while the shell prints, and node-pty's
      // worker, which writes to it, fails or is ended with the terminal.
      const worker = new Promise((ended) => agent._conoutSocketWorker._worker.on("exit", ended));
      agent._outSocket.destroy();
      await until(() => t.terms.get(t.id)?.status === "exited");
      await worker;
      await until(() => !isRunning(t.pid));
      t.terms.dispose();
    });

    it("takes a new size for a command that ends before its first output is heard", async () => {
      const t = await openCmd(["/c", "echo hi& exit 3"]);
      expect(t.terms.resize(t.id, 90, 25)).toBe(true);
      // The engine is busy until the command has ended, so it hears of the end first.
      const pause = new Int32Array(new SharedArrayBuffer(4));
      while (isRunning(t.pid)) Atomics.wait(pause, 0, 0, 5);
      await until(() => t.terms.get(t.id)?.status === "exited");
      expect(t.terms.get(t.id)?.exitCode).toBe(3);
      expect(t.terms.scrollback(t.id).text).toContain("hi");
      t.terms.dispose();
    });

    // quirk: PLATFORM-027
    it("never signals the shell's PID once the shell has ended", async () => {
      const t = await openCmd(["/k"]);
      await until(() => t.terms.scrollback(t.id).text.includes(">"));
      const stale: number[] = [];
      const kill = process.kill.bind(process);
      const spy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
        if (pid === t.pid && t.pty._agent._exitCode !== undefined) stale.push(pid);
        return kill(pid, signal);
      });
      // node-pty gives its helper five seconds, then falls back to the shell's PID.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        t.terms.close(t.id);
        while (t.pty._agent._exitCode === undefined) await new Promise((r) => setImmediate(r));
        vi.advanceTimersByTime(5_000);
        await new Promise((r) => setImmediate(r));
        expect(stale).toEqual([]);
      } finally {
        vi.useRealTimers();
        spy.mockRestore();
      }
    });
  });
});

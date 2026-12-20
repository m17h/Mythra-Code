import os from "node:os";
import { describe, expect, it, TestRunner } from "vitest";
import { type TerminalEvent, TerminalManager, TerminalUnavailableError } from "./terminal.ts";

/**
 * Polls `check` with no clock of its own: the test's limit (vitest.config.ts) ends a wait that
 * hangs. Process starts and kills run several times slower on a busy machine.
 */
async function until(check: () => boolean): Promise<void> {
  const signal = TestRunner.getCurrentTest()?.context.signal;
  while (!check()) {
    if (signal?.aborted) throw new Error(`the test ended while waiting for: ${String(check)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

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

  // The real native module, as it will be packaged: prebuilds load, the shell runs, links are found,
  // and a shell that exits by itself is reported with its code.
  it.runIf(process.platform === "win32")("runs a real shell through node-pty", async () => {
    const terms = new TerminalManager({ shell: { file: "cmd.exe", args: ["/d", "/q", "/k"] } });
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
});

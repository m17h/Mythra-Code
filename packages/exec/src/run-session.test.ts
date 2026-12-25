import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { OutputBuffer } from "./output.ts";
import { type RunEvent, RunSessionManager } from "./run-session.ts";
import { createNodeSpawner, type ExitInfo, type Spawner } from "./spawner.ts";
import { until } from "./testing/until.ts";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), "mythra-exec-"));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

/** A probe only: signal 0 is never delivered. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function manager(dir: string) {
  return new RunSessionManager({
    spawner: createNodeSpawner(),
    outputDir: path.join(dir, "out"),
    stopGraceMs: 500,
  });
}

describe("RunSessionManager", () => {
  it("never launches Run when the setup command fails", async () => {
    const dir = tempDir();
    const runs = manager(dir);
    const s = await runs.start({
      checkoutKey: dir,
      cwd: dir,
      beforeEachRun: `node -e "console.log('installing'); process.exit(3)"`,
      command: `node -e "require('fs').writeFileSync('ran.txt', 'x')"`,
    });
    const end = await runs.wait(s.id);
    expect(end).toMatchObject({ status: "failed", failedPhase: "setup", exitCode: 3 });
    expect(existsSync(path.join(dir, "ran.txt"))).toBe(false);
    expect(runs.output(s.id).text).toContain("installing");
  });

  it("Stop kills the whole tree, grandchildren included", async () => {
    const dir = tempDir();
    writeFileSync(
      path.join(dir, "server.js"),
      [
        "const { spawn } = require('node:child_process');",
        "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });",
        "require('node:fs').writeFileSync('grandchild.pid', String(g.pid));",
        "console.log('ready on http://localhost:4321');",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    const runs = manager(dir);
    const events: RunEvent[] = [];
    runs.on((e) => events.push(e));
    const s = await runs.start({ checkoutKey: dir, cwd: dir, command: "node server.js" });
    await until(() => runs.output(s.id).text.includes("ready"));
    const grandchild = Number(readFileSync(path.join(dir, "grandchild.pid"), "utf8"));
    expect(alive(grandchild)).toBe(true);

    const stopped = await runs.stop(s.id);
    expect(stopped.status).toBe("exited");
    await until(() => !alive(grandchild));
    expect(stopped.links.map((l) => l.target)).toEqual(["http://localhost:4321"]);
    const statuses = events.flatMap((e) => (e.type === "status" ? [e.session.status] : []));
    expect(statuses).toEqual(expect.arrayContaining(["running", "stopping", "exited"]));
  });

  it("keeps a character whole when the other stream speaks in the middle of it", async () => {
    const dir = tempDir();
    const [head, tail] = [
      Buffer.from("caf\u00e9").subarray(0, 4),
      Buffer.from("\u00e9\n").subarray(1),
    ];
    let out = (_: Buffer) => {};
    let err = (_: Buffer) => {};
    let end = (_: ExitInfo) => {};
    const exited = new Promise<ExitInfo>((resolve) => {
      end = resolve;
    });
    const spawner: Spawner = {
      spawn: () => ({
        pid: undefined,
        onStdout: (l) => (out = l),
        onStderr: (l) => (err = l),
        exited,
        interrupt: () => false,
        killTree: async () => {},
      }),
    };
    const runs = new RunSessionManager({ spawner, outputDir: path.join(dir, "out") });
    const s = await runs.start({ checkoutKey: dir, cwd: dir, command: "x" });
    out(head);
    err(Buffer.from("!"));
    out(tail);
    end({ kind: "exit", code: 0, signal: null });
    await runs.wait(s.id);
    expect(runs.output(s.id).text).toBe("caf!\u00e9\n");
  });

  it("starting again on the same checkout restarts it", async () => {
    const dir = tempDir();
    const runs = manager(dir);
    const command = `node -e "console.log('up'); setInterval(() => {}, 1000)"`;
    const first = await runs.start({ checkoutKey: dir, cwd: dir, command });
    await until(() => runs.output(first.id).text.includes("up"));
    const second = await runs.start({ checkoutKey: dir, cwd: dir, command });
    expect(runs.get(first.id)?.status).toBe("exited");
    expect(runs.active(dir)?.id).toBe(second.id);
    await runs.dispose();
    expect(runs.get(second.id)?.status).toBe("exited");
    await expect(runs.start({ checkoutKey: dir, cwd: dir, command })).rejects.toThrow(
      /shutting down/,
    );
  });
});

describe("OutputBuffer", () => {
  it("keeps a bounded tail in memory and every byte in the spill file", async () => {
    const dir = tempDir();
    const spillPath = path.join(dir, "spill.log");
    const out = new OutputBuffer({ capacityBytes: 10, spillPath });
    const parts = ["abc", "defgh", "ijklmnop", "é", "q", "0123456789ABCDEF"];
    let offset = 0;
    for (const p of parts) {
      expect(out.append(p)).toBe(offset);
      offset += Buffer.byteLength(p);
    }
    await out.end();
    const all = parts.join("");
    expect(out.size).toBe(Buffer.byteLength(all));
    expect(out.tail().length).toBe(10);
    expect(out.text()).toBe("6789ABCDEF");
    expect(out.retainedFrom).toBe(out.size - 10);
    expect(out.truncated).toBe(true);
    expect(readFileSync(spillPath, "utf8")).toBe(all);

    // A tail cut through a multi-byte character starts at the next whole one.
    const small = new OutputBuffer({ capacityBytes: 4 });
    small.append("aé漢");
    expect(small.text()).toBe("漢");
  });
});

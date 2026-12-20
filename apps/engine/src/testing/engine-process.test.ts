// The process-tree helpers behind the kill-and-reopen test. Windows keeps a dead parent's PID in
// ParentProcessId and hands that PID out again, so a fresh engine can "have" children that are
// older than it. Recording those made kill-reopen.test.ts fail once on main: unrelated processes
// that never belonged to the engine were reported as survivors of its kill.
import { describe, expect, it } from "vitest";
import { descendants, type ProcInfo, survivors } from "./engine-process.ts";

const p = (pid: number, ppid: number, created: number, name = "node.exe"): ProcInfo => ({
  pid,
  ppid,
  name,
  created: String(134_000_000_000_000_000n + BigInt(created)),
  commandLine: `${name} ${pid}`,
});
const table = (...ps: ProcInfo[]) => new Map(ps.map((x) => [x.pid, x]));

describe("descendants", () => {
  it("ignores older processes whose dead parent's PID the engine now has", () => {
    const engine = p(100, 1, 50);
    const t = table(
      engine,
      p(200, 100, 10, "LM Studio.exe"), // its parent was an earlier PID 100
      p(210, 200, 20, "LM Studio.exe"),
      p(300, 100, 60, "mythra-spawn.exe"),
      p(310, 300, 61),
      p(320, 310, 62, "cmd.exe"),
    );
    expect(descendants(100, t).map((x) => x.pid)).toEqual([300, 310, 320]);
  });

  it("applies the same check below the root, and is empty for a root that's gone", () => {
    const t = table(p(100, 1, 50), p(300, 100, 60), p(310, 300, 40), p(320, 300, 70));
    expect(descendants(100, t).map((x) => x.pid)).toEqual([300, 320]);
    expect(descendants(999, t)).toEqual([]);
  });
});

describe("survivors", () => {
  it("counts a PID only with the creation time that was recorded", () => {
    const recorded = [p(300, 100, 60), p(310, 300, 61)];
    const now = table(p(300, 100, 60), p(310, 4, 900, "unrelated.exe"));
    expect(survivors(recorded, now).map((x) => x.pid)).toEqual([300]);
  });
});

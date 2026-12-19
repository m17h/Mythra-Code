// A recorded PID counts as alive only while it is still the same process (I-E6): checked against
// the real OS query, since its date and path formats are what a reused PID would slip through.
import { describe, expect, it } from "vitest";
import { describeProcess, matches } from "./exec-port.ts";

describe("ExecPort process check", () => {
  it("knows this process, and not a record of the same PID with another start time", async () => {
    const seen = await describeProcess(process.pid);
    expect(seen).not.toBeNull();
    const startTime = new Date(performance.timeOrigin).toISOString();
    const self = { pid: process.pid, startTime, exePath: process.execPath };
    expect(matches(seen as NonNullable<typeof seen>, self)).toBe(true);
    const reused = {
      ...self,
      startTime: new Date(performance.timeOrigin - 3_600_000).toISOString(),
    };
    expect(matches(seen as NonNullable<typeof seen>, reused)).toBe(false);
    expect(await describeProcess(0)).toBeNull();
  });
});

// A stdin write Cursor never takes leaves the stream unusable: the process is retired with that
// cause instead of the turn waiting forever.
// quirk: CURSOR-023
import {
  AsyncQueue,
  type ExitInfo,
  isProviderError,
  type ProcessLauncher,
  ProviderError,
  type ProviderProcess,
} from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { AcpProcess } from "./process.ts";

/** A child that stopped reading its input: every write times out, and only a kill ends it. */
function stuck(): { launcher: ProcessLauncher; kills: () => number } {
  const lines = new AsyncQueue<string>();
  let exit: (info: ExitInfo) => void = () => {};
  const exited = new Promise<ExitInfo>((r) => {
    exit = r;
  });
  let gone = false;
  let kills = 0;
  const proc: ProviderProcess = {
    pid: undefined,
    contained: false,
    lines,
    exited,
    hasExited: () => gone,
    write: () => Promise.reject(new ProviderError("writeTimeout", "stdin write not taken")),
    endInput: () => {},
    stderrTail: () => "",
    kill: () => {
      kills++;
      gone = true;
      lines.close();
      exit({ code: null, signal: "SIGTERM" });
    },
  };
  return { launcher: { contained: false, spawn: () => proc }, kills: () => kills };
}

describe("a write Cursor doesn't take", () => {
  it("fails the request, kills the process and reports why it ended", async () => {
    const { launcher, kills } = stuck();
    const p = new AcpProcess({ command: "cursor", args: [], cwd: ".", env: {}, launcher });
    const causes: (string | null)[] = [];
    p.sink = {
      onFrame: () => {},
      onStderr: () => {},
      onExit: (_i, _t, cause) => causes.push(cause),
    };
    const sent = p.rpc.request("session/prompt", { sessionId: "s", prompt: [] });
    await expect(sent).rejects.toSatisfy((e) => isProviderError(e, "writeTimeout"));
    await p.exited;
    expect(kills()).toBe(1);
    expect(causes).toEqual(["Cursor stopped reading its input (stdin write not taken)"]);
    expect(p.alive).toBe(false);
  });
});

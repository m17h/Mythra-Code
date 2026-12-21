// What Claude Code asks in each permission mode, as recorded on the real CLI with nothing between
// the mode and the calls: the `env` cases of permissions-on-key.json (the key in the environment and
// no scrub), which is what each mode means on a sign-in. The fake CLI replays the asks of the mode in
// effect, each a tool call that waits on the permission callback. The calls a mode lets through never
// reach Mythra, so they aren't replayed.
// quirk: CLAUDE-077
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RawFrame } from "@mythra/provider-kit";
import { canUseTool, permissionAnswer, say, toolResult, toolUse } from "./scenarios.ts";

const FIXTURE = new URL("../../fixtures/claude/permissions-on-key.json", import.meta.url);

export interface RecordedAsk {
  tool: string;
  /** The command, or the path, with `<cwd>` and `<outside>` standing for the two folders. */
  input: string;
  agent: "main" | "foreground" | "background";
}

interface RecordedCase {
  mode: string;
  key: string;
  asks: RecordedAsk[];
}

/** The calls Claude Code sent to the permission callback in `mode`, in order. */
export function recordedAsks(mode: string): RecordedAsk[] {
  const fx = JSON.parse(readFileSync(FIXTURE, "utf8")) as { cases: RecordedCase[] };
  const ref = fx.cases.find((c) => c.key === "env" && c.mode === mode);
  if (!ref) throw new Error(`permissions-on-key.json has no case for ${mode}`);
  return ref.asks.map(({ tool, input, agent }) => ({ tool, input, agent }));
}

/** The recorded asks of `mode` in the working folder `cwd`, then a line naming the mode. */
export function modeAskFrames(mode: string, cwd: string): RawFrame[] {
  const at = (p: string) =>
    p.replace("<cwd>", cwd).replace("<outside>", join(dirname(cwd), "outside"));
  const inputOf = (a: RecordedAsk) => {
    if (a.tool === "Bash") return { command: at(a.input) };
    return a.tool.startsWith("mcp__") ? {} : { file_path: at(a.input) };
  };
  return [
    ...recordedAsks(mode).flatMap((a, i) => {
      const id = `toolu_ask${i}`;
      const input = inputOf(a);
      return [
        toolUse(id, a.tool, input),
        canUseTool(id, a.tool, input),
        permissionAnswer(id),
        toolResult(id, "ok"),
      ];
    }),
    ...say("msg_mode", `Ran in ${mode}.`),
  ];
}

// CLAUDE-072: a command's output reaches Mythra only in its tool result. Through the real Agent SDK
// and the fake CLI (a subprocess playing the `commandOutput` scenario in the CLI's wire shapes), each
// Bash call's result text becomes one `tool.updated` output before the tool completes; a tool that
// isn't a command (Read) gets none.
import { TurnReader, turnStreamProblems } from "@mythra/provider-kit";
import { expect, it } from "vitest";
import { fakeClaudeAdapter, fakeOpenOptions } from "./fake/harness.ts";
import { COMMAND_OUTPUT } from "./fake/scenarios.ts";

it("streams each command's result text as its output (CLAUDE-072)", async () => {
  const session = await fakeClaudeAdapter().open(fakeOpenOptions("scenario:commandOutput"));
  try {
    const r = new TurnReader(session.send({ text: "Run the tests and the linter." }));
    const events = await r.finish(10_000);
    expect(turnStreamProblems(events)).toEqual([]);
    const tools = events.filter((e) => e.type.startsWith("tool."));
    expect(tools.map((e) => [e.type, "itemId" in e ? e.itemId : ""])).toEqual([
      ["tool.started", "toolu_test"],
      ["tool.updated", "toolu_test"],
      ["tool.completed", "toolu_test"],
      ["tool.started", "toolu_lint"],
      ["tool.updated", "toolu_lint"],
      ["tool.completed", "toolu_lint"],
      ["tool.started", "toolu_read"],
      ["tool.completed", "toolu_read"],
    ]);
    const outputs = tools.flatMap((e) => (e.type === "tool.updated" ? [e.output] : []));
    expect(outputs).toEqual([COMMAND_OUTPUT.test, `Exit code 1\n${COMMAND_OUTPUT.lint}`]);
    expect(tools.find((e) => e.type === "tool.started")).toMatchObject({
      tool: "command",
      command: { cmd: "npm test" },
    });
  } finally {
    await session.close();
  }
}, 20_000);

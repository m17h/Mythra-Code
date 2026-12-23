import { createProcessLauncher, type NormalizedEvent } from "@mythra/provider-kit";
import { expect, it } from "vitest";
import { ClaudeSession } from "./session.ts";

it("answers both when Claude asks twice about one tool call", async () => {
  const session = new ClaudeSession({
    launcher: createProcessLauncher(),
    auto: () => null,
    recorder: null,
    onSessionEvent: () => {},
    closeGraceMs: 0,
  });
  const events = session.send({ text: "go" })[Symbol.asyncIterator]();
  const ask = (command: string) =>
    session.canUseTool("Bash", { command }, {
      toolUseID: "tool-1",
      signal: new AbortController().signal,
    } as Parameters<typeof session.canUseTool>[2]);
  const answers = [ask("one"), ask("two")];
  for (let open = 2; open > 0; ) {
    const e = (await events.next()).value as NormalizedEvent;
    if (e.type !== "request.opened") continue;
    await session.respond(e.requestId, { kind: "approval", optionId: e.options[0]?.id ?? "" });
    open--;
  }
  expect((await Promise.all(answers)).map((a) => a?.behavior)).toEqual(["allow", "allow"]);
  await session.close();
});

// Agent command output reaches an output buffer linked from its row (M2.8's open item). The Codex
// case plays the tool events the real parser makes from the recorded `approval.jsonl` (many small
// `outputDelta` chunks); the Claude case plays the one whole chunk CLAUDE-072 produces, which
// `provider-claude/src/command-output.test.ts` proves through the real SDK.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Item, OutputInfo, ThreadSnapshot } from "@mythra/protocol";
import { CodexParser } from "@mythra/provider-codex";
import {
  type FakeStep,
  type FakeTurn,
  type NormalizedEvent,
  readFixture,
  replayFixture,
} from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

const CODEX_FIXTURE = fileURLToPath(
  new URL("../../../../packages/provider-codex/fixtures/codex/approval.jsonl", import.meta.url),
);

let h: FeatureHarness;
afterEach(async () => {
  await h?.close();
});

/** The tool events of a provider stream, replayed by the fake provider. */
function toolTurn(events: NormalizedEvent[]): FakeTurn {
  const steps: FakeStep[] = [];
  for (const e of events) {
    if (e.type === "tool.started") {
      steps.push({
        op: "toolStart",
        id: e.itemId,
        kind: e.tool,
        title: e.title,
        ...(e.command ? { cmd: e.command.cmd } : {}),
      });
    } else if (e.type === "tool.updated" && e.output) {
      steps.push({ op: "toolOutput", id: e.itemId, output: e.output });
    } else if (e.type === "tool.completed") {
      steps.push({
        op: "toolEnd",
        id: e.itemId,
        status: e.status,
        ...(e.exitCode === undefined ? {} : { exitCode: e.exitCode }),
      });
    }
  }
  steps.push({ op: "end", status: "completed" });
  return { steps };
}

type Snap = { output: OutputInfo; tail: string };
type Tool = Extract<Item, { type: "tool" }>;

/** Runs one turn and returns its tool rows once their outputs ended. */
async function runTurn(provider: "codex" | "claude"): Promise<Tool[]> {
  const projectId = await h.project();
  const { threadId } = await h.thread(projectId, provider, "go");
  const snap = await until(async () => {
    const s = (await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
    return s.turns.some((t) => t.status === "completed") ? s : null;
  });
  return snap.items.filter((i): i is Tool => i.type === "tool");
}

async function endedOutput(outputId: string): Promise<Snap> {
  return until(async () => {
    const s = (await h.engine.snapshot("output", { outputId })).snapshot as Snap;
    return s.output.ended ? s : null;
  });
}

it("streams a Codex command's recorded output deltas into its row's output", async () => {
  const events = replayFixture(readFixture(CODEX_FIXTURE), new CodexParser());
  const expected = events.map((e) => (e.type === "tool.updated" ? (e.output ?? "") : "")).join("");
  expect(expected).toContain("hello.txt");
  h = await FeatureHarness.start({ codex: { turns: [toolTurn(events)] } });

  const [tool] = await runTurn("codex");
  expect(tool).toMatchObject({ tool: "command", status: "done" });
  const outputId = tool?.outputId as string;
  expect(outputId).toBeTruthy();
  const snap = await endedOutput(outputId);
  expect(snap.tail).toBe(expected);
  expect(snap.output).toMatchObject({ source: { kind: "tool", id: tool?.id }, retainedFrom: 0 });
  // Every byte is in the spill file too, so `output.read` serves it after the tool ended.
  expect(existsSync(join(h.dataDir, "outputs", outputId, "tool.log"))).toBe(true);
  const read = await h.query<{ data: string; eof: boolean }>("output.read", {
    outputId,
    offset: 0,
    length: 1024 * 1024,
  });
  expect(read).toEqual({ data: expected, offset: 0, eof: true });
});

it("links a Claude command's whole result as its output, and nothing for a silent tool", async () => {
  const text = "> vitest run\n\n ✓ adds numbers (2 ms)\n\nTests  1 passed (1)\n";
  const turn: FakeTurn = {
    steps: [
      { op: "toolStart", id: "toolu_test", kind: "command", title: "Run the tests", cmd: "npm t" },
      { op: "toolOutput", id: "toolu_test", output: text },
      { op: "toolEnd", id: "toolu_test", status: "done" },
      { op: "toolStart", id: "toolu_read", kind: "read", title: "Read a.txt", paths: ["a.txt"] },
      { op: "toolEnd", id: "toolu_read", status: "done" },
      { op: "end", status: "completed" },
    ],
  };
  h = await FeatureHarness.start({ claude: { turns: [turn] } });

  const [command, read] = await runTurn("claude");
  expect((await endedOutput(command?.outputId as string)).tail).toBe(text);
  expect(read?.outputId).toBeUndefined();
});

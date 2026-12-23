// Exactly-once fixture, Codex half (PLAN.md §3, M3.6): the adapter against the fake app-server,
// which logs every method it receives. The engine's blocks (Relay's injected layer, the skills
// index, Mythra's tool instructions, the sub-agent guidance) travel once per session, as
// `developerInstructions` on `thread/start` or `thread/resume`, and never in a turn: no per-turn
// re-injection (CODEX-020), and no AGENTS.md the user's Codex reads itself (CODEX-041).
import { existsSync, readFileSync } from "node:fs";
import type { ProviderSession } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { delta, FakeCodex, fakeOpenOptions, message, started } from "./testing/fake-script.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

const BLOCKS = [
  "MARK-RELAY: the user's global file Relay keeps elsewhere.",
  "## Skills\nThese skills are available.\n- MARK-SKILL: Does it. (C:\\skills\\x)",
  "## Mythra tools\nMARK-TOOLS",
  "## Sub-agent guidance\nMARK-GUIDANCE",
];
const MARKERS = ["MARK-RELAY", "MARK-SKILL", "MARK-TOOLS", "MARK-GUIDANCE"];

const turn = (id: string) => ({
  id,
  steps: [started(id), delta(id, `m-${id}`, "ok"), message(id, `m-${id}`, "ok")],
});

async function run(s: ProviderSession, text: string): Promise<void> {
  for await (const _ of s.send({ text })) {
    // drain to turn.ended
  }
}

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("Codex gets the engine's instructions exactly once per session", () => {
  // quirk: CODEX-020, CODEX-041, CODEX-055
  it("on thread/start and on a resume in a new process, never per turn (CODEX-020, CODEX-041)", async () => {
    const log = fake.path("once.log");
    const script = { turns: [turn("u1"), turn("u2")], resumeTurns: [turn("u3")], logPath: log };
    const o = fakeOpenOptions({ instructions: BLOCKS });

    const first = await fake.adapter(script).open(o);
    const id = first.init.sessionId;
    try {
      await run(first, "Remember 7.");
      await run(first, "And 8.");
    } finally {
      await first.close();
    }
    // A reopen: a new adapter, so a new app-server process resumes the thread.
    const again = await fake.adapter(script).resume(id, o);
    try {
      await run(again, "What was it?");
    } finally {
      await again.close();
    }

    const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    const calls = lines.map((l) => {
      const at = l.indexOf(" ");
      return { method: l.slice(0, at), body: l.slice(at + 1) };
    });
    const opens = calls.filter((c) => c.method === "thread/start" || c.method === "thread/resume");
    expect(opens.map((c) => c.method)).toEqual(["thread/start", "thread/resume"]);
    for (const c of opens) {
      const params = JSON.parse(c.body) as { developerInstructions?: string };
      for (const m of MARKERS) expect(count(params.developerInstructions ?? "", m)).toBe(1);
      // Once: the instructions aren't also in the per-thread config.
      expect(count(c.body, "MARK-RELAY")).toBe(1);
    }
    // The rest of what makes the prompt is the same too, so its cache still counts on a resume.
    const [started, { threadId, excludeTurns: _, ...resumed }] = opens.map((c) =>
      JSON.parse(c.body),
    ) as [object, Record<string, unknown>];
    expect(threadId).toBe(id);
    expect(resumed).toEqual(started);
    const turns = calls.filter((c) => c.method === "turn/start");
    expect(turns).toHaveLength(3);
    for (const t of turns) expect(t.body).not.toContain("MARK-");
    // Nothing else the adapter sent carries them.
    const rest = calls.filter((c) => !opens.includes(c));
    for (const c of rest) expect(c.body).not.toContain("MARK-");
  }, 30_000);
});

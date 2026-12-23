// Exactly-once fixture, Claude half (PLAN.md §3, M3.6): the real Agent SDK and adapter against the
// fake CLI, which logs its argv and every stdin line. The engine's blocks (Relay's injected layer,
// the skills index, Mythra's tool instructions, the sub-agent guidance) reach each process once, in
// its initialize request, never on argv and never in a user message; a resumed process gets the
// same set once more, not the old set plus the new (`snapshot: false`).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderSession } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { fakeClaudeAdapter, fakeLauncher, fakeOpenOptions, fakeSpec } from "./fake/harness.ts";

const dir = mkdtempSync(join(tmpdir(), "mythra-claude-once-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const BLOCKS = [
  "MARK-RELAY: the user's global file Relay keeps elsewhere.",
  "## Skills\nThese skills are available.\n- MARK-SKILL: Does it. (C:\\skills\\x)",
  "## Mythra tools\nMARK-TOOLS",
  "## Sub-agent guidance\nMARK-GUIDANCE",
];

function options(spec: string, log: string) {
  const inner = fakeLauncher(spec);
  const o = fakeOpenOptions(spec);
  return {
    ...o,
    instructions: BLOCKS,
    launcher: {
      contained: false,
      spawn: (s: Parameters<typeof inner.spawn>[0]) =>
        inner.spawn({ ...s, env: { ...s.env, MYTHRA_CLAUDE_FAKE_LOG: log } }),
    },
  };
}

async function turn(s: ProviderSession, text: string): Promise<void> {
  for await (const _ of s.send({ text })) {
    // drain to turn.ended
  }
}

/** Per process: its argv line, its initialize request, and the user messages it got. */
function wire(log: string) {
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  const argv = lines.filter((l) => l.startsWith("argv "));
  const frames = lines.filter((l) => l.startsWith("in ")).map((l) => JSON.parse(l.slice(3)));
  const inits = frames.filter(
    (f) => f.type === "control_request" && f.request?.subtype === "initialize",
  );
  const users = frames.filter((f) => f.type === "user");
  return { argv, inits, users };
}

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("Claude gets the engine's instructions exactly once per session", () => {
  // quirk: CLAUDE-040
  it("on open and on resume, in the initialize request only (CLAUDE-040)", async () => {
    const log = join(dir, "wire.log");
    const adapter = fakeClaudeAdapter();
    const first = await adapter.open(options(fakeSpec("resume"), log));
    const id = first.init.sessionId;
    try {
      await turn(first, "Remember 7.");
    } finally {
      await first.close();
    }
    const again = await adapter.resume(id, options(fakeSpec("resume"), log));
    try {
      await turn(again, "What was it?");
    } finally {
      await again.close();
    }

    const w = wire(log);
    expect(w.argv).toHaveLength(2);
    expect(w.argv[1]).toContain("--resume");
    // One initialize per process, each carrying every block once.
    expect(w.inits).toHaveLength(2);
    for (const init of w.inits) {
      const append = String(init.request.appendSystemPrompt ?? "");
      for (const marker of ["MARK-RELAY", "MARK-SKILL", "MARK-TOOLS", "MARK-GUIDANCE"]) {
        expect(count(append, marker)).toBe(1);
      }
    }
    // The rest of what makes the prompt is the same too, so its cache still counts on a resume.
    const launch = (line = "") =>
      (JSON.parse(line.slice("argv ".length)) as string[]).filter(
        (a, i, all) =>
          !/^--(session-id|resume)/.test(a) && !/^--(session-id|resume)$/.test(all[i - 1] ?? ""),
      );
    expect(launch(w.argv[1])).toEqual(launch(w.argv[0]));
    expect(w.inits[1].request).toEqual(w.inits[0].request);
    // Never on argv, never repeated in a turn's message.
    for (const a of w.argv) expect(a).not.toContain("MARK-");
    expect(w.users).toHaveLength(2);
    for (const u of w.users) expect(JSON.stringify(u)).not.toContain("MARK-");
  }, 30_000);
});

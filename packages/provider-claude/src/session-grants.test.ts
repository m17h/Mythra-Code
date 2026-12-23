// What "Allow for this session" gives is kept and given back exactly (CLAUDE-093), against what the
// installed Claude Code offered and took (session-grants.json, live/record-session-grants.ts).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TurnReader } from "@mythra/provider-kit";
import { afterAll, expect, it } from "vitest";
import {
  FIXTURE_DIR,
  fakeClaudeAdapter,
  fakeLauncher,
  fakeOpenOptions,
  fakeSpec,
} from "./fake/harness.ts";
import { grantsOf } from "./session-grants.ts";

const dir = mkdtempSync(join(tmpdir(), "mythra-claude-grants-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Ask {
  tool: string;
  input: string;
  suggestions: unknown[];
}
const recorded = JSON.parse(readFileSync(join(FIXTURE_DIR, "session-grants.json"), "utf8")) as {
  allowed: Ask[];
  resumed: Omit<Ask, "suggestions">[];
  restored: { settings: object; mode: string; asks: Omit<Ask, "suggestions">[] };
};
const grantsFor = (suggestions: unknown[]) =>
  grantsOf({
    subtype: "can_use_tool",
    tool_name: "Bash",
    input: {},
    permission_suggestions: suggestions,
  });

/** The control requests a process got after its start, before its first message. */
function controls(log: string) {
  const frames = readFileSync(log, "utf8")
    .split("\n")
    .flatMap((l) => (l.startsWith("in ") ? [JSON.parse(l.slice(3))] : []));
  const first = frames.findIndex((f) => f.type === "user");
  return frames
    .slice(0, first < 0 ? undefined : first)
    .flatMap((f) => (f.type === "control_request" ? [f.request] : []))
    .filter((r) => r.subtype !== "initialize");
}

function options(spec: string, log: string) {
  const inner = fakeLauncher(spec);
  return {
    ...fakeOpenOptions(spec),
    launcher: {
      contained: false,
      spawn: (s: Parameters<typeof inner.spawn>[0]) =>
        inner.spawn({ ...s, env: { ...s.env, MYTHRA_CLAUDE_FAKE_LOG: log } }),
    },
  };
}

// quirk: CLAUDE-093
it("gives a resumed session the rules, folders and mode the user allowed", async () => {
  const sessionGrants = [...new Set(recorded.allowed.flatMap((a) => grantsFor(a.suggestions)))];
  const log = join(dir, "restored.log");
  const id = "0b7c7f3e-6d0e-4c43-9a51-6f1f0d2a9c11";
  const o = options(fakeSpec("resume"), log);
  await (await fakeClaudeAdapter().resume(id, { ...o, sessionGrants })).close();
  expect(controls(log)).toEqual([
    { subtype: "apply_flag_settings", settings: recorded.restored.settings },
    { subtype: "set_permission_mode", mode: recorded.restored.mode },
  ]);
  // Given exactly these, the real one asked only what its own check of `.git` asks.
  expect(recorded.resumed).toHaveLength(11);
  expect(recorded.restored.asks).toEqual([{ tool: "Bash", input: "touch .git/spike" }]);
});

it("keeps nothing that would cover more than the user allowed", () => {
  const rule = (toolName: string, ruleContent: string, behavior = "allow") => ({
    type: "addRules",
    rules: [{ toolName, ruleContent }],
    behavior,
  });
  // In settings an empty or bare `*` rule is the whole tool; the rest isn't an allowance at all.
  const odd = [
    rule("Bash", ""),
    rule("Bash", "*"),
    rule("Bash", ":*"),
    rule("Bash", "rm *", "deny"),
    { type: "setMode", mode: "bypassPermissions" },
    { type: "removeRules", rules: [], behavior: "allow" },
  ];
  expect(grantsFor(odd)).toEqual([]);
});

it("keeps what is allowed for the session, not what is allowed once", async () => {
  for (const [optionId, grants] of [
    ["allow", []],
    ["allowSession", ["mode:acceptEdits"]],
  ] as const) {
    const s = await fakeClaudeAdapter().open(fakeOpenOptions(fakeSpec("approval")));
    const r = new TurnReader(s.send({ text: "Write it." }));
    const q = await r.waitFor("request.opened", 5_000);
    await s.respond(q.requestId, { kind: "approval", optionId });
    await r.finish(5_000);
    expect(s.sessionGrants).toEqual(grants);
    await s.close();
  }
});

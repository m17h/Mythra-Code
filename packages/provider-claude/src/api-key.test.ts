// API-key billing for Claude (M3.32, decisions/0011): the real Agent SDK and adapter against the fake
// CLI, which reports the key's account when a key reaches it (CLAUDE-076), prints the key to a
// command unless it runs scrubbed (CLAUDE-077), and logs its argv, stdin and key variables. The key
// reaches Claude Code only as ANTHROPIC_API_KEY, only on API-key billing, and never from the
// environment Mythra inherited; a missing key or another payer is refused before anything is sent.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DetectContext,
  type NormalizedEvent,
  type OpenOptions,
  type ProcessLauncher,
  ProviderError,
} from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { withClaudeEnv } from "./env.ts";
import { fakeClaudeAdapter, fakeLauncher, fakeOpenOptions } from "./fake/harness.ts";
import { autoDecision } from "./permissions.ts";

const KEY = "mythra-test-saved-key-0123456789";
const AMBIENT = "mythra-test-ambient-key-9876543210";

const dir = mkdtempSync(join(tmpdir(), "mythra-claude-key-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

/** A launcher that runs the fake CLI, with the wire log, and whatever env change a test makes. */
function launcher(scenario: string, log: string, edit = (e: Record<string, string>) => e) {
  const inner = fakeLauncher(`scenario:${scenario}`);
  const l: ProcessLauncher = {
    contained: false,
    spawn: (s) => inner.spawn({ ...s, env: { ...edit(s.env), MYTHRA_CLAUDE_FAKE_LOG: log } }),
  };
  return l;
}

/** Per process: its argv, the key variables it saw, and every stdin line. */
function wire(log: string) {
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return {
    argv: lines.filter((l) => l.startsWith("argv ")),
    env: lines
      .filter((l) => l.startsWith("env "))
      .map((l) => JSON.parse(l.slice(4)) as Record<string, string | null>),
    stdin: lines.filter((l) => l.startsWith("in ")),
  };
}

function setup(o: { key?: string | null; status?: number; scenario?: string } = {}) {
  const log = join(dir, `wire-${n++}.log`);
  const checks: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string, init: { headers: Record<string, string> }) => {
    checks.push({ url, headers: init.headers });
    return new Response("{}", { status: o.status ?? 200 });
  }) as unknown as typeof globalThis.fetch;
  const key = o.key === undefined ? KEY : o.key;
  const adapter = fakeClaudeAdapter({ apiKey: async () => key, fetch });
  const scenario = o.scenario ?? "stream";
  const ctx = (billing: "subscription" | "apiKey") =>
    ({
      env: { ...process.env, ANTHROPIC_API_KEY: AMBIENT },
      platform: process.platform,
      homeDir: dir,
      launcher: launcher(scenario, log),
      billing,
    }) satisfies DetectContext;
  const open = (
    billing: "subscription" | "apiKey",
    mode = "default",
    edit?: (e: Record<string, string>) => Record<string, string>,
  ): OpenOptions => {
    const base = fakeOpenOptions(`scenario:${scenario}`, mode);
    // As if the engine's env had let an ambient key through: it must never be used.
    return {
      ...base,
      env: { ...base.env, ANTHROPIC_API_KEY: AMBIENT },
      launcher: launcher(scenario, log, edit),
      billing,
    };
  };
  return { adapter, ctx, open, log, checks };
}

async function drain(events: AsyncIterable<NormalizedEvent>): Promise<NormalizedEvent[]> {
  const out: NormalizedEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

const keyVars = (env: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(env).filter(([k]) =>
      /^(ANTHROPIC_API_KEY|CLAUDE_CODE_SUBPROCESS_ENV_SCRUB)$/i.test(k),
    ),
  );

describe("Claude on the user's API key", () => {
  it("never passes on a key from the environment, and the saved one only on API-key billing (CLAUDE-001)", () => {
    const base = {
      Path: "C:\\Windows",
      anthropic_api_key: AMBIENT,
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
    };
    expect(keyVars(withClaudeEnv(base, { billing: "subscription", platform: "win32" }))).toEqual(
      {},
    );
    // API key chosen but none saved: the ambient one survived here before M3.32.
    expect(keyVars(withClaudeEnv(base, { billing: "apiKey", platform: "win32" }))).toEqual({});
    const keyed = withClaudeEnv(base, { billing: "apiKey", platform: "win32", apiKey: KEY });
    expect(keyVars(keyed)).toEqual({
      ANTHROPIC_API_KEY: KEY,
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
    });
  });

  it("bills the sign-in on the sign-in, though a key is saved and one is in the environment", async () => {
    const t = setup();
    const found = await t.adapter.detect(t.ctx("subscription"));
    expect(found).toMatchObject({
      status: "ready",
      auth: { billing: "subscription" },
      billingOptions: { selected: "subscription", signInLabel: "Your Claude sign-in" },
      apiKey: { label: "Anthropic API key", saved: true },
    });
    const s = await t.adapter.open(t.open("subscription"));
    try {
      expect(s.init.auth.billing).toBe("subscription");
    } finally {
      await s.close();
    }
    // Neither the probe nor the session got a key, and the key wasn't checked.
    expect(wire(t.log).env).toEqual([
      { ANTHROPIC_API_KEY: null, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: null },
      { ANTHROPIC_API_KEY: null, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: null },
    ]);
    expect(t.checks).toEqual([]);
  }, 30_000);

  it("needs a key on API-key billing and never falls back to the sign-in or the environment", async () => {
    const t = setup({ key: null });
    expect(await t.adapter.detect(t.ctx("apiKey"))).toMatchObject({
      status: "needsSetup",
      auth: { billing: "apiKey" },
      billingOptions: { selected: "apiKey" },
      apiKey: { saved: false },
    });
    const refused = await t.adapter.open(t.open("apiKey")).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ProviderError);
    expect((refused as ProviderError).code).toBe("signedOut");
    expect((refused as ProviderError).message).toMatch(/No Anthropic API key is saved/);
    // Nothing started: no probe, no session.
    expect(wire(t.log).argv).toEqual([]);
  }, 30_000);

  it("refuses before the prompt when Claude Code would bill the sign-in instead of the key", async () => {
    const t = setup();
    // Something between Mythra and the CLI dropped the key: the stored sign-in would pay.
    const drop = (e: Record<string, string>) => {
      const { ANTHROPIC_API_KEY: _, ...rest } = e;
      return rest;
    };
    const refused = await t.adapter
      .open(t.open("apiKey", "default", drop))
      .catch((e: unknown) => e);
    expect((refused as ProviderError).code).toBe("billingAmbiguous");
    expect((refused as ProviderError).message).toMatch(/would bill your Claude sign-in/);
    const w = wire(t.log);
    expect(w.argv).toHaveLength(1);
    expect(w.stdin.some((l) => l.includes('"type":"user"'))).toBe(false);
  }, 30_000);

  it("shows a key Anthropic refuses as rejected, without the key", async () => {
    const t = setup({ status: 401 });
    const found = await t.adapter.detect(t.ctx("apiKey"));
    expect(found).toMatchObject({
      status: "error",
      apiKey: { saved: true, rejected: true },
      billingOptions: { selected: "apiKey" },
    });
    expect(found.error).toMatch(/didn't accept the saved key \(HTTP 401\)/);
    expect(JSON.stringify(found)).not.toContain(KEY);
    // The key travels in its header only.
    expect(t.checks).toHaveLength(1);
    expect(t.checks[0]?.url).not.toContain(KEY);
    expect(t.checks[0]?.headers["x-api-key"]).toBe(KEY);
  }, 30_000);

  it("keeps the key out of argv, stdin, events, frames and reports, and away from the agent's commands", async () => {
    const t = setup({ scenario: "echoKey" });
    const found = await t.adapter.detect(t.ctx("apiKey"));
    expect(found).toMatchObject({ status: "ready", auth: { billing: "apiKey" } });
    const frames: unknown[] = [];
    const recorder = {
      path: "",
      record: (_: string, d: unknown) => frames.push(d),
      close: async () => {},
    };
    const s = await t.adapter.open({ ...t.open("apiKey", "bypassPermissions"), recorder });
    let events: NormalizedEvent[];
    try {
      events = await drain(s.send({ text: "print the key" }));
      expect(s.init.auth).toEqual(found.auth);
    } finally {
      await s.close();
    }
    const output = events.filter((e) => e.type === "tool.updated");
    expect(JSON.stringify(output)).toContain("KEY=[]");
    expect(events.at(-1)).toMatchObject({ type: "turn.ended", status: "completed" });
    const w = wire(t.log);
    // It reached the probe and the session as ANTHROPIC_API_KEY, scrubbed from their commands...
    expect(w.env).toEqual([
      { ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" },
      { ANTHROPIC_API_KEY: KEY, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" },
    ]);
    // ...and nowhere else: not argv, stdin, events, the recorded frames or what detection reports.
    for (const text of [...w.argv, ...w.stdin, JSON.stringify(events), JSON.stringify(frames)]) {
      expect(text).not.toContain(KEY);
    }
    expect(JSON.stringify([found, s.init])).not.toContain(KEY);
    expect(JSON.stringify(found)).not.toContain(AMBIENT);
  }, 30_000);
});

describe("Edit files while Claude Code runs scrubbed (CLAUDE-077)", () => {
  const cwd = join(dir, "project");
  const at = (file_path: string) => ({ input: { file_path }, cwd });
  it("allows edits inside the folder and asks for the rest", () => {
    expect(autoDecision("acceptEdits", "Write", at("src/a.ts"))).toEqual({ behavior: "allow" });
    expect(autoDecision("acceptEdits", "Edit", at(join(cwd, "b.ts")))).toEqual({
      behavior: "allow",
    });
    for (const p of [
      "../outside.ts",
      join(dir, "elsewhere.ts"),
      ".git/config",
      ".claude/settings.json",
    ]) {
      expect(autoDecision("acceptEdits", "Write", at(p))).toBeNull();
    }
    expect(autoDecision("acceptEdits", "Bash", { input: { command: "rm -rf ." }, cwd })).toBeNull();
    expect(autoDecision("default", "Write", at("src/a.ts"))).toBeNull();
    // Not scrubbed, the CLI's own acceptEdits decides; Mythra adds nothing.
    expect(autoDecision("acceptEdits", "Write")).toBeNull();
  });
});

// The usage history's log reading (decisions/0012) against scrubbed fixtures modelled on the real
// formats: each request counted once however often it's logged (CLAUDE-078, CODEX-065), and a log
// read in pieces adds up to the same as one read whole.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { UsageEvent } from "./events.ts";
import { LineSplitter } from "./lines.ts";
import { type FileCursor, scanFile } from "./scan-file.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);
let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});
const temp = () => {
  dir ??= mkdtempSync(join(tmpdir(), "mythra-history-"));
  return dir;
};

/** Events as the store keeps them: one per id, the larger of each count. */
function merged(...lists: UsageEvent[][]): Map<number, UsageEvent> {
  const out = new Map<number, UsageEvent>();
  for (const e of lists.flat()) {
    const seen = out.get(e.id);
    out.set(
      e.id,
      seen
        ? {
            ...seen,
            at: Math.min(seen.at, e.at),
            input: Math.max(seen.input, e.input),
            output: Math.max(seen.output, e.output),
            cacheRead: Math.max(seen.cacheRead, e.cacheRead),
            cacheWrite: Math.max(seen.cacheWrite, e.cacheWrite),
            cacheWriteLong: Math.max(seen.cacheWriteLong, e.cacheWriteLong),
            reasoning: Math.max(seen.reasoning, e.reasoning),
          }
        : e,
    );
  }
  return out;
}

const sum = (events: Iterable<UsageEvent>, k: keyof UsageEvent) =>
  [...events].reduce((n, e) => n + (e[k] as number), 0);

describe("Claude Code session logs (CLAUDE-078)", () => {
  it("counts a request once across its content blocks and a resumed session's copy", async () => {
    const first = await scanFile(fixture("claude-session.jsonl"), "claude-code", null);
    // A, B and the sub-agent's C; the synthetic message, the user's quoted text and cost-state don't count.
    expect(first.events).toHaveLength(3);
    const a = first.events.find((e) => e.output === 480);
    // The first copy was logged before the output finished: the larger count is kept.
    expect(a).toMatchObject({
      provider: "claude",
      model: "claude-opus-5-5",
      input: 6,
      cacheRead: 15000,
      cacheWrite: 0,
      cacheWriteLong: 2000,
      reasoning: 300,
      folder: "C:\\work\\sample-app",
      at: Date.parse("2026-12-20T09:00:05.000Z"),
    });
    expect(first.events.find((e) => e.cacheWrite === 1200)?.cacheWriteLong).toBe(0);
    expect(first.events.find((e) => e.model === "claude-haiku-5-5")?.input).toBe(800);

    const resumed = await scanFile(fixture("claude-resumed.jsonl"), "claude-code", null);
    const all = merged(first.events, resumed.events);
    expect(all.size).toBe(4); // A is in both files, once in the store
    expect(sum(all.values(), "output")).toBe(480 + 220 + 90 + 150);
  });
});

describe("Codex rollouts (CODEX-065)", () => {
  it("counts each response record, cache reads taken out of input, token_count beside them ignored", async () => {
    const r = await scanFile(fixture("codex-records.jsonl"), "codex", null);
    expect(r.events).toHaveLength(2);
    expect(r.events[0]).toMatchObject({
      provider: "codex",
      model: "gpt-6.3-astra",
      input: 3000,
      cacheRead: 9000,
      output: 800,
      reasoning: 300,
      session: "019b2c3d-0000-7000-8000-00000000c0d1",
    });
    expect(sum(r.events, "input")).toBe(3000 + 3200);
  });

  it("names OpenRouter by the model provider and leaves local models out", async () => {
    const or = await scanFile(fixture("codex-openrouter.jsonl"), "codex", null);
    expect(or.events.map((e) => [e.provider, e.model, e.folder])).toEqual([
      ["openrouter", "anthropic/claude-opus-5.5", "/home/dev/scratch"],
    ]);
    expect((await scanFile(fixture("codex-lmstudio.jsonl"), "codex", null)).events).toEqual([]);
  });

  it("reads an older rollout's token_count once per new total, and not a fork's replay", async () => {
    const old = await scanFile(fixture("codex-token-count.jsonl"), "codex", null);
    // A null info and a total logged twice add nothing.
    expect(old.events.map((e) => [e.input, e.cacheRead, e.output])).toEqual([
      [2000, 3000, 200],
      [1000, 5000, 100],
    ]);
    const fork = await scanFile(fixture("codex-fork.jsonl"), "codex", null);
    // The parent's two requests, replayed before the fork's first turn, are the parent's file's.
    expect(fork.events.map((e) => [e.input, e.cacheRead, e.output, e.session])).toEqual([
      [1000, 6000, 300, "019a0b0c-0000-7000-8000-00000000c0d5"],
    ]);
  });

  it("reads a compressed archived rollout like the plain one", async () => {
    const path = join(temp(), "rollout.jsonl.zst");
    writeFileSync(path, zstdCompressSync(readFileSync(fixture("codex-records.jsonl"))));
    const z = await scanFile(path, "codex", null);
    const plain = await scanFile(fixture("codex-records.jsonl"), "codex", null);
    expect(z.events).toEqual(plain.events);
  });
});

describe("who paid, and whose sub-agent (M3.37)", () => {
  const PARENT = "019b2c3d-0000-7000-8000-00000000c0e1";
  const CHILD = "019b2c3d-0000-7000-8000-00000000c0e2";

  it("links a Codex sub-agent's rollout to the session that started it (CODEX-066)", async () => {
    const r = await scanFile(fixture("codex-subagent.jsonl"), "codex", null);
    expect(r.events.map((e) => [e.session, e.input, e.cacheRead, e.output])).toEqual([
      [CHILD, 2000, 4000, 300],
    ]);
    expect([...r.sessions]).toEqual([[CHILD, { root: PARENT }]]);
    // A thread at the top has no root, and its log doesn't say who paid.
    expect((await scanFile(fixture("codex-records.jsonl"), "codex", null)).sessions.size).toBe(0);
    // A rollout on Mythra's own key route was billed to the key (CODEX-062).
    const path = join(temp(), "rollout-key.jsonl");
    const records = readFileSync(fixture("codex-records.jsonl"), "utf8");
    writeFileSync(
      path,
      records.replace('"model_provider":"openai"', '"model_provider":"mythra-openai"'),
    );
    expect([...(await scanFile(path, "codex", null)).sessions]).toEqual([
      ["019b2c3d-0000-7000-8000-00000000c0d1", { billing: "apiKey" }],
    ]);
  });

  it("reads who paid from Claude Code's route lines, never from quoted text (CLAUDE-079)", async () => {
    const r = await scanFile(fixture("claude-key-session.jsonl"), "claude-code", null);
    expect(r.events.map((e) => [e.input, e.output])).toEqual([[9, 70]]);
    expect([...r.sessions]).toEqual([
      ["6f0c1a2e-0000-4000-8000-00000000c1b1", { billing: "apiKey" }],
    ]);
    // The sign-in says `login`; a helper's token (`token`, as an OAuth token is) says nothing.
    const route = (sessionId: string, credential: string) =>
      JSON.stringify({ type: "api-request-route", provider: "anthropic", credential, sessionId });
    const path = join(temp(), "routes.jsonl");
    writeFileSync(path, `${route("s-login", "login")}\n${route("s-token", "token")}\n`);
    expect([...(await scanFile(path, "claude-code", null)).sessions]).toEqual([
      ["s-login", { billing: "subscription" }],
    ]);
  });
});

describe("incremental scans", () => {
  const lines = readFileSync(fixture("claude-session.jsonl"), "utf8").split("\n").filter(Boolean);

  it("picks up appended lines without counting the earlier ones again", async () => {
    const path = join(temp(), "session.jsonl");
    writeFileSync(path, `${lines.slice(0, 4).join("\n")}\n`);
    const one = await scanFile(path, "claude-code", null);
    appendFileSync(path, `${lines.slice(4).join("\n")}\n`);
    const two = await scanFile(path, "claude-code", one.cursor);
    expect(two.restarted).toBe(false);
    // The second read starts after the first: only B and C are new.
    expect(two.events.map((e) => e.model).sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-5"]);
    const whole = await scanFile(fixture("claude-session.jsonl"), "claude-code", null);
    expect(merged(one.events, two.events)).toEqual(merged(whole.events));
  });

  it("leaves a half-written last line for the next scan, and skips a malformed one", async () => {
    const path = join(temp(), "session.jsonl");
    const c = lines[lines.length - 1] ?? "";
    writeFileSync(path, `not json, "usage":{ "type":"assistant"\n${lines[2]}\n${c.slice(0, 40)}`);
    const one = await scanFile(path, "claude-code", null);
    expect(one.malformed).toBe(1);
    expect(one.events).toHaveLength(1);
    appendFileSync(path, `${c.slice(40)}\n`);
    const two = await scanFile(path, "claude-code", one.cursor);
    expect(two.events.map((e) => e.model)).toEqual(["claude-haiku-5-5"]);
    expect(two.malformed).toBe(0);
  });

  it("reads a log again from the start when it was replaced", async () => {
    const path = join(temp(), "rollout.jsonl");
    writeFileSync(path, readFileSync(fixture("codex-records.jsonl")));
    const one = await scanFile(path, "codex", null);
    writeFileSync(path, readFileSync(fixture("codex-openrouter.jsonl")));
    const cursor: FileCursor = { ...one.cursor, offset: Math.min(one.cursor.offset, 1000) };
    const two = await scanFile(path, "codex", cursor);
    expect(two.restarted).toBe(true);
    expect(two.events.map((e) => e.provider)).toEqual(["openrouter"]);
  });
});

describe("LineSplitter", () => {
  it("joins a line split across reads and drops one too long to read", () => {
    const got: string[] = [];
    const s = new LineSplitter({ markers: ["<m>"], match: "any", maxLine: 32 }, (l) =>
      got.push(l.toString()),
    );
    for (const part of [
      "a <",
      "m> b\nskip\n<m> long line ",
      "that runs past the limit\nok<m>",
      "\nrest",
    ]) {
      s.push(Buffer.from(part));
    }
    expect(got).toEqual(["a <m> b", "ok<m>"]);
    expect(s.oversized).toBe(1);
    // Everything up to the last newline is read; "rest" waits for its newline.
    expect(s.consumed).toBe(
      "a <m> b\nskip\n<m> long line that runs past the limit\nok<m>\n".length,
    );
  });
});

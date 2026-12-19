// The recorder and replay harness: a recorded session replays to exactly the events the live
// session produced, secrets never reach the fixture, and the committed fake fixture's normalized
// events are pinned by a snapshot (a parser change that alters them must be deliberate).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TurnReader, turnStreamProblems } from "./contract/reader.ts";
import { createFakeAdapter } from "./fake/adapter.ts";
import { FakeParser } from "./fake/parser.ts";
import { fakeOpenOptions } from "./fake/scenarios.ts";
import { turn } from "./fake/script.ts";
import { recorderFromEnv, scrubSecrets } from "./recorder.ts";
import { readFixture, replayFixture } from "./replay.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/fake/approval.jsonl", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("replay", () => {
  it("replays the committed fake fixture to the pinned events", () => {
    const events = replayFixture(readFixture(FIXTURE), new FakeParser());
    expect(turnStreamProblems(events)).toEqual([]);
    expect(events).toMatchSnapshot();
  });

  it("records a live session (MYTHRA_RECORD=1) that replays to the same events, scrubbed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mythra-rec-"));
    dirs.push(dir);
    const token = "sk-ant-api03-SECRETSECRETSECRET";
    const recorder = recorderFromEnv(
      { MYTHRA_RECORD: "1", MYTHRA_RECORD_DIR: dir },
      { provider: "fake", scenario: "live", scrub: { secrets: ["per-session-mcp-token"] } },
    );
    expect(recorder).not.toBeNull();
    const script = {
      fragmentBytes: 7,
      session: { authLabel: "someone@example.org" },
      turns: [
        turn()
          .text(`key ${token} and per-session-mcp-token`)
          .question("q-1", "Proceed?", ["Yes", "No"])
          .usage(10, 3),
      ],
    };
    const s = await createFakeAdapter({ script }).open(fakeOpenOptions({ recorder }));
    const r = new TurnReader(s.send({ text: "hi" }));
    const q = await r.waitFor("request.opened", 5_000);
    await s.respond(q.requestId, {
      kind: "question",
      answers: [{ questionId: "q1", optionIds: ["o1"] }],
    });
    const live = await r.finish(5_000);
    await s.close();

    const [file] = readdirSync(dir);
    const text = readFileSync(join(dir, file ?? ""), "utf8");
    for (const secret of [token, "per-session-mcp-token", "someone@example.org"]) {
      expect(text).not.toContain(secret);
    }
    const replayed = replayFixture(readFixture(join(dir, file ?? "")), new FakeParser());
    const scrubbedLive = scrubSecrets(live, { secrets: ["per-session-mcp-token"] });
    expect(replayed).toEqual(scrubbedLive);
  });

  it("scrubs secret-looking keys and values but keeps token counts", () => {
    const home = "C:\\Users\\Morgan";
    const out = scrubSecrets(
      {
        apiKey: "abc123",
        headers: { Authorization: "Bearer xyz", "x-api-key": "k" },
        access_token: "t",
        usage: { input_tokens: 5, outputTokens: 6, cache_read_input_tokens: 7 },
        sessionId: "s-1",
        text: `gh token ghp_${"a".repeat(30)} from ${home}\\repo and C:/Users/Morgan/x`,
      },
      { homeDir: home },
    );
    expect(out).toEqual({
      apiKey: "[scrubbed]",
      headers: { Authorization: "[scrubbed]", "x-api-key": "[scrubbed]" },
      access_token: "[scrubbed]",
      usage: { input_tokens: 5, outputTokens: 6, cache_read_input_tokens: 7 },
      sessionId: "s-1",
      text: "gh token [scrubbed] from ~\\repo and ~/x",
    });
  });
});

// The usage history in the engine (decisions/0012): a Mythra turn is counted once, from its
// provider's log when the log holds its session and from Mythra's own record when none does; a log
// read again merges into what was stored instead of adding to it; spending limits never read it.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageHistory, UsageHistoryStatus, UsageSummary } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";

let h: FeatureHarness | undefined;
let logs: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (logs) rmSync(logs, { recursive: true, force: true });
  logs = undefined;
});

/** The session Mythra's Claude turn runs in, which Claude Code also logged. */
const LOGGED = "8d1f2c3b-0000-4000-8000-00000000a001";
/** A session the user ran in Claude Code outside Mythra. */
const OUTSIDE = "8d1f2c3b-0000-4000-8000-00000000a002";

function claudeLine(id: string, session: string, at: string, input: number, output: number) {
  const usage = {
    input_tokens: input,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 1000,
    output_tokens: output,
  };
  return `${JSON.stringify({
    type: "assistant",
    message: { model: "claude-opus-5-5", id: `msg_${id}`, role: "assistant", content: [], usage },
    requestId: `req_${id}`,
    uuid: `uuid-${id}`,
    timestamp: at,
    cwd: "C:\\work\\demo",
    sessionId: session,
  })}\n`;
}

const history = (f: FeatureHarness) =>
  f.query<UsageHistory>("usage.history", {
    range: { preset: "all" },
    groupBy: "month",
    timeZone: "UTC",
  });

async function scanned(f: FeatureHarness, requests: number): Promise<UsageHistoryStatus> {
  return until(async () => {
    const s = (await f.engine.snapshot("usage")).snapshot as { history?: UsageHistoryStatus };
    const st = s.history;
    return st?.state === "idle" && st.scannedAt !== null && st.requests === requests ? st : null;
  });
}

const provider = (hist: UsageHistory, id: string) =>
  hist.providers.find((p) => p.provider === id)?.amount;

it("counts a Mythra turn once, merges a log read again, and leaves spending limits alone", async () => {
  logs = mkdtempSync(join(tmpdir(), "mythra-history-logs-"));
  const folder = join(logs, "claude", "projects", "C--work-demo");
  mkdirSync(folder, { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(folder, `${LOGGED}.jsonl`), claudeLine("a", LOGGED, at, 40, 50));
  writeFileSync(join(folder, `${OUTSIDE}.jsonl`), claudeLine("b", OUTSIDE, at, 7, 9));
  h = await FeatureHarness.start({
    claude: {
      session: { billing: "subscription", sessionId: LOGGED },
      turns: [turn().text("hi").usage(1040, 50)],
    },
    codex: {
      session: { billing: "apiKey", sessionId: "codex-thread-never-logged" },
      turns: [turn().text("ok").usage(300, 20)],
    },
    usageHistory: {
      roots: {
        claude: [join(logs, "claude", "projects")],
        codex: [join(logs, "codex", "sessions")],
      },
      firstScanDelayMs: 0,
      staleAfterMs: 0,
    },
  });
  const projectId = await h.project();
  await h.thread(projectId, "claude", "hello");
  await h.thread(projectId, "codex", "hello");
  const store = h.engine.store;
  await until(
    async () =>
      (await store.get<{ n: number }>("SELECT count(*) AS n FROM usage_records"))?.n === 2,
  );
  await scanned(h, 2);

  const first = await history(h);
  // Claude: the two logged requests; Mythra's record of the turn in LOGGED isn't added on top.
  expect(provider(first, "claude")).toMatchObject({
    requests: 2,
    tokens: { input: 47, output: 59, cacheRead: 2000 },
  });
  // Codex logged nothing here, so Mythra's own record is the only one.
  expect(provider(first, "codex")).toMatchObject({
    requests: 1,
    tokens: { input: 300, output: 20 },
  });
  expect(first.sources.map((s) => [s.provider, s.record, s.requests])).toEqual([
    ["claude", "logs", 2],
    ["codex", "mythra", 1],
    ["openrouter", "none", 0],
    ["cursor", "none", 0],
  ]);

  // The log gains a later copy of request a (more output) and a new request.
  appendFileSync(join(folder, `${LOGGED}.jsonl`), claudeLine("a", LOGGED, at, 40, 80));
  appendFileSync(join(folder, `${LOGGED}.jsonl`), claudeLine("c", LOGGED, at, 3, 4));
  await history(h); // opening the page reads the logs again
  await scanned(h, 3);
  expect(provider(await history(h), "claude")).toMatchObject({
    requests: 3,
    tokens: { input: 50, output: 80 + 9 + 4 },
  });

  // Spending limits and the summary still read Mythra's own records only.
  const usage = (await h.engine.snapshot("usage")).snapshot as { summary: UsageSummary };
  expect(usage.summary.byProvider.claude?.inputTokens).toBe(1040);
});

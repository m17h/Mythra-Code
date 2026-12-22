// The usage history in the engine (decisions/0012): a Mythra turn is counted once, from its
// provider's log when the log holds its session and from Mythra's own record when none does; a log
// read again merges into what was stored instead of adding to it; spending limits never read it.
// Each request is API-key spend or plan use by the billing of the turn it ran in (M3.36).
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@mythra/core";
import type {
  UsageHistory,
  UsageHistoryAmount,
  UsageHistoryBilling,
  UsageHistoryStatus,
  UsageSummary,
} from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { history as usage } from "@mythra/usage";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./test-harness.ts";
import { readGroups } from "./usage-history-read.ts";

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

/** A Codex rollout outside Mythra, routed to OpenRouter: one request. */
function openRouterRollout(at: string): string {
  const id = "019b2c3d-0000-7000-8000-00000000c0d9";
  const model = "anthropic/claude-opus-5.5";
  const usage = { input_tokens: 4000, cached_input_tokens: 1000, output_tokens: 300 };
  return [
    {
      type: "session_meta",
      payload: { id, timestamp: at, cwd: "C:\\work\\demo", model_provider: "openrouter" },
    },
    { type: "turn_context", payload: { cwd: "C:\\work\\demo", model } },
    { type: "token_usage_record", payload: { thread_id: id, response_id: "gen-1", model, usage } },
  ]
    .map((line) => `${JSON.stringify({ timestamp: at, ...line })}\n`)
    .join("");
}

const history = (f: FeatureHarness, billing?: UsageHistoryBilling) =>
  f.query<UsageHistory>("usage.history", {
    range: { preset: "all" },
    groupBy: "month",
    timeZone: "UTC",
    ...(billing ? { billing } : {}),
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
      afterTurnMs: 0,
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
  const f = h;
  appendFileSync(join(folder, `${LOGGED}.jsonl`), claudeLine("a", LOGGED, at, 40, 80));
  appendFileSync(join(folder, `${LOGGED}.jsonl`), claudeLine("c", LOGGED, at, 3, 4));
  // Opening the page reads the logs again (unless a scan from before the append still runs: ask on).
  await until(async () => (await history(f)).total.requests === 4 || null);
  expect(provider(await history(h), "claude")).toMatchObject({
    requests: 3,
    tokens: { input: 50, output: 80 + 9 + 4 },
  });

  // Spending limits and the summary still read Mythra's own records only.
  const usage = (await h.engine.snapshot("usage")).snapshot as { summary: UsageSummary };
  expect(usage.summary.byProvider.claude?.inputTokens).toBe(1040);
});

it("counts a key-billed turn's logged requests as spend, and plan use apart, adding up to all", async () => {
  logs = mkdtempSync(join(tmpdir(), "mythra-history-logs-"));
  const folder = join(logs, "claude", "projects", "C--work-demo");
  const rollouts = join(logs, "codex", "sessions", "2026", "12", "21");
  mkdirSync(folder, { recursive: true });
  mkdirSync(rollouts, { recursive: true });
  const at = new Date().toISOString();
  // Mythra's Claude turn runs on an API key in LOGGED; OUTSIDE is the user's own Claude Code.
  writeFileSync(join(folder, `${LOGGED}.jsonl`), claudeLine("a", LOGGED, at, 40, 50));
  writeFileSync(join(folder, `${OUTSIDE}.jsonl`), claudeLine("b", OUTSIDE, at, 7, 9));
  // OpenRouter bills only its key, wherever it runs.
  writeFileSync(join(rollouts, "rollout-openrouter.jsonl"), openRouterRollout(at));
  h = await FeatureHarness.start({
    claude: {
      session: { billing: "apiKey", sessionId: LOGGED },
      turns: [turn().text("hi").usage(1040, 50)],
    },
    codex: {
      session: { billing: "subscription", sessionId: "codex-thread-never-logged" },
      turns: [turn().text("ok").usage(300, 20)],
    },
    usageHistory: {
      roots: {
        claude: [join(logs, "claude", "projects")],
        codex: [join(logs, "codex", "sessions")],
      },
      firstScanDelayMs: 0,
      afterTurnMs: 0,
      staleAfterMs: 0,
    },
  });
  const projectId = await h.project();
  const keyThread = (await h.thread(projectId, "claude", "hello")).threadId;
  const planThread = (await h.thread(projectId, "codex", "hello")).threadId;
  const store = h.engine.store;
  await until(
    async () =>
      (await store.get<{ n: number }>("SELECT count(*) AS n FROM usage_records"))?.n === 2,
  );
  await scanned(h, 3);

  const all = await history(h);
  const key = await history(h, "apiKey");
  const plan = await history(h, "subscription");
  expect([all.billing, key.billing, plan.billing]).toEqual(["all", "apiKey", "subscription"]);
  const requests = (x: UsageHistory) =>
    x.providers.map((p) => [p.provider, p.amount.requests]).sort();
  // The key turn's request comes from Claude Code's log; OpenRouter's from the rollout.
  expect(requests(key)).toEqual([
    ["claude", 1],
    ["openrouter", 1],
  ]);
  expect(key.providers.find((p) => p.provider === "claude")?.amount.tokens.input).toBe(40);
  // The user's own Claude Code session, and the plan turn Mythra alone recorded.
  expect(requests(plan)).toEqual([
    ["claude", 1],
    ["codex", 1],
  ]);
  const threads = (x: UsageHistory) => x.threads.map((t) => [t.threadId, t.amount.requests]);
  expect(threads(key)).toEqual(
    expect.arrayContaining([
      [keyThread, 1],
      [null, 1],
    ]),
  );
  expect(threads(plan)).toEqual(
    expect.arrayContaining([
      [planThread, 1],
      [null, 1],
    ]),
  );

  // Subscription and API key add up to all, overall and in every group.
  const sum = (x: UsageHistoryAmount, y: UsageHistoryAmount) => ({
    requests: x.requests + y.requests,
    tokens: Object.fromEntries(
      Object.entries(x.tokens).map(([k, v]) => [k, v + y.tokens[k as keyof typeof x.tokens]]),
    ),
    unpricedTokens: x.unpricedTokens + y.unpricedTokens,
  });
  const facts = (x: UsageHistoryAmount) => ({
    requests: x.requests,
    tokens: x.tokens,
    unpricedTokens: x.unpricedTokens,
  });
  expect(sum(key.total, plan.total)).toEqual(facts(all.total));
  expect(key.total.costUsd + plan.total.costUsd).toBeCloseTo(all.total.costUsd, 9);
  expect(key.total.costUsd).toBeGreaterThan(0);
  all.buckets.forEach((b, i) => {
    const k = key.buckets[i]?.amount;
    const p = plan.buckets[i]?.amount;
    if (!k || !p) throw new Error(`bucket ${b.key} is missing`);
    expect(sum(k, p)).toEqual(facts(b.amount));
  });
  expect(key.sources).toEqual(all.sources);
});

/** A Codex rollout of one request; a sub-agent's names the session at the top (CODEX-066). */
function codexRollout(id: string, at: string, response: string, root?: string): string {
  const usage = { input_tokens: 5000, cached_input_tokens: 2000, output_tokens: 100 };
  const meta = root
    ? { id, session_id: root, parent_thread_id: root, thread_source: "subagent" }
    : { id, session_id: id };
  return [
    {
      type: "session_meta",
      payload: { ...meta, timestamp: at, cwd: "C:\\work\\demo", model_provider: "openai" },
    },
    { type: "turn_context", payload: { cwd: "C:\\work\\demo", model: "gpt-6.3-astra" } },
    {
      type: "token_usage_record",
      payload: {
        thread_id: id,
        session_id: root ?? id,
        response_id: response,
        model: "gpt-6.3-astra",
        usage,
      },
    },
  ]
    .map((line) => `${JSON.stringify({ timestamp: at, ...line })}\n`)
    .join("");
}

it("counts a key-billed turn's Codex sub-agents as the key, and outside sessions as their logs say", async () => {
  logs = mkdtempSync(join(tmpdir(), "mythra-history-logs-"));
  const folder = join(logs, "claude", "projects", "C--work-demo");
  const rollouts = join(logs, "codex", "sessions", "2026", "12", "21");
  mkdirSync(folder, { recursive: true });
  mkdirSync(rollouts, { recursive: true });
  const at = new Date().toISOString();
  const parent = "019b2c3d-0000-7000-8000-00000000c0e1";
  const child = "019b2c3d-0000-7000-8000-00000000c0e2";
  // Mythra's Codex turn runs on a key in `parent`; the sub-agent it started logged its own rollout.
  writeFileSync(join(rollouts, "rollout-parent.jsonl"), codexRollout(parent, at, "resp-p1"));
  writeFileSync(join(rollouts, "rollout-child.jsonl"), codexRollout(child, at, "resp-c1", parent));
  // Two Claude Code sessions outside Mythra: one on a key, one on the sign-in (CLAUDE-079).
  const route = (session: string, credential: string) =>
    `${JSON.stringify({ type: "api-request-route", provider: "anthropic", credential, sessionId: session })}\n`;
  writeFileSync(
    join(folder, `${OUTSIDE}.jsonl`),
    route(OUTSIDE, "key") + claudeLine("b", OUTSIDE, at, 7, 9),
  );
  writeFileSync(
    join(folder, `${LOGGED}.jsonl`),
    route(LOGGED, "login") + claudeLine("a", LOGGED, at, 40, 50),
  );
  h = await FeatureHarness.start({
    codex: {
      session: { billing: "apiKey", sessionId: parent },
      turns: [turn().text("ok").usage(5000, 100)],
    },
    usageHistory: {
      roots: {
        claude: [join(logs, "claude", "projects")],
        codex: [join(logs, "codex", "sessions")],
      },
      firstScanDelayMs: 0,
      afterTurnMs: 0,
      staleAfterMs: 0,
    },
  });
  const projectId = await h.project();
  const keyThread = (await h.thread(projectId, "codex", "hello")).threadId;
  const store = h.engine.store;
  await until(
    async () =>
      (await store.get<{ n: number }>("SELECT count(*) AS n FROM usage_records"))?.n === 1,
  );
  await scanned(h, 4);

  const key = await history(h, "apiKey");
  const plan = await history(h, "subscription");
  const requests = (x: UsageHistory) =>
    x.providers.map((p) => [p.provider, p.amount.requests]).sort();
  // The sub-agent's request is the key turn's, as its parent's is; the key session outside Mythra too.
  expect(requests(key)).toEqual([
    ["claude", 1],
    ["codex", 2],
  ]);
  expect(requests(plan)).toEqual([["claude", 1]]);
  expect(key.threads.map((t) => [t.threadId, t.amount.requests])).toEqual(
    expect.arrayContaining([
      [keyThread, 2],
      [null, 1],
    ]),
  );
  expect(key.sources.map((s) => [s.provider, s.outside])).toEqual([
    ["claude", "logged"],
    ["codex", "plan"],
    ["openrouter", "key"],
    ["cursor", undefined],
  ]);
});

it("counts each request for the account whose folder logged it, a carried copy once (M3.38)", async () => {
  logs = mkdtempSync(join(tmpdir(), "mythra-history-logs-"));
  const main = join(logs, "claude", "projects", "C--work-demo");
  const accountsRoot = join(logs, "accounts");
  const work = join(accountsRoot, "claude", "k7q2m9xa", "projects", "C--work-demo");
  mkdirSync(main, { recursive: true });
  mkdirSync(work, { recursive: true });
  // Not an account: a folder whose name isn't an account id is never read.
  mkdirSync(join(accountsRoot, "claude", "Not An Id", "projects", "x"), { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(main, `${OUTSIDE}.jsonl`), claudeLine("a", OUTSIDE, at, 10, 1));
  // Work's copy of the conversation (a carry) holds request a too, then its own request b.
  writeFileSync(
    join(work, `${OUTSIDE}.jsonl`),
    claudeLine("a", OUTSIDE, at, 10, 1) + claudeLine("b", OUTSIDE, at, 5, 1),
  );
  writeFileSync(
    join(accountsRoot, "claude", "Not An Id", "projects", "x", "s.jsonl"),
    claudeLine("z", OUTSIDE, at, 99, 1),
  );
  h = await FeatureHarness.start({
    usageHistory: {
      roots: { claude: [join(logs, "claude", "projects")], codex: [] },
      accountsRoot,
      firstScanDelayMs: 0,
      afterTurnMs: 0,
      staleAfterMs: 0,
    },
  });
  await scanned(h, 2);
  const hist = await history(h);
  expect(provider(hist, "claude")?.tokens.input).toBe(15);
  expect(hist.accounts?.map((a) => [a.provider, a.account, a.amount.tokens.input])).toEqual([
    ["claude", "main", 10],
    ["claude", "k7q2m9xa", 5],
  ]);
});

// A long range is read in slices, so agents' output doesn't wait for all of it. A request on the
// edge of a slice or a group, or one of many at the same instant, is still counted once.
it("adds up to the same history however the range is sliced", async () => {
  logs = mkdtempSync(join(tmpdir(), "mythra-history-slices-"));
  const store = await openStore({ dataDir: logs });
  const day = 86_400_000;
  const start = Date.UTC(2026, 10, 2);
  const buckets = usage.historyBuckets(
    { start: new Date(start), end: new Date(start + 21 * day) },
    "week",
    "UTC",
  );
  // Before the range, a week's first and last instant, seven at one instant, the range's end.
  const days = [-1, 0, 1, 6.9, 7, 7, 9, 9, 9, 9, 9, 9, 9, 13, 14, 20, 20.9, 21, 22];
  const requests = days.map((d, i) => ({ at: start + d * day, input: 2 ** i }));
  await store.transact({
    writes: requests.map((r, i) => ({
      sql: "INSERT INTO usage_history (id, at, provider, model, input) VALUES (?, ?, 'claude', 'm', ?)",
      params: [i, r.at, r.input],
    })),
  });
  const expected = buckets.map((b) =>
    requests
      .filter((r) => r.at >= b.start.getTime() && r.at < b.end.getTime())
      .reduce((n, r) => n + r.input, 0),
  );
  for (const slice of [1, 2, 3, 100]) {
    const sums = buckets.map(() => 0);
    for (const g of await readGroups(store, buckets, new Map(), slice)) {
      sums[g.bucket] = (sums[g.bucket] ?? 0) + g.input;
    }
    expect(sums).toEqual(expected);
  }
  await store.close();
});

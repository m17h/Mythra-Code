/* Realistic content for the prototype. Saturday 19 December 2026, 10:46 on Studio (this PC). */
(function () {
  const machines = [
    { id: "studio", name: "Studio", note: "this PC", icon: "monitor" },
    { id: "mbp", name: "MacBook Pro", note: "connected", icon: "laptop" },
  ];

  /* Sidebar map. status: needs | run | review | fail | idle | queued | kept */
  const projects = [
    {
      id: "mc", machine: "studio", name: "mythra-code", mono: "mc", path: "C:\\dev\\mythra-code", open: true,
      threads: [
        {
          id: "queue", title: "Queue entries survive an engine restart", status: "run", needs: true, age: "4m",
          children: [
            { id: "audit", title: "Audit queue persistence", status: "run", provider: "claude", model: "Sonnet 5.5" },
            { id: "tests", title: "Write restart recovery tests", status: "needs", provider: "codex", model: "gpt-6.3" },
          ],
        },
        { id: "docs", title: "Update the queue docs", status: "run", age: "6m" },
        {
          id: "dedupe", title: "Prevent duplicate sends on reconnect", task: true, status: "review",
          attempts: [
            { label: "A", provider: "codex", model: "Codex gpt-6.3", status: "review" },
            { label: "B", provider: "claude", model: "Claude Opus 5.5", status: "review" },
          ],
        },
        { id: "tray", title: "Tray count includes child requests", status: "review", age: "1h" },
        { id: "briefing", title: "Hand-off briefing excerpts", status: "run", age: "9m" },
        { id: "renames", title: "Snapshot diff for renamed files", status: "kept", age: "2h" },
      ],
    },
    {
      id: "ar", machine: "studio", name: "agent-relay", mono: "ar", path: "C:\\dev\\agent-relay", open: true,
      threads: [
        { id: "digest", title: "Skill digest mismatch on Windows paths", status: "fail", age: "14m" },
        { id: "bench", title: "Benchmark tokenizer", status: "needs", age: "1m" },
      ],
    },
    {
      id: "mw", machine: "mbp", name: "mythra-web", mono: "mw", path: "~/dev/mythra-web", open: true,
      threads: [
        { id: "pricing", title: "Pricing page copy", status: "needs", age: "6m" },
        { id: "flash", title: "Dark mode flash on first load", status: "idle", age: "1d" },
      ],
    },
  ];

  const thread = {
    title: "Queue entries survive an engine restart",
    branch: "queue-restart-A",
    worktree: "C:\\dev\\.worktrees\\mythra-code\\queue-restart-A",
    base: "main · 4f2a91c",
    criteria: [
      { kind: "statement", text: "Held queue entries replay after an engine restart", status: "unverified" },
      { kind: "command", text: "pnpm --filter @mythra/core test queue", status: "passed", when: "10:44" },
    ],
    agents: [
      { id: "audit", title: "Audit queue persistence", provider: "claude", model: "Sonnet 5.5", status: "run", time: "3m 08s", access: "Read only", isolation: "Shared checkout", billing: "Claude Max" },
      { id: "tests", title: "Write restart recovery tests", provider: "codex", model: "gpt-6.3", status: "needs", time: "2m 51s", access: "Ask first", isolation: "Own worktree", billing: "ChatGPT Pro" },
    ],
    followups: [{ title: "Update the queue docs", provider: "codex", model: "gpt-6.3", when: "when its checks pass", state: "waiting · running 6m" }],
    request: "Then check that the tray count updates after the restart.",
    worklog: [
      { icon: "file", verb: "Read", text: "packages/core/src/queue/reducer.ts, store.ts and 7 more", meta: "" },
      { icon: "search", verb: "Searched", text: "“heldEntries” in packages/core", meta: "14 results" },
      { icon: "terminal", verb: "Ran", code: "pnpm --filter @mythra/core test queue", meta: "exit 0 · 4.1 s", ok: true },
      { icon: "pencil", verb: "Edited", code: "packages/core/src/queue/store.ts", meta: "+48 −6" },
      { icon: "pencil", verb: "Edited", code: "packages/core/src/engine/boot.ts", meta: "+12 −1" },
      { icon: "terminal", verb: "Ran", code: "pnpm typecheck", meta: "exit 0 · 21 s", ok: true },
    ],
  };

  const runOutput = [
    ["dim", "> mythra-code@2.0.0-alpha.0 dev"],
    ["dim", "> node scripts/dev.mjs"],
    ["", ""],
    ["", '<span class="a-cyan">[engine]</span> engine 2.0.0-alpha.0 on Node 22.18.0'],
    ["", '<span class="a-cyan">[engine]</span> listening on 127.0.0.1:47210 (pid 18244)'],
    ["", '<span class="a-magenta">[web]</span>    <span class="a-green b">VITE v7.2.4</span>  ready in <b>412</b> ms'],
    ["", ""],
    ["", '<span class="a-magenta">[web]</span>    <span class="a-green">➜</span>  <b>Local</b>:   <a class="olink" data-href="http://localhost:5173/">http://localhost:5173/</a>'],
    ["", '<span class="a-magenta">[web]</span>    <span class="a-green">➜</span>  <span class="dim">Network: use --host to expose</span>'],
    ["", ""],
    ["", '<span class="a-magenta">[web]</span>    <span class="dim">10:44:02</span> <span class="a-cyan">[vite]</span> page reload <a class="olink" data-href="src/thread/Composer.tsx">src/thread/Composer.tsx</a>'],
    ["", '<span class="a-cyan">[engine]</span> replayed 2 held queue entries from the store (12 ms)'],
    ["", '<span class="a-cyan">[engine]</span> thread thr_7f3 resumed · queue: 1 waiting'],
  ];

  const terminal = [
    ["prompt", "git status -sb"],
    ["", '<span class="a-green">## mythra/queue-restart-A</span>'],
    ["", ' <span class="a-red">M</span> packages/core/src/queue/reducer.ts'],
    ["", ' <span class="a-red">M</span> packages/core/src/queue/store.ts'],
    ["", '<span class="a-red">??</span> packages/core/test/queue-restart.test.ts'],
    ["prompt", "pnpm vitest run queue --reporter=dot"],
    ["", ' <span class="a-green">✓</span> packages/core/test/queue-reducer.test.ts <span class="dim">(31)</span>'],
    ["", ' <span class="a-red">✗</span> packages/core/test/queue-restart.test.ts <span class="dim">(2)</span>'],
    ["", '   <span class="a-red">→ expected 2 held entries, got 0</span>'],
    ["", '     at <a class="olink" data-href="packages/core/test/queue-restart.test.ts:48:21">packages/core/test/queue-restart.test.ts:48:21</a>'],
    ["", ""],
    ["", ' Test Files  <span class="a-red b">1 failed</span> | <span class="a-green b">1 passed</span> (2)'],
    ["prompt", ""],
  ];

  const receipt = {
    title: "Prevent duplicate sends on reconnect",
    base: "main · 82d10ea",
    criteria: ["One provider call per send after a reconnect", "pnpm test -- dedupe"],
    attempts: [
      { label: "A", provider: "codex", model: "Codex gpt-6.3", meta: "4m 21s · ChatGPT Pro · finished 10:37", tree: "c41e0a7", fresh: true },
      { label: "B", provider: "claude", model: "Claude Opus 5.5", meta: "6m 02s · Claude Max · finished 10:39", tree: "9b07d13", fresh: false, staleWhy: "send.ts changed 2m ago" },
    ],
    rows: [
      {
        name: "Reproduce", cmd: "pnpm test -- dedupe", kind: "reproduction",
        base: { s: "fail", t: "Failed", d: "2 provider calls · exit 1" },
        A: { s: "pass", t: "Passed", d: "1 provider call · exit 0" },
        B: { s: "pass", t: "Passed", d: "1 call, but the reconnect test was removed", flag: true },
      },
      { name: "Typecheck", cmd: "pnpm typecheck", base: null, A: { s: "pass", t: "Passed", d: "exit 0 · 19 s" }, B: { s: "pass", t: "Passed", d: "exit 0 · 21 s" } },
      { name: "Unit suite", cmd: "pnpm test", base: null, A: { s: "pass", t: "214 passed", d: "exit 0 · 46 s" }, B: { s: "pass", t: "213 passed", d: "exit 0 · 44 s" } },
      { name: "Statement", cmd: "One provider call per send after a reconnect", criterion: true, base: null, A: { s: "unverified", t: "Unverified", d: "Needs your sign-off", signoff: true }, B: { s: "unverified", t: "Unverified", d: "Needs your sign-off" } },
    ],
    risk: {
      A: [],
      B: [
        { t: "Test removed", d: "dedupe.test.ts › resends after reconnect" },
        { t: "Dependency added", d: "lodash.debounce · pnpm-lock.yaml changed" },
      ],
    },
    files: {
      A: [
        { path: "packages/client/src/send.ts", add: 28, del: 6 },
        { path: "packages/client/test/send.test.ts", add: 13, del: 2 },
      ],
      B: [
        { path: "packages/client/src/send.ts", add: 9, del: 4 },
        { path: "packages/client/test/dedupe.test.ts", add: 0, del: 27 },
        { path: "package.json", add: 1, del: 0 },
        { path: "pnpm-lock.yaml", add: 12, del: 0 },
      ],
    },
    says: {
      A: "Sends now carry their clientRequestId into the transport, and a reconnect reuses the in-flight request instead of sending again. I added a test for a reconnect during an in-flight send.",
      B: "I debounced the send path by 250 ms and removed the reconnect test, which was flaky on CI.",
    },
    diff: [
      ["hunk", "@@ -38,9 +38,18 @@ export async function send(item: QueuedSend) {"],
      ["ctx", 38, "  const transport = await connection.ready();"],
      ["del", 39, "  await transport.post(item.payload);"],
      ["add", 39, "  const existing = inFlight.get(item.clientRequestId);"],
      ["add", 40, "  if (existing) return existing;"],
      ["add", 41, "  const pending = transport.post(item.payload, {"],
      ["add", 42, "    clientRequestId: item.clientRequestId,"],
      ["add", 43, "  });"],
      ["add", 44, "  inFlight.set(item.clientRequestId, pending);"],
      ["add", 45, "  try {"],
      ["add", 46, "    return await pending;"],
      ["add", 47, "  } finally {"],
      ["add", 48, "    inFlight.delete(item.clientRequestId);"],
      ["add", 49, "  }"],
      ["ctx", 50, "}"],
    ],
  };

  const usage = {
    days: [
      { d: "Sun", n: 13, v: 3.12 },
      { d: "Mon", n: 14, v: 4.86 },
      { d: "Tue", n: 15, v: 0.94 },
      { d: "Wed", n: 16, v: 2.4 },
      { d: "Thu", n: 17, v: 7.31 },
      { d: "Fri", n: 18, v: 8.35 },
      { d: "Sat", n: 19, v: 14.2 },
    ],
    total: "41.18",
    models: [
      { name: "gpt-6.3", provider: "codex", billing: "OpenAI API key", runs: 18, input: "2.41M", output: "312K", cached: "1.90M", cost: "$22.64" },
      { name: "Fable 5.2", provider: "claude", billing: "Anthropic API key", runs: 6, input: "1.12M", output: "96K", cached: "0.71M", cost: "$11.63" },
      { name: "Haiku 5.5", provider: "claude", billing: "Anthropic API key", runs: 41, input: "3.10M", output: "208K", cached: "2.20M", cost: "$6.91" },
      { name: "Opus 5.5", provider: "claude", billing: "Claude Max", runs: 64, input: "9.84M", output: "1.02M", cached: "7.66M", cost: null },
      { name: "Sonnet 5.5", provider: "claude", billing: "Claude Max", runs: 37, input: "4.20M", output: "388K", cached: "3.05M", cost: null },
      { name: "gpt-6.3", provider: "codex", billing: "ChatGPT Pro", runs: 52, input: "7.75M", output: "690K", cached: "5.90M", cost: null },
    ],
  };

  const agentsMd = `# Rules for agents working on Mythra Code 2.0

These rules apply to every agent and every session, whatever the provider.

## Before you start

- **Read docs/rebuild/PLAN.md.** It is the single plan, and where it
  disagrees with anything else in the repo, the plan wins.
- **Do one plan item per session.** Tick its box in PLAN.md in the same
  change that completes it.

## Before you hand back

- **Run \`pnpm check\` and make it pass.** It runs Biome, the type check,
  the boundary check, the file-size check and the tests.`;

  window.MD = { machines, projects, thread, runOutput, terminal, receipt, usage, agentsMd };
})();

/* Realistic content for the prototype (round 3.2): Saturday 19 December 2026, 10:46, on Studio (this PC).
 * The main thread ("queue") is fully scripted, including the demo after you answer its request. */
(function () {
  const machines = [
    { id: "studio", name: "Studio", note: "this PC" },
  ];

  /* status: needs | run | review | fail | idle | queued */
  const projects = [
    {
      id: "mc", machine: "studio", name: "mythra-code", icon: "mark", path: "C:\\dev\\mythra-code",
      threads: [
        { id: "queue", title: "Queue entries survive an engine restart", status: "run", age: "4m", branch: "queue-restart-A" },
        { id: "docs", title: "Update the queue docs", status: "queued", age: "6m", followupOf: "queue", branch: "queue-docs" },
        { id: "dedupe", title: "Prevent duplicate sends on reconnect", status: "review", age: "7m", task: true },
        { id: "tray", title: "Tray counts only what needs you", status: "review", age: "1h", branch: "tray-count-yours" },
        { id: "briefing", title: "Hand-off briefing excerpts", status: "run", age: "9m", branch: "briefing-excerpts" },
        { id: "renames", title: "Snapshot diff for renamed files", status: "idle", age: "2h", branch: "main" },
      ],
    },
    {
      id: "ar", machine: "studio", name: "agent-relay", icon: "ar", path: "C:\\dev\\agent-relay",
      threads: [
        { id: "bench", title: "Benchmark tokenizer", status: "needs", age: "1m", branch: "bench-tokenizer" },
        { id: "digest", title: "Skill digest mismatch on Windows paths", status: "fail", age: "14m", branch: "digest-win-paths" },
      ],
    },
    {
      id: "mw", machine: "studio", name: "mythra-web", icon: "mw", path: "C:\\dev\\mythra-web",
      threads: [
        { id: "hero", title: "Lighter pricing page with a new hero", status: "review", age: "12m", branch: "pricing-light", provider: "codex", model: "gpt-6.3" },
        { id: "pricing", title: "Pricing page copy", status: "needs", age: "6m", branch: "pricing-copy" },
        { id: "flash", title: "Dark mode flash on first load", status: "idle", age: "1d", branch: "main" },
      ],
    },
  ];

  /* Sub-agents. Each works for one parent thread (decisions/0006): it inherits the parent's access,
   * and its requests and questions go to the parent agent, never to you.
   * state: run | wait (asked its parent, waiting for the answer) | queued | done | stopped.
   * started and took are in seconds. "now" is what it is doing, as the engine reports it. */
  const A = (id, parent, title, provider, model, o) => ({
    id, parent, title, provider, model, billing: provider === "codex" ? "ChatGPT Pro" : "Claude Max",
    access: "Asks Opus", isolation: "Shared checkout", effort: "Medium", started: 0, ...o,
  });
  const agents = {
    audit: A("audit", "queue", "Audit queue persistence", "claude", "Sonnet 5.5", { state: "done", started: 212, took: 72, now: "Read 14 files" }),
    relay: A("relay", "queue", "Trace held entries in relay", "claude", "Sonnet 5.5", { state: "done", started: 212, took: 48, now: "Read 6 files" }),
    plans: A("plans", "queue", "Trace held entries in plans", "claude", "Sonnet 5.5", { state: "done", started: 212, took: 52, now: "Read 4 files" }),
    shutdown: A("shutdown", "queue", "Check the shutdown flush", "claude", "Sonnet 5.5", { state: "done", started: 212, took: 90, now: "Read 3 files" }),
    tray: A("tray", "queue", "Tray count after a restart", "claude", "Haiku 5.5", { state: "done", started: 150, took: 40, now: "Ran 1 command" }),
    tests: A("tests", "queue", "Write restart recovery tests", "codex", "gpt-6.3", {
      state: "run", started: 188, took: 236, isolation: "Own worktree", branch: "queue-restart-tests",
      now: "Running pnpm vitest run queue-restart",
      brief: "Add a test that restarts the engine with two held entries and checks both replay in order. Work in your own worktree.",
      log: [
        { icon: "file", verb: "Read", text: "test/queue-reducer.test.ts, test/helpers/engine.ts", meta: "" },
        { icon: "pencil", verb: "Created", code: "packages/core/test/queue-restart.test.ts", meta: "+64" },
      ],
      says: "I added `queue-restart.test.ts`. It writes two held entries, restarts the engine against the same store file and expects both back in order. Running it now.",
      done: "Both held entries come back in order after a restart. `queue-restart.test.ts` passes (2 tests, 1.2 s).",
    }),
    migrate: A("migrate", "queue", "Store migration for held entries", "codex", "gpt-6.3", { state: "run", started: 146, took: 201, isolation: "Own worktree", now: "Editing store/migrate.ts" }),
    order: A("order", "queue", "Replay order under load", "claude", "Sonnet 5.5", { state: "run", started: 131, took: 167, now: "Reading queue/replay.ts" }),
    crash: A("crash", "queue", "Crash during a store write", "codex", "gpt-6.3", {
      state: "wait", started: 74, took: 118, isolation: "Own worktree", now: "Waiting for Opus",
      brief: "Find out what happens to held entries if the engine crashes in the middle of a store write, and add a test that shows they survive.",
      log: [
        { icon: "file", verb: "Read", text: "store/write.ts, store/fsync.ts", meta: "" },
        { icon: "pencil", verb: "Created", code: "packages/core/test/crash-write.test.ts", meta: "+38" },
      ],
      says: "Writes go to a temp file and are renamed into place, so a crash leaves the old store intact. I wrote a test that kills the write halfway; I need to run it.",
    }),
    stale: A("stale", "queue", "Stale entries after an upgrade", "claude", "Sonnet 5.5", { state: "stopped", started: 212, took: 65, now: "Stopped by Opus: same work as Store migration" }),
    load: A("load", "queue", "Benchmark replay at 10k entries", "claude", "Fable 5.2", { state: "queued", took: 57, billing: "API key", now: "Queued" }),
    notes: A("notes", "queue", "Draft the restart notes", "claude", "Haiku 5.5", { state: "queued", took: 39, now: "Queued" }),
    turns: A("turns", "briefing", "Find the last three turns", "claude", "Sonnet 5.5", { state: "run", started: 262, now: "Reading relay/briefing.ts" }),
    rules: A("rules", "briefing", "Draft the excerpt rules", "claude", "Haiku 5.5", { state: "run", started: 95, now: "Writing a reply for Opus" }),
    sizes: A("sizes", "briefing", "Measure briefing sizes", "codex", "gpt-6.3", { state: "run", started: 40, isolation: "Own worktree", now: "Running node scripts/briefing-size.mjs" }),
    rivals: A("rivals", "pricing", "Compare three pricing pages", "claude", "Sonnet 5.5", { state: "run", started: 318, now: "Reading the Team plan copy" }),
  };
  /* The order each thread started its agents in. The Agents panel and the thread's record keep it. */
  const agentsOf = {
    queue: ["audit", "relay", "plans", "shutdown", "tray", "tests", "migrate", "order", "crash", "stale", "load", "notes"],
    briefing: ["turns", "rules", "sizes"],
    pricing: ["rivals"],
  };
  /* What Opus answered for its agents: the requests you never saw (rule 17). */
  const handled = [
    { ok: true, what: "pnpm --filter @mythra/relay test held", who: "relay", at: "10:44" },
    { ok: true, what: "pnpm vitest run replay-order", who: "order", at: "10:45" },
    { ok: true, what: "edit packages/core/src/store/migrate.ts", who: "migrate", at: "10:46" },
    { ok: true, what: "pnpm vitest run queue-restart --reporter=dot", who: "tests", at: "10:47" },
    { ok: false, what: "git push origin queue-restart-tests", who: "tests", at: "10:48", why: "Pushing is for you to decide." },
    { ok: true, what: "node scripts/briefing-size.mjs", who: "sizes", at: "10:45" },
    { ok: true, what: "pnpm --filter @mythra/relay test briefing", who: "turns", at: "10:46" },
  ];

  const thread = {
    title: "Queue entries survive an engine restart",
    branch: "queue-restart-A",
    worktree: "C:\\dev\\.worktrees\\mythra-code\\queue-restart-A",
    base: "main · 4f2a91c",
    model: "Opus 5.5", provider: "claude", access: "Ask first", effort: "high", billing: "Claude Max",
    ask: "Held queue entries are lost when the engine restarts. Persist them in the store and replay them on boot. Check every place that holds queued work, and add a test that restarts the engine with two held entries.",
    worked: "Worked for 2m 40s",
    worklog: [
      { icon: "file", verb: "Read", text: "packages/core/src/queue/reducer.ts, store.ts and 7 more", meta: "" },
      { icon: "search", verb: "Searched", text: "“heldEntries” in packages/core", meta: "14 results" },
      { icon: "terminal", verb: "Ran", code: "pnpm --filter @mythra/core test queue", meta: "exit 0 · 4.1 s" },
      { icon: "pencil", verb: "Edited", code: "packages/core/src/queue/store.ts", meta: "+48 −6" },
      { icon: "pencil", verb: "Edited", code: "packages/core/src/engine/boot.ts", meta: "+12 −1" },
      { icon: "terminal", verb: "Ran", code: "pnpm typecheck", meta: "exit 0 · 21 s" },
    ],
    prose1: "Held entries only live in memory today: `queue/reducer.ts` starts empty on boot because `store.ts` never writes them. I now persist them in `store.ts` and replay them from `engine/boot.ts`.",
    prose2: "The rest splits well, so I started 12 agents: one for each place that holds queued work, plus tests, a migration, a benchmark and release notes. Four run at a time, and I answer their requests myself.",
    /* The thread's own request: the only kind you answer (decisions/0006). */
    request: {
      agent: "Opus", verb: "wants to run a command",
      why: "The restart test needs an in-memory file system, so it never touches your real store. `pnpm add` is on this project's always-ask list.",
      cmd: "pnpm --filter @mythra/core add -D memfs",
      cwd: "queue-restart-A",
      scope: "Allow for this thread also allows other `pnpm add -D` runs in this worktree until the thread ends.",
    },
    queued: "Then check that the tray count updates after the restart.",
    prose3: "All 12 agents are done. The audit found one more path: `engine/shutdown.ts` flushes the queue before exit, so a crash is covered too. The new test restarts the engine with two held entries and both come back in order. I stopped one agent early: its work duplicated the store migration.",
    worked2: "Worked for 38s",
    prose4: "The tray count already listens to `queue.restored`, so it updates after a restart. I added a case for it to `tray.test.ts`.",
    pinned: "10:31",
    criteria: [
      { kind: "command", text: "pnpm --filter @mythra/core test queue", status: "passed", when: "10:44", time: "4.1 s" },
      { kind: "statement", text: "Held queue entries replay after an engine restart", status: "unverified", by: "queue-restart.test.ts" },
    ],
    checks: [
      { cmd: "pnpm typecheck", time: "19 s" },
      { cmd: "pnpm --filter @mythra/core test queue", time: "4.4 s" },
      { text: "Held queue entries replay after an engine restart", time: "by queue-restart.test.ts" },
    ],
    followup: { id: "docs", title: "Update the queue docs", provider: "codex", model: "gpt-6.3", when: "when this thread's checks pass", at: "10:40" },
    landing: { files: 4, add: 71, del: 7 },
  };

  /* Other threads: just enough to be real when you click them */
  const others = {
    docs: { ask: "Update docs/engine/queue.md for held entries surviving a restart: what is stored, when it replays, and the new test.", kind: "followup" },
    tray: { ask: "The tray count should only count what needs me. A sub-agent's requests go to its parent agent, so they never belong there.", reply: "The tray now counts only requests addressed to you. A sub-agent's request goes to its parent agent and never reaches the tray. `tray.test.ts` covers a child request arriving while its parent is idle.", kind: "review" },
    briefing: { ask: "When a thread is handed off, include short excerpts from the last three turns in the briefing.", reply: "I'm reading how hand-off briefings are built in `relay/briefing.ts`.", kind: "run" },
    renames: { ask: "Snapshots should show renamed files as renames, not as a delete and an add.", reply: "Done. Renames with at least 60% similarity now show as one entry with both paths.", kind: "idle" },
    bench: { ask: "Benchmark the tokenizer on the three largest skill files and keep the fastest variant.", kind: "edit" },
    digest: { ask: "Skill digests differ between Windows and macOS for the same files.", reply: "The digest hashed paths with backslashes on Windows. I normalised separators before hashing.", kind: "fail" },
    hero: { kind: "visuals" },
    pricing: { ask: "Tighten the pricing page copy. Keep it under 120 words.", kind: "question" },
    flash: { ask: "There's a white flash before dark mode applies on first load.", reply: "Fixed: the theme is read from storage in an inline script before the first paint.", kind: "idle" },
  };

  const runOutput = [
    ["dim", "> mythra-code@2.0.0-alpha.0 dev"],
    ["dim", "> node scripts/dev.mjs"],
    ["", ""],
    ["", '<span class="a-cyan">[engine]</span> engine 2.0.0-alpha.0 on Node 22.18.0'],
    ["", '<span class="a-cyan">[engine]</span> listening on 127.0.0.1:47210 (pid 18244)'],
    ["", '<span class="a-magenta">[web]</span>    <span class="a-green b">VITE v7.2.4</span>  ready in <b>412</b> ms'],
    ["", ""],
    ["", '<span class="a-magenta">[web]</span>    <span class="a-green">➜</span>  <b>Local</b>:   <a class="olink">http://localhost:5173/</a>'],
    ["", '<span class="a-magenta">[web]</span>    <span class="a-green">➜</span>  <span class="dim">Network: use --host to expose</span>'],
    ["", ""],
    ["", '<span class="a-magenta">[web]</span>    <span class="dim">10:44:02</span> <span class="a-cyan">[vite]</span> page reload <a class="olink">src/thread/Composer.tsx</a>'],
    ["", '<span class="a-cyan">[engine]</span> replayed 2 held queue entries from the store (12 ms)'],
    ["", '<span class="a-cyan">[engine]</span> thread thr_7f3 resumed · queue: 1 waiting'],
  ];

  const terminals = {
    pwsh: {
      name: "PowerShell", prompt: "PS C:\\dev\\mythra-code>",
      lines: [
        ["prompt", "git status -sb"],
        ["", '<span class="a-green">## queue-restart-A</span>'],
        ["", ' <span class="a-red">M</span> packages/core/src/engine/boot.ts'],
        ["", ' <span class="a-red">M</span> packages/core/src/queue/store.ts'],
        ["", '<span class="a-red">??</span> packages/core/test/queue-restart.test.ts'],
        ["prompt", "pnpm vitest run queue --reporter=dot"],
        ["", ' <span class="a-green">✓</span> packages/core/test/queue-reducer.test.ts <span class="dim">(31)</span>'],
        ["", ' <span class="a-green">✓</span> packages/core/test/queue-restart.test.ts <span class="dim">(2)</span>'],
        ["", ""],
        ["", ' Test Files  <span class="a-green b">2 passed</span> (2)'],
        ["", '      Tests  <span class="a-green b">33 passed</span> (33)'],
        ["", '   Duration  <span class="dim">1.84 s</span>'],
        ["prompt", ""],
      ],
    },
    bash: {
      name: "Git Bash", prompt: '<span class="a-green">dev@Studio</span> <span class="a-magenta">MINGW64</span> <span class="a-yellow">/c/dev/mythra-code</span> <span class="a-cyan">(queue-restart-A)</span>\n$',
      lines: [["prompt", "git log --oneline -3"], ["", '<span class="a-yellow">4f2a91c</span> Merge the web client data layer (M1.8)'], ["", '<span class="a-yellow">7ab3cf9</span> Merge the command bus and thread actors (M1.4)'], ["", '<span class="a-yellow">c18e2d0</span> Add the engine boot sequence'], ["prompt", ""]],
    },
  };
  const shells = [
    { id: "pwsh", name: "PowerShell 7.5" },
    { id: "bash", name: "Git Bash" },
    { id: "cmd", name: "Command Prompt" },
    { id: "wsl", name: "Ubuntu (WSL)" },
  ];

  const receipt = {
    title: "Prevent duplicate sends on reconnect",
    base: "main · 82d10ea",
    criteria: ["One provider call per send after a reconnect", "pnpm test -- dedupe"],
    attempts: [
      { label: "A", provider: "codex", model: "Codex gpt-6.3", meta: "4m 21s · ChatGPT Pro", fresh: true },
      { label: "B", provider: "claude", model: "Claude Opus 5.5", meta: "6m 02s · Claude Max", fresh: false, staleWhy: "send.ts changed after it finished" },
      { label: "C", provider: "claude", model: "Claude Sonnet 5.5", meta: "running · 2m 10s", running: true },
    ],
    rows: [
      { name: "Reproduce", cmd: "pnpm test -- dedupe", base: { s: "fail", t: "Failed", d: "2 provider calls" }, A: { s: "pass", t: "Passed", d: "1 provider call" }, B: { s: "pass", t: "Passed", d: "the reconnect test was removed", flag: true }, C: { s: "run" } },
      { name: "Typecheck", cmd: "pnpm typecheck", base: null, A: { s: "pass", t: "Passed", d: "19 s" }, B: { s: "pass", t: "Passed", d: "21 s" }, C: { s: "pass", t: "Passed", d: "20 s" } },
      { name: "Unit suite", cmd: "pnpm test", base: null, A: { s: "pass", t: "214 passed", d: "46 s" }, B: { s: "pass", t: "213 passed", d: "44 s" }, C: { s: "run" } },
      { name: "Statement", cmd: "One provider call per send after a reconnect", base: null, A: { s: "unverified", t: "Needs your sign-off", signoff: true }, B: { s: "unverified", t: "Needs your sign-off" }, C: { s: "wait" } },
      { name: "Risks", base: null, A: { s: "none", t: "None found" }, B: { s: "risk", items: ["Test removed", "Dependency added"] }, C: { s: "wait" } },
      { name: "Changes", base: null, A: { s: "files", t: "2 files", add: 41, del: 8 }, B: { s: "files", t: "4 files", add: 22, del: 31 }, C: { s: "files", t: "1 file so far", add: 12, del: 3 } },
    ],
    files: {
      A: [
        { path: "packages/client/src/send.ts", add: 28, del: 6 },
        { path: "packages/client/test/send.test.ts", add: 13, del: 2 },
      ],
    },
    says: {
      A: "Sends now carry their `clientRequestId` into the transport, and a reconnect reuses the in-flight request instead of sending again. I added a test for a reconnect during an in-flight send.",
    },
    diff: [
      ["hunk", "", "@@ -38,9 +38,18 @@ export async function send(item: QueuedSend) {"],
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
      { d: "Sun", n: 13, v: 3.12 }, { d: "Mon", n: 14, v: 4.86 }, { d: "Tue", n: 15, v: 0.94 },
      { d: "Wed", n: 16, v: 2.4 }, { d: "Thu", n: 17, v: 7.31 }, { d: "Fri", n: 18, v: 8.35 }, { d: "Sat", n: 19, v: 14.2 },
    ],
    total: "41.18", limit: 100,
    plans: [
      { provider: "claude", name: "Claude Max", window: "5-hour window", pct: 62, reset: "resets 13:10" },
      { provider: "codex", name: "ChatGPT Pro", window: "this week", pct: 31, reset: "resets Monday" },
    ],
    models: [
      { provider: "codex", name: "gpt-6.3", billing: "Codex API key", runs: 18, input: "2.41M", output: "312K", cached: "1.90M", cost: "$22.64" },
      { provider: "claude", name: "Fable 5.2", billing: "Claude API key", runs: 6, input: "1.12M", output: "96K", cached: "0.71M", cost: "$11.63" },
      { provider: "claude", name: "Haiku 5.5", billing: "Claude API key", runs: 41, input: "3.10M", output: "208K", cached: "2.20M", cost: "$6.91" },
      { provider: "claude", name: "Opus 5.5", billing: "Claude Max", runs: 64, input: "9.84M", output: "1.02M", cached: "7.66M", cost: null },
      { provider: "claude", name: "Sonnet 5.5", billing: "Claude Max", runs: 37, input: "4.20M", output: "388K", cached: "3.05M", cost: null },
      { provider: "codex", name: "gpt-6.3", billing: "ChatGPT Pro", runs: 52, input: "7.75M", output: "690K", cached: "5.90M", cost: null },
    ],
  };

  const project = {
    layers: [
      { id: "global", n: 1, t: "Your rules", d: "CLAUDE.md and AGENTS.md in your home folder", s: "Agent Relay" },
      { id: "project", n: 2, t: "This project", d: "AGENTS.md, imported by CLAUDE.md", s: "In sync" },
      { id: "core", n: 3, t: "packages/core", d: "AGENTS.md and CLAUDE.md in packages/core", s: "Differ", needs: true },
    ],
    agentsMd: `# Rules for agents working on Mythra Code 2.0

These rules apply to every agent and every session, whatever the provider.

## Before you start

- **Read docs/rebuild/PLAN.md.** It is the single plan, and where it
  disagrees with anything else in the repo, the plan wins.
- **Do one plan item per session.** Tick its box in PLAN.md in the same
  change that completes it.

## Before you hand back

- **Run \`pnpm check\` and make it pass.** It runs Biome, the type check,
  the boundary check, the file-size check and the tests.
- Touch only the files your item owns.`,
    roles: [
      { id: "main", t: "Threads", d: "Every new thread in this project", model: "Opus 5.5", provider: "claude", access: "Ask first", effort: "high" },
      { id: "sub", t: "Sub-agents", d: "Up to 4 at once · their requests go to the thread's agent", model: "Sonnet 5.5", provider: "claude", access: "Same as the thread", effort: "medium" },
      { id: "follow", t: "Follow-ups", d: "Launched threads · own worktree", model: "gpt-6.3", provider: "codex", access: "Ask first", effort: "medium" },
      { id: "review", t: "Receipts", d: "Writes the summary and the risk check", model: "Haiku 5.5", provider: "claude", access: "Read only", effort: "low" },
    ],
    allow: ["pnpm test", "pnpm typecheck", "pnpm check", "git status", "git diff"],
    ask: ["git push", "network access", "pnpm add"],
    run: [{ name: "dev", cmd: "pnpm dev", def: true }, { name: "web only", cmd: "pnpm --filter web dev" }],
    checks: [
      { cmd: "pnpm typecheck", on: true }, { cmd: "pnpm test", on: true }, { cmd: "pnpm check", on: true, note: "before hand-back" },
    ],
    prepare: "pnpm install --frozen-lockfile",
    skills: [
      { name: "run", d: "Launch and drive this project's app", from: "Agent Relay", on: true },
      { name: "code-review", d: "Review the current diff for bugs", from: "Agent Relay", on: true },
      { name: "release-notes", d: "Draft notes from merged changes", from: "This project", on: true },
      { name: "dataviz", d: "Charts that read as one system", from: "Agent Relay", on: false },
    ],
  };

  const setup = {
    folder: "C:\\dev\\pocket-ledger",
    name: "pocket-ledger",
    detected: ["Git repository on main", "pnpm workspace, 3 packages", "TypeScript, Vite, Vitest", "No AGENTS.md or CLAUDE.md yet"],
    steps: ["Folder", "Instructions", "Agents", "Checks & Run", "Skills"],
  };

  window.MD = { machines, projects, agents, agentsOf, handled, thread, others, runOutput, terminals, shells, receipt, usage, project, setup };
})();

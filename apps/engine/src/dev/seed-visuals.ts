// The UI dev harness's pages (decisions/0007): one chat whose agent answers with HTML the way agents
// really write it, so the frame's defaults can be judged on more than tidy samples. A table styled for
// a white page, a dashboard that follows the system's dark mode and fills the window, plain HTML with
// no CSS, a wide animated diagram that keeps something in localStorage, one built from Mythra's own
// tokens, and two that break.
import type { FakeTurn } from "@mythra/provider-kit";

/** Colours for a white page only: half of it can't be read on a dark one. */
const TABLE = `<title>Runtimes compared</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, "Segoe UI", Roboto, sans-serif; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th { background: #f4f4f5; text-align: left; }
  th, td { padding: 10px 12px; border-bottom: 1px solid #e4e4e7; }
  tr:nth-child(even) td { background: #fafafa; }
  .yes { color: #15803d; font-weight: 600; } .no { color: #b91c1c; font-weight: 600; }
</style>
<table>
  <tr><th>Runtime</th><th>Cold start</th><th>TypeScript</th><th>npm packages</th><th>Our tests</th></tr>
  <tr><td>Node 24</td><td>41 ms</td><td class="yes">Built in</td><td class="yes">All</td><td>212 of 212</td></tr>
  <tr><td>Bun 1.3</td><td>12 ms</td><td class="yes">Built in</td><td class="yes">Nearly all</td><td>209 of 212</td></tr>
  <tr><td>Deno 2.5</td><td>23 ms</td><td class="yes">Built in</td><td>Most</td><td>201 of 212</td></tr>
  <tr><td>Node 20</td><td>44 ms</td><td class="no">Needs a build</td><td class="yes">All</td><td>212 of 212</td></tr>
</table>`;

/** A full page: it fills the window and follows the system's dark mode. */
const DASHBOARD = `<!DOCTYPE html>
<html lang="en"><head><title>API health this week</title>
<style>
  :root { --bg: #f8fafc; --card: #ffffff; --ink: #0f172a; --dim: #64748b; --line: #e2e8f0; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #1c1d1f; --card: #252628; --ink: #f1f5f9; --dim: #94a3b8; --line: #3a3b3f; }
  }
  body { margin: 0; min-height: 100vh; padding: 24px; background: var(--bg); color: var(--ink);
    font-family: Inter, system-ui, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 16px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
  .label { font-size: 12px; color: var(--dim); } .num { font-size: 26px; font-weight: 700; margin-top: 4px; }
  .up { color: #16a34a; font-size: 12px; } .down { color: #dc2626; font-size: 12px; }
  .bars { display: flex; align-items: flex-end; gap: 10px; height: 140px; margin-top: 12px; }
  .bars div { flex: 1; background: #6366f1; border-radius: 6px 6px 0 0; }
</style></head><body>
  <h1>API health, Dec 15–21</h1>
  <div class="grid">
    <div class="card"><div class="label">Requests</div><div class="num">1.24M</div><div class="up">▲ 8.1%</div></div>
    <div class="card"><div class="label">p95 latency</div><div class="num">184 ms</div><div class="up">▼ 22 ms</div></div>
    <div class="card"><div class="label">Errors</div><div class="num">0.31%</div><div class="down">▲ 0.06%</div></div>
    <div class="card"><div class="label">Uptime</div><div class="num">99.98%</div><div class="up">On target</div></div>
  </div>
  <div class="card" style="margin-top:12px"><div class="label">Requests per day</div>
    <div class="bars"><div style="height:62%"></div><div style="height:70%"></div><div style="height:66%"></div><div style="height:84%"></div><div style="height:100%"></div><div style="height:48%"></div><div style="height:41%"></div></div>
  </div>
</body></html>`;

/** No CSS at all: what it looks like is up to the frame. */
const PLAIN = `<title>How a token bucket works</title>
<h2>How a token bucket works</h2>
<p>Every client has a bucket. A request takes <strong>one token</strong>; tokens come back at a steady rate, so short bursts pass and long floods don't.</p>
<table>
  <thead><tr><th>Setting</th><th>Value</th><th>What it does</th></tr></thead>
  <tbody>
    <tr><td><code>capacity</code></td><td>20</td><td>The largest burst</td></tr>
    <tr><td><code>refillPerSecond</code></td><td>5</td><td>The steady rate</td></tr>
  </tbody>
</table>
<label>Burst size <input id="n" type="range" min="1" max="40" value="28"></label>
<p id="out"></p>
<button onclick="n.value=20;draw()">Reset</button>
<details><summary>Why not a fixed window?</summary><p>A client can send twice the limit across the boundary between two windows.</p></details>
<script>
  function draw() {
    const v = Number(n.value);
    out.textContent = v <= 20 ? v + " requests: all pass." : v + " requests: 20 pass, " + (v - 20) + " wait.";
  }
  n.oninput = draw; draw();
</script>`;

/** Wider than the conversation, animated, and it remembers something. */
const FLOW = `<title>A request, end to end</title>
<style>
  body { margin: 0; padding: 28px; background: #0f172a; color: #e2e8f0; font-family: system-ui; }
  .lane { display: flex; align-items: center; width: 1080px; }
  .node { width: 170px; padding: 16px; border-radius: 12px; background: #1e293b; border: 1px solid #334155; }
  .node b { display: block; font-size: 15px; } .node span { font-size: 12px; color: #94a3b8; }
  .wire { position: relative; flex: 1; height: 2px; background: #334155; }
  .wire i { position: absolute; top: -4px; width: 10px; height: 10px; border-radius: 50%; background: #38bdf8;
    animation: go 1.8s linear infinite; }
  @keyframes go { from { left: 0; } to { left: calc(100% - 10px); } }
  p { font-size: 12px; color: #94a3b8; margin: 18px 0 0; }
</style>
<div class="lane" id="lane"></div>
<p id="seen"></p>
<script>
  const seen = Number(localStorage.getItem("seen") || 0) + 1;
  localStorage.setItem("seen", seen);
  const steps = [["Browser", "fetch /invoices"], ["Edge", "rate limit, cache"], ["API", "auth, validate"], ["Database", "1 query, 4 ms"]];
  lane.innerHTML = steps.map(([t, d]) => '<div class="node"><b>' + t + "</b><span>" + d + "</span></div>").join('<div class="wire"><i></i></div>');
  document.getElementById("seen").textContent = "38 ms from click to paint.";
</script>`;

/** Mythra's own tokens and classes, as mythra_show describes them. */
const NATIVE = `<title>Release 2.1 at a glance</title>
<div class="m-grid">
  <div class="m-card m-stat"><span>Merged</span><b>42</b><small>9 since Friday</small></div>
  <div class="m-card m-stat"><span>Open</span><b>6</b><small>2 block the release</small></div>
  <div class="m-card m-stat"><span>Tests</span><b>1,208</b><small style="color:var(--positive)">All passing</small></div>
</div>
<h3>What's left</h3>
<table>
  <thead><tr><th>Item</th><th>Owner</th><th>State</th></tr></thead>
  <tbody>
    <tr><td>Rate limits on the public API</td><td>Claude</td><td><span class="m-badge good">Ready</span></td></tr>
    <tr><td>Bundle size over 200 kB</td><td>Codex</td><td><span class="m-badge bad">Blocks</span></td></tr>
    <tr><td>Release notes</td><td>You</td><td><span class="m-badge">Draft</span></td></tr>
  </tbody>
</table>`;

/** Its script stops before it draws anything. */
const BROKEN = `<title>Deploys by hour</title>
<div id="root"></div>
<script>
  const data = JSON.parse(document.getElementById("data").textContent);
  root.textContent = data.length + " deploys";
</script>`;

/** Chart.js from the app itself: hover it, and switch a line off in its legend. */
const CHARTS = `<title>Latency this week</title>
<script src="mythra:chart.js"></script>
<h3>p95 latency by route</h3>
<canvas id="latency"></canvas>
<div class="m-grid" style="margin-top:16px">
  <div class="m-card"><h4>Requests by region</h4><canvas id="regions" height="220"></canvas></div>
  <div class="m-card"><h4>Errors per day</h4><canvas id="errors" height="220"></canvas></div>
</div>
<script>
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  new Chart(latency, { type: "line", data: { labels: days, datasets: [
    { label: "/pay", data: [212, 208, 231, 246, 219, 188, 184] },
    { label: "/search", data: [96, 101, 98, 143, 122, 90, 88] },
    { label: "/login", data: [61, 58, 64, 62, 60, 55, 54] } ] },
    options: { scales: { y: { ticks: { callback: (v) => v + " ms" } } } } });
  new Chart(regions, { type: "doughnut", data: { labels: ["Europe", "Americas", "Asia", "Other"],
    datasets: [{ data: [46, 31, 18, 5] }] } });
  new Chart(errors, { type: "bar", data: { labels: days, datasets: [
    { label: "Errors", data: [12, 9, 14, 41, 22, 7, 5], backgroundColor: "var(--negative)" }] },
    options: { plugins: { legend: { display: false } } } });
</script>`;

const fence = (html: string) => `\`\`\`html\n${html}\n\`\`\``;

/** One answer per page, so each can be looked at on its own. */
export const VISUALS_TURNS: FakeTurn[] = [
  ["Here's how the runtimes compare on this repo.", TABLE],
  ["Traffic is up, and errors with it.", DASHBOARD],
  ["A token bucket, with the numbers from `rate-limit.ts`.", PLAIN],
  ["This is what one request goes through.", FLOW],
  ["Two things block 2.1.", NATIVE],
  ["Deploys, by hour of the day.", BROKEN],
  ["Thursday's release is what slowed `/pay` and `/search`.", CHARTS],
].map(([said, html]) => ({
  steps: [
    { op: "text", text: `${said}\n\n${fence(html ?? "")}`, chunk: 4_000 },
    { op: "end", status: "completed" },
  ],
}));

/** Links that ask before they open: a site, a local server and a file of the project. */
const LINKS = `<h3>Where to look next</h3>
<ul>
  <li><a href="https://www.chartjs.org/docs/latest/">Chart.js documentation</a>, for the tooltip options</li>
  <li><a href="http://localhost:3000/limits">Your dev server's limits page</a></li>
  <li><a href="logo.svg">logo.svg</a>, in this folder</li>
</ul>`;

/** Pictures of the project, one of them missing. The seeder writes the others. */
const PICTURES = `<h3>The header, before and after</h3>
<div class="m-grid">
  <figure style="margin:0"><img src="shots/before.png" alt="The old header"><figcaption>Before: the plan was hidden</figcaption></figure>
  <figure style="margin:0"><img src="shots/after.png" alt="The new header"><figcaption>After: the plan is beside the name</figcaption></figure>
</div>
<p><img src="logo.svg" alt="Acme" width="20" height="20" style="vertical-align:middle"> The logo is the same file in both.</p>
<p><img src="shots/phone.png" alt="The header on a phone"></p>`;

const ROLLOUT = (stage: number) => `<h3>Rollout</h3>
<table>
  <tr><th>Stage</th><th>Clients</th><th>State</th></tr>
  ${[
    ["Our own apps", "3"],
    ["Partners", "41"],
    ["Everyone", "2,180"],
  ]
    .map(
      ([name, n], i) =>
        `<tr><td>${name}</td><td>${n}</td><td><span class="m-badge${i < stage ? " good" : ""}">${i < stage ? "Done" : i === stage ? "Next" : "Waiting"}</span></td></tr>`,
    )
    .join("\n  ")}
</table>`;

/** `replaces` in a sample: the visual shown last. */
export const LAST = "last";

/** What the agent says, shows with `mythra_show` in the middle of saying it, and says after. */
export interface Shown {
  before: string;
  show: Record<string, unknown>[];
  after: string;
}

/** A page in the middle of a reply that has a table of its own, so the two can be compared. */
const FLOW_PAGE = `<h2>What each setting does</h2>
<p>Every client has a bucket. A request takes <strong>one token</strong>, and tokens come back at a steady rate set in <code>rate-limit.ts</code>.</p>
<table>
  <thead><tr><th>Setting</th><th>Value</th><th>What it does</th></tr></thead>
  <tbody>
    <tr><td><code>capacity</code></td><td>20</td><td>The largest burst</td></tr>
    <tr><td><code>refillPerSecond</code></td><td>5</td><td>The steady rate</td></tr>
  </tbody>
</table>
<p><label>Burst size <input id="n" type="range" min="1" max="40" value="28"></label> <button onclick="n.value=20;draw()">Reset</button></p>
<p id="out"></p>
<script>
  function draw() {
    const v = Number(n.value);
    out.textContent = v <= 20 ? v + " requests: all pass." : v + " requests: 20 pass, " + (v - 20) + " wait.";
  }
  n.oninput = draw; draw();
</script>`;

export const SHOWN: Shown[] = [
  {
    before: [
      "The public API now limits each client. Nothing changes for a client under the limit:",
      "",
      "| Client | Before | Now |",
      "| --- | --- | --- |",
      "| Web app | No limit | 20 at once |",
      "| Partners | No limit | 60 at once |",
      "",
      "Here's how the limit behaves. Drag the slider to try a burst:",
    ].join("\n"),
    show: [{ title: "How a token bucket works", html: FLOW_PAGE }],
    after:
      "Partners get their higher limit from `limits.json`, so you can change it without a release. Want me to add a header that says how many tokens are left?",
  },
  {
    before: "Here's the rollout. I'll keep this table up to date as it goes.",
    show: [
      { title: "Rollout", html: ROLLOUT(0) },
      { title: "Rollout", html: ROLLOUT(1), replaces: LAST },
    ],
    after: "Our own apps have it now, and nothing broke. Partners are next.",
  },
  {
    before: "Partners have it too:",
    show: [{ title: "Rollout", html: ROLLOUT(2), replaces: LAST }],
    after: "One partner was close to the limit, so I told them.",
  },
  {
    before: "The new header is in. These are from this folder:",
    show: [{ title: "The header", html: PICTURES }],
    after: "The phone screenshot isn't taken yet.",
  },
  {
    before: "Three places to go from here:",
    show: [{ title: "Links", html: LINKS }],
    after: "Each one asks you before it opens.",
  },
];

/** The turn pauses at an approval, where the seeder calls `mythra_show` as its agent would. */
export const SHOWN_TURNS: FakeTurn[] = SHOWN.map((s) => ({
  steps: [
    { op: "text", text: s.before, chunk: 4_000 },
    { op: "approval", id: "show", title: "Read rate-limit.ts" },
    { op: "text", text: s.after, chunk: 4_000 },
    { op: "end", status: "completed" },
  ],
}));

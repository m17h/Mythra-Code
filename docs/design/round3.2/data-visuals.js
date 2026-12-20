/* Mythra Code 2.0 · round 3.2 · the visuals thread's content (rule 23, decisions/0007 §1).
 * A Codex thread on mythra-web that explains its work with a chart, an HTML explainer, a screenshot
 * it took, an image it generated, and one visual the sandbox blocked. Everything an agent shows
 * arrives as one of these: { kind, title, meta, caption } plus the kind's own payload. */
(function () {
  /* The explainer page, as the agent wrote it. The app hands every visual its theme as CSS
   * variables (--m-*) and sets color-scheme, so an agent's page can match light and dark. */
  const flow = `<!doctype html>
<html>
<head>
<style>
  body { margin: 0; padding: 22px 24px; font: 13px/1.45 var(--m-font); color: var(--m-ink); background: var(--m-bg); }
  .cols { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 28px; }
  h4 { margin: 0 0 10px; font: 600 12px/16px var(--m-font); color: var(--m-ink-3); }
  .box { position: relative; padding: 10px 12px; border-radius: 9px; background: var(--m-raised);
         box-shadow: inset 0 0 0 1px var(--m-line); margin-bottom: 8px; }
  .box b { display: block; font-weight: 600; }
  .box span { color: var(--m-ink-2); font-size: 12px; }
  .box.now { box-shadow: inset 0 0 0 1.5px var(--m-viz); }
  .box.now::after { content: ""; position: absolute; right: -22px; top: 50%; width: 16px; height: 1.5px; background: var(--m-ink-3); }
  .kb { float: right; font: 12px/18px var(--m-mono); color: var(--m-ink-2); }
  .bar { height: 6px; border-radius: 3px; background: var(--m-viz); margin-top: 8px; }
  .lazy .bar { background: var(--m-viz-soft); }
  .foot { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--m-line); color: var(--m-ink-2); }
  .foot b { color: var(--m-ink); }
</style>
</head>
<body>
  <div class="cols">
    <section>
      <h4>On the server</h4>
      <div class="box now"><span class="kb">HTML</span><b>Plan cards</b><span>Rendered once, cached at the edge</span></div>
      <div class="box"><span class="kb">JSON</span><b>Prices by region</b><span>Read at build time</span></div>
    </section>
    <section>
      <h4>First paint</h4>
      <div class="box now"><span class="kb">9 kB</span><b>Critical CSS</b><span>Inlined in the page</span><div class="bar" style="width:12%"></div></div>
      <div class="box now"><span class="kb">139 kB</span><b>Plan toggle and nav</b><span>Hydrates right away</span><div class="bar" style="width:100%"></div></div>
    </section>
    <section class="lazy">
      <h4>When you need it</h4>
      <div class="box"><span class="kb">38 kB</span><b>Compare table</b><span>Loads when it scrolls into view</span><div class="bar" style="width:27%"></div></div>
      <div class="box"><span class="kb">61 kB</span><b>Chat bubble</b><span>Loads on the first click</span><div class="bar" style="width:44%"></div></div>
    </section>
  </div>
  <p class="foot">Before, all of it loaded up front: <b>412 kB</b>. Now the first paint needs <b>148 kB</b>.</p>
</body>
</html>`;

  /* The visual the sandbox stopped: it reaches for a CDN, and visuals have no network. */
  const lighthouse = `<!doctype html>
<html>
<head>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
</head>
<body>
  <canvas id="c" width="640" height="280"></canvas>
  <script>
    new Chart(document.getElementById("c"), {
      type: "bar",
      data: {
        labels: ["Performance", "Accessibility", "Best practices", "SEO"],
        datasets: [
          { label: "Before", data: [61, 92, 96, 100] },
          { label: "After", data: [94, 98, 100, 100] },
        ],
      },
    });
  </script>
</body>
</html>`;

  const chart = {
    type: "dumbbell",
    unit: "kB",
    note: "gzipped, production build",
    series: ["Before", "After"],
    rows: [
      { label: "/pricing", before: 412, after: 148 },
      { label: "/checkout", before: 286, after: 171 },
      { label: "/", before: 198, after: 122 },
      { label: "/docs", before: 164, after: 131 },
      { label: "/account", before: 140, after: 118 },
    ],
  };

  const visuals = {
    hero: [
      {
        id: "js", kind: "chart", title: "JavaScript per route, before and after", meta: "kB gzipped",
        chart, tool: "mythra_show",
        caption: "/pricing drops from 412 kB to 148 kB (−64%). Every other route gets lighter too, because the chat bubble now loads only when someone opens it.",
      },
      {
        id: "flow", kind: "html", title: "How /pricing loads now", meta: "HTML", html: flow, aspect: 720 / 282, tool: "mythra_show",
        caption: "Only the plan cards and 148 kB are needed before the page can be used.",
      },
      {
        id: "shot", kind: "screenshot", title: "Pricing page after the change", meta: "1440 × 900",
        src: "assets/pricing-after.webp", w: 1440, h: 900, file: "screenshots/pricing-after.png",
        caption: "Taken with Playwright against `pnpm preview`, in Chrome at 1440 × 900.",
      },
      {
        id: "art", kind: "image", title: "Hero illustration", meta: "gpt-image-2 · 1536 × 1024",
        src: "assets/hero-dawn.webp", w: 1536, h: 1024, file: "public/img/hero-dawn.webp",
        caption: "Prompt: “layered paper hills at dawn, a low warm sun, a line of small pines, calm, no text.” Of three tries, this one keeps the headline readable.",
      },
      {
        id: "lh", kind: "html", title: "Lighthouse scores, before and after", meta: "HTML", html: lighthouse, aspect: 720 / 300,
        blocked: "cdn.jsdelivr.net", tool: "mythra_show",
      },
    ],
  };

  const thread = {
    ask: "The pricing page is slow on phones. Cut the JavaScript it ships, give it a new hero image, and show me what changed.",
    worked: "Worked for 8m 12s",
    did: "read 14 files, 9 edits, 6 commands",
    prose: [
      "The page shipped the whole plan-comparison table and the chat bubble up front. Both now load when they're needed, and the plan cards render on the server.",
      "Here's how the page loads now:",
      "I took a screenshot of the new page, with the hero image I made for it:",
      "I also tried to chart the Lighthouse scores, but my page pulled Chart.js from a CDN, and visuals can't reach the network. Mobile performance went from 61 to 94. I can redraw it without the CDN if you want it.",
    ],
    landing: { files: 7, add: 184, del: 309 },
  };

  window.MD.visuals = visuals;
  window.MD.visualsThread = thread;
})();

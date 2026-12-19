/* Prototype controller: state, routes, rendering and every interaction.
 * Routes are hash based (index.html#/thread). Query flags after the route set up screenshot states,
 * for example #/thread/run?pop=run-menu or #/desk?answered=tests. */
(function () {
  const V = window.MV;
  const D = window.MD;
  const { ic, mark } = window.MI;
  const root = document.documentElement;

  /* ───────── State ───────── */
  const S = {
    route: "thread", sub: null, sub2: null, ctx: "main", sel: "queue",
    sidebar: "shown", sidebarAuto: false,
    runs: { main: "idle" }, runStart: {}, panels: { main: { run: false, term: false, peek: null } },
    stripOpen: false, open: {}, answers: {}, status: {},
    queue: { main: [{ text: "Then check that the tray count updates after the restart." }] },
    sent: {}, stopped: {}, drafts: {}, folded: {}, kidsOpen: {}, extraProjects: [], newThreads: [],
    receipt: { sel: "A", b: "stale", kept: false, signed: false },
    desk: { sel: 0 }, voice: { key: null, state: "idle" },
    appearance: loadAppearance(),
    palette: false, palQuery: "", palIndex: 0, palItems: [],
    usageTable: false, instrFile: "agents", relaySyncing: false, relaySynced: false, fuCancelled: false, docs: "checking",
    outputCleared: false, badgePop: false, streamRun: false, scroll: {}, seenScroll: {},
  };
  Object.defineProperty(S, "run", { get: () => S.runs[S.ctx] || "idle", set: (v) => { S.runs[S.ctx] = v; } });
  Object.defineProperty(S, "panel", { get: () => S.panels[S.ctx] || (S.panels[S.ctx] = { run: false, term: false, peek: null }) });

  const PARENT = { tests: "queue", audit: "queue" };
  const REQS = ["tests", "pricing", "bench"];
  S.needsOf = (id) => {
    if (id === "queue") return !S.answers.tests;
    return REQS.includes(id) && !S.answers[id];
  };
  S.needsCount = () => REQS.filter((r) => !S.answers[r]).length;
  S.hrefOf = (id) => ({ queue: "#/thread", docs: "#/launched", dedupe: "#/receipt" })[id] || `#/t/${id}`;
  S.projectThreads = (p) => S.newThreads.filter((t) => t.project === p.id).concat(p.threads);
  S.fmtRun = () => {
    const ms = Date.now() - (S.runStart[S.ctx] || Date.now());
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  /* ───────── Appearance ───────── */
  function loadAppearance() {
    const base = { modeSetting: "system", theme: "mythra", accent: "orange", uiFont: "system", codeFont: "cascadia-mono", textSize: "14", density: "default", motion: "system" };
    try { Object.assign(base, JSON.parse(localStorage.getItem("mythra-appearance") || "{}")); } catch (e) { /* private mode */ }
    const q = new URLSearchParams(location.search + "&" + (location.hash.split("?")[1] || ""));
    if (q.get("mode")) base.modeSetting = q.get("mode");
    for (const k of ["theme", "accent", "density", "motion"]) if (q.get(k)) base[k] = q.get(k);
    if (q.get("text")) base.textSize = q.get("text");
    if (!["orange", "amber", "teal", "blue", "violet", "magenta", "graphite"].includes(base.accent)) base.accent = "orange"; // presets retired in round 3
    return base;
  }
  const darkMq = matchMedia("(prefers-color-scheme: dark)");
  const reducedMq = matchMedia("(prefers-reduced-motion: reduce)");
  function applyAppearance(save) {
    const A = S.appearance;
    root.dataset.mode = A.modeSetting === "system" ? (darkMq.matches ? "dark" : "light") : A.modeSetting;
    root.dataset.theme = A.theme;
    root.dataset.accent = A.accent;
    root.dataset.density = A.density;
    const set = (k, v, def) => (v === def ? root.removeAttribute(k) : root.setAttribute(k, v));
    set("data-ui-font", A.uiFont, "system");
    set("data-code-font", A.codeFont, "cascadia-mono");
    set("data-text-size", A.textSize, "14");
    const reduced = A.motion === "reduced" || (A.motion === "system" && reducedMq.matches);
    set("data-motion", reduced ? "reduced" : "full", "full");
    if (save) try { localStorage.setItem("mythra-appearance", JSON.stringify(A)); } catch (e) { /* ignore */ }
  }
  darkMq.addEventListener("change", () => { applyAppearance(); render(); });
  reducedMq.addEventListener("change", () => applyAppearance());

  /* ───────── Routes ───────── */
  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, "") || "thread";
    const [path, query] = raw.split("?");
    return { parts: path.split("/").filter(Boolean), q: new URLSearchParams(query || "") };
  }

  function ensureRunning(ctx = "main", secs = 252) {
    if (S.runs[ctx] !== "running") { S.runs[ctx] = "running"; S.runStart[ctx] = Date.now() - secs * 1000; }
  }

  let firstRoute = true;
  function applyRoute() {
    const { parts, q } = parseHash();
    const r = parts[0] || "thread";
    S.route = r; S.sub = parts[1] || null; S.sub2 = parts[2] || null;
    closePop();
    S.palette = false;
    if (r === "thread") {
      S.ctx = "main"; S.sel = "queue";
      const P = S.panels.main;
      if (S.sub === "run") { ensureRunning(); Object.assign(P, { run: true, term: false, peek: null }); }
      if (S.sub === "terminal") { ensureRunning(); Object.assign(P, { run: true, term: true, peek: null }); }
      if (S.sub === "peek") { ensureRunning(); Object.assign(P, { run: true, term: true, peek: S.sub2 || "audit" }); }
    } else if (r === "child") { S.ctx = S.sub || "tests"; S.sel = S.ctx; }
    else if (r === "launched") { S.ctx = "docs"; S.sel = "docs"; scheduleDocsLanding(); }
    else if (r === "t") { S.ctx = S.sub; S.sel = S.sub; }
    else if (r === "new") { S.ctx = "new"; S.sel = "new"; }
    else if (r === "desk") { S.ctx = "desk"; S.sel = "desk"; }
    else if (r === "receipt") { S.ctx = "receipt"; S.sel = "dedupe"; if (S.sub === "A" || S.sub === "B") S.receipt.sel = S.sub; }
    else if (r === "usage") { S.ctx = "usage"; S.sel = "usage"; }
    else if (r === "settings") { S.ctx = "settings"; S.sel = "settings"; S.sub = S.sub || "general"; }
    else if (r === "project") { S.ctx = "project"; S.sel = `project:${S.sub || "mc"}`; S.sub2 = S.sub2 || "instructions"; }
    else if (r === "setup") { S.ctx = "setup"; S.sel = "setup"; S.sub = S.sub || "folder"; }
    else if (r === "states") { S.ctx = "states"; }
    if (firstRoute) applyFlags(q);
    firstRoute = false;
    render();
    if (q.get("palette")) openPalette(q.get("q") || "");
    if (q.get("pop")) setTimeout(() => { const el = document.querySelector(`[data-pop="${q.get("pop")}"]`); if (el) openPop(el); }, 60);
    if (q.get("tip")) setTimeout(() => { const el = document.querySelector(q.get("tip")); if (el) showTip(el, true); }, 60);
    if (q.get("hover")) setTimeout(() => { document.querySelectorAll(q.get("hover")).forEach((el) => el.classList.add("force-hover")); }, 60);
  }

  /* The launched docs thread finishes its checks a few seconds after you open it: the run lands, the
   * follow-up fires and its parent wakes. Only the engine decides this in the real app. */
  let docsTimer = null;
  function scheduleDocsLanding() {
    if (S.docs !== "checking" || S.fuCancelled || docsTimer) return;
    docsTimer = later(4200, () => {
      if (S.fuCancelled) return;
      S.docs = "landing"; S.status.docs = "review"; render();
      later(1800, () => { S.docs = "landed"; });
    });
  }

  function applyFlags(q) {
    for (const id of (q.get("answered") || "").split(",").filter(Boolean)) { S.answers[id] = { how: "once", at: "10:46" }; if (id === "tests") S.status.tests = "run"; }
    if (q.get("open")) for (const k of q.get("open").split(",")) S.open[k] = true;
    if (q.get("b")) S.receipt.b = q.get("b");
    if (q.get("kept")) S.receipt.kept = true;
    if (q.get("sel")) S.receipt.sel = q.get("sel");
    if (q.get("voice")) { S.voice = { key: q.get("voicekey") || "main", state: q.get("voice") }; }
    if (q.get("sidebar") === "hidden") S.sidebar = "hidden";
    if (q.get("strip") === "open") S.stripOpen = true;
    if (q.get("desk")) S.desk.sel = +q.get("desk");
    if (q.get("run") === "running") ensureRunning();
    if (q.get("table")) S.usageTable = true;
    if (q.get("sent")) S.sent.main = [q.get("sent")];
    if (q.get("docs")) { S.docs = q.get("docs"); if (S.docs !== "checking") S.status.docs = "review"; }
  }

  /* ───────── Generic threads (everything not drawn in detail) ───────── */
  const GENERIC = {
    tray: { p: "codex", m: "gpt-6.3", ask: "The tray badge ignores requests from sub-agents. Count them in, once each.", says: "The tray read <code>pendingCount</code> from top-level threads only. It now walks each thread's children through the same selector the Desk uses, so a child request counts once.", land: true },
    briefing: { p: "codex", m: "gpt-6.3", ask: "Hand-off briefings should quote the three most relevant timeline excerpts, not the last three.", says: "Ranking excerpts by how often the hand-off target's files appear in them. Working on the scorer now.", live: "Working · 9m" },
    renames: { p: "claude", m: "Sonnet 5.5", ask: "Snapshot diffs show a renamed file as a delete and an add. Detect renames.", says: "Renames are now detected with Git's similarity index at 50%, and the Receipt shows them as one row.", kept: "Kept · merged into main 7c1d2e0" },
    digest: { p: "claude", m: "Opus 5.5", ask: "Skill digests differ between Windows and macOS for the same files.", says: "The digest hashed paths with native separators. I normalised them to forward slashes before hashing.", fail: true },
    bench: { p: "claude", m: "Haiku 5.5", ask: "Benchmark the tokenizer on the three largest fixtures.", says: "This needs a bigger model for the long fixtures. I've asked to launch one.", req: "bench" },
    pricing: { p: "claude", m: "Fable 5.2", ask: "Rewrite the pricing page copy. Shorter, and say what each plan is for.", says: "Draft is ready except the hero. I need one decision first.", req: "pricing" },
    flash: { p: "codex", m: "gpt-6.3", ask: "The site flashes white on first load in dark mode.", says: "The theme script now runs before the stylesheet, so the first paint already has the right colours.", done: true },
  };

  function genericView(id) {
    const all = D.projects.flatMap((p) => p.threads).concat(S.newThreads);
    const t = all.find((x) => x.id === id) || { title: "Thread" };
    const g = GENERIC[id];
    const parts = [];
    if (t.fresh) {
      parts.push(V.userMsg(V.esc(t.text), " rise"));
      parts.push(V.runHead("claude", "Opus 5.5", "now"));
      parts.push(V.liveLine("Preparing a worktree from main", id, "0:02"));
    } else if (g) {
      parts.push(V.userMsg(g.ask));
      parts.push(V.runHead(g.p, g.m, "10:12"));
      parts.push(`<div class="prose"><p>${g.says}</p></div>`);
      if (g.land) parts.push(landing());
      if (g.live) parts.push(V.liveLine("Working", id, "9m 04s"));
      if (g.kept) parts.push(`<div class="req-done still">${ic("check-circle", 14, "pos")}<span>${g.kept}</span><span class="meta">by you · 2h ago</span></div>`);
      if (g.fail) parts.push(`<div class="landing"><div class="landing-head">${ic("x-circle", 16, "neg")}<b>Run finished · checks failed</b><span class="meta">14m ago</span></div><div class="landing-facts"><span>${ic("x-circle", 14, "neg")}<code>pnpm test</code> 2 of 214 failed</span><span>${ic("check-circle", 14, "pos")}<code>pnpm typecheck</code></span><span>2 files · +11 −4</span></div><div class="landing-act"><button class="btn btn-secondary btn-sm" data-act="noop">Show failures</button><button class="btn btn-quiet btn-sm" data-act="noop">Ask Opus to fix</button></div></div>`);
      if (g.req === "bench") parts.push(S.answers.bench ? `<div class="req-done">${ic("check", 14, "pos")}<span>Launch approved</span><span class="meta">${S.answers.bench.at} · by you</span></div>` : V.requestCard(S, { id: "bench", plain: "paid launch", icon: "coin", title: "Haiku 5.5 wants to launch a paid sub-agent", meta: "1m ago", why: "gpt-6.3 on your OpenAI API key, about $0.80 to $1.60. $10.80 is left of today's $25 limit.", scope: "Own worktree · read and write · counts toward spending limits", primary: "Approve launch", secondary: "Approve all from this run" }));
      if (g.req === "pricing") parts.push(S.answers.pricing ? `<div class="req-done">${ic("check", 14, "pos")}<span>Answered: ${S.answers.pricing.how === "once" ? "Pro" : "Team"}</span><span class="meta">${S.answers.pricing.at} · by you</span></div>` : V.requestCard(S, { id: "pricing", plain: "question", icon: "question", title: "Fable asks a question", meta: "6m ago", why: "The new pricing page can lead with one plan. Pro is what most people buy; Team is where the revenue grows. Which one should the hero highlight?", primary: "Pro", secondary: "Team" }));
      if (g.done) parts.push(`<div class="req-done still">${ic("check", 14, "t3")}<span>Run finished · 1 file · checks passed</span><span class="meta">yesterday</span></div>`);
    }
    const proj = D.projects.find((p) => p.threads.some((x) => x.id === id)) || D.projects[0];
    return {
      tb: V.toolbar(S, { left: `<span class="tb-title">${V.esc(t.title)}</span>${V.checkoutChip(t.fresh ? "new-thread-1" : id)}`, right: V.threadTools(S) }),
      conv: `<div class="conv"><div></div><div class="tl" data-scroll="tl-${id}"><div class="tl-in">${parts.join("")}</div></div>
        ${V.dock(S, { key: id, placeholder: t.fresh || g?.live ? "Queue a message, or steer now with Ctrl+Enter" : "Reply…", provider: g?.p || "claude", model: g?.m || "Opus 5.5", short: g?.m || "Opus", access: "Ask first", effort: "high", running: !!(t.fresh || g?.live), kids: 0, queue: [], sees: proj.id === "mw" ? "Sees AGENTS.md · 6 skills" : "Sees AGENTS.md, CLAUDE.md · 14 skills", billing: g?.p === "codex" ? "ChatGPT Pro subscription" : g?.m === "Fable 5.2" || g?.m === "Haiku 5.5" ? "Anthropic API key" : "Claude Max subscription" })}</div>`,
    };
  }

  function landing() {
    return `<div class="landing"><div class="landing-head">${ic("check-circle", 16, "pos")}<b>Run finished</b><span class="t3">4m 21s</span><span class="meta">1h ago</span></div>
      <div class="landing-facts"><span>${ic("check-circle", 14, "pos")}3 checks passed</span><span>3 files · +34 −9</span><span>${ic("flag", 14, "t3")}No risk flags</span></div>
      <div class="landing-act"><a class="btn btn-primary btn-sm" href="#/receipt">Review</a><span class="t3">Mythra ran the checks on Studio at 9:44</span></div></div>`;
  }

  /* ───────── Rendering ───────── */
  const app = document.getElementById("app");
  let shell = null;
  function ensureShell() {
    if (shell) return shell;
    app.innerHTML = `<div class="win" id="win" data-sidebar="shown"><aside class="sb" id="sb"></aside><div class="main"><header class="tb" id="tb"></header>
      <div class="body" id="body"><div class="conv-host" id="host"></div><aside class="panel" id="panel" data-open="false" aria-label="Side panel"><div class="panel-in" id="panel-in"></div></aside></div></div></div>`;
    shell = { win: app.querySelector("#win"), sb: app.querySelector("#sb"), tb: app.querySelector("#tb"), host: app.querySelector("#host"), panel: app.querySelector("#panel"), panelIn: app.querySelector("#panel-in") };
    return shell;
  }

  function viewFor() {
    switch (S.route) {
      case "new": return V.newThread(S);
      case "thread": return V.threadView(S);
      case "child": return V.childView(S, S.sub || "tests");
      case "launched": return V.launchedView(S);
      case "t": return genericView(S.sub);
      case "desk": return V.desk(S);
      case "receipt": return V.receipt(S);
      case "usage": return V.usage(S);
      case "settings": return V.settings(S, S.sub);
      case "project": return V.project(S, S.sub2);
      case "setup": return V.setup(S, S.sub);
      default: return V.threadView(S);
    }
  }

  const isThreadCtx = () => ["thread", "child", "launched", "t"].includes(S.route);

  function saveScroll() {
    document.querySelectorAll("[data-scroll]").forEach((el) => { S.scroll[el.dataset.scroll] = el.scrollTop; S.seenScroll[el.dataset.scroll] = true; });
  }
  function restoreScroll() {
    document.querySelectorAll("[data-scroll]").forEach((el) => {
      const k = el.dataset.scroll;
      if (S.seenScroll[k]) el.scrollTop = S.scroll[k];
      else if (/^(tl-|peek-|term|run-out)/.test(k)) el.scrollTop = el.scrollHeight;
    });
  }

  function render() {
    hideTip();
    if (S.route === "states") { shell = null; app.innerHTML = V.states(S); return; }
    const sh = ensureShell();
    saveScroll();
    const view = viewFor();
    const keepMark = S.route === "new" ? sh.host.querySelector(".ml") : null;
    const focusKey = document.activeElement?.dataset?.draft;
    sh.sb.innerHTML = V.sidebar(S);
    sh.tb.innerHTML = view.tb;
    sh.tb.classList.toggle("bare", !!view.page && S.route !== "receipt");
    sh.host.innerHTML = view.conv || `<div class="conv page-mode" data-scroll="page-${S.route}-${S.sub || ""}-${S.sub2 || ""}">${view.page}</div>`;
    if (keepMark) { const slot = sh.host.querySelector(".ml-slot"); if (slot) slot.replaceChildren(keepMark); }
    const P = S.panel;
    const open = isThreadCtx() && !!(P.run || P.term || P.peek);
    if (open) sh.panelIn.innerHTML = V.panel(S);
    sh.panel.dataset.open = String(open);
    applySidebar(open);
    restoreScroll();
    if (focusKey) { const f = sh.host.querySelector(`[data-draft="${focusKey}"]`) || document.querySelector(`[data-draft="${focusKey}"]`); if (f) { f.focus(); f.selectionStart = f.selectionEnd = f.value.length; } }
    initMark();
    autoGrow();
    S.badgePop = false; S.streamRun = false;
  }

  /* The conversation never gets narrower than 520 px: the sidebar slides away first. */
  function applySidebar(panelOpen) {
    const vw = window.innerWidth;
    const panelW = Math.min(560, Math.max(400, vw * 0.34));
    S.sidebarAuto = panelOpen && vw - 248 - panelW < 520;
    shell.win.dataset.sidebar = S.sidebar === "hidden" || S.sidebarAuto ? "hidden" : "shown";
  }
  window.addEventListener("resize", () => { if (shell) applySidebar(shell.panel.dataset.open === "true"); });

  function autoGrow() {
    document.querySelectorAll(".cz-field").forEach((t) => { if (t.tagName === "TEXTAREA") { t.style.height = "auto"; t.style.height = `${Math.min(t.scrollHeight + 2, window.innerHeight * 0.4)}px`; } });
  }

  /* ───────── The animated mark (port of legacy/brand/AnimatedMythraLogo.tsx) ───────── */
  const ASSEMBLE_MS = 1300;
  function initMark() {
    const host = document.querySelector(".ml-btn");
    if (!host || host.dataset.init) return;
    host.dataset.init = "1";
    const reduced = () => root.dataset.motion === "reduced";
    let assembled = reduced();
    let onScreen = true;
    const sync = () => host.toggleAttribute("data-idle", assembled && onScreen && document.visibilityState === "visible" && !reduced());
    if (!reduced()) {
      host.setAttribute("data-scattered", "");
      host.getBoundingClientRect();
      requestAnimationFrame(() => { host.removeAttribute("data-scattered"); setTimeout(() => { assembled = true; sync(); }, ASSEMBLE_MS); });
    }
    new IntersectionObserver((e) => { onScreen = e[e.length - 1].isIntersecting; sync(); }).observe(host);
    document.addEventListener("visibilitychange", sync);
    sync();
    let frame = 0, px = 0, py = 0;
    const setTilt = (rx, ry) => { host.style.setProperty("--ml-rx", rx); host.style.setProperty("--ml-ry", ry); };
    host.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") host.setAttribute("aria-pressed", "true"); });
    host.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") host.setAttribute("aria-pressed", "false"); cancelAnimationFrame(frame); frame = 0; setTilt("0deg", "0deg"); });
    host.addEventListener("pointermove", (e) => {
      if (reduced()) return;
      px = e.clientX; py = e.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = host.getBoundingClientRect();
        if (!r.width) return;
        const x = (px - r.left) / r.width - 0.5, y = (py - r.top) / r.height - 0.5;
        setTilt(`${(-y * 12).toFixed(2)}deg`, `${(x * 16).toFixed(2)}deg`);
      });
    });
    host.addEventListener("click", () => host.setAttribute("aria-pressed", String(host.getAttribute("aria-pressed") !== "true")));
  }

  /* ───────── Overlays: tooltip, popovers, palette, flash ───────── */
  let tipEl = null, tipTimer = 0, tipWarm = 0;
  function showTip(el, now) {
    hideTip();
    const text = el.dataset.tip;
    if (!text) return;
    const go = () => {
      tipEl = document.createElement("div");
      const hint = el.dataset.hint;
      tipEl.className = `tip${hint ? " multi" : ""}`;
      tipEl.innerHTML = `<span class="tip-l"><span>${V.esc(text)}</span>${el.dataset.kbd ? V.kbd(V.esc(el.dataset.kbd)) : ""}</span>${hint ? `<span class="tip-sub">${V.esc(hint)}</span>` : ""}`;
      document.body.appendChild(tipEl);
      const r = el.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
      let top = r.bottom + 6;
      if (top + t.height > innerHeight - 8) top = r.top - t.height - 6;
      const left = Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2));
      tipEl.style.top = `${top}px`;
      tipEl.style.left = `${left}px`;
      requestAnimationFrame(() => tipEl && tipEl.classList.add("show"));
      tipWarm = Date.now();
    };
    if (now || Date.now() - tipWarm < 400) go(); else tipTimer = setTimeout(go, 450);
  }
  function hideTip() { clearTimeout(tipTimer); if (tipEl) { tipEl.remove(); tipEl = null; tipWarm = Date.now(); } }

  let popEl = null, popTrigger = null;
  const WIDE = ["checkout", "sees", "followup", "criterion", "req-details", "brief"];
  function openPop(trigger) {
    const name = trigger.dataset.pop;
    if (popTrigger === trigger) { closePop(); return; }
    closePop();
    const make = V.POPS[name];
    if (!make) return;
    hideTip();
    popEl = document.createElement("div");
    popEl.className = `pop${WIDE.includes(name) ? " wide" : ""}`;
    popEl.setAttribute("role", "menu");
    popEl.innerHTML = make(S, trigger);
    document.body.appendChild(popEl);
    const r = trigger.getBoundingClientRect(), p = popEl.getBoundingClientRect();
    let top = r.bottom + 4;
    if (top + p.height > innerHeight - 8) { top = r.top - p.height - 4; popEl.classList.add("up"); }
    const left = Math.max(8, Math.min(innerWidth - p.width - 8, r.left));
    popEl.style.top = `${top}px`;
    popEl.style.left = `${left}px`;
    trigger.setAttribute("aria-expanded", "true");
    popTrigger = trigger;
    const first = popEl.querySelector(".mi:not([aria-disabled])");
    if (first && trigger.matches(":focus-visible")) first.focus();
  }
  function closePop() {
    if (popEl) popEl.remove();
    if (popTrigger) popTrigger.setAttribute("aria-expanded", "false");
    popEl = null; popTrigger = null;
  }

  let overlay = null;
  function openPalette(q = "") {
    closePop();
    S.palette = true; S.palQuery = q; S.palIndex = 0;
    drawPalette();
    const input = document.getElementById("pal-q");
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }
  function drawPalette() {
    if (!overlay) { overlay = document.createElement("div"); document.body.appendChild(overlay); }
    if (!S.palette) { overlay.innerHTML = ""; return; }
    const had = document.getElementById("pal-q");
    if (had) {
      // Keep the input (and its caret); redraw only the list.
      const tmp = document.createElement("div");
      tmp.innerHTML = V.palette(S);
      overlay.querySelector(".pal-list").replaceWith(tmp.querySelector(".pal-list"));
    } else overlay.innerHTML = V.palette(S);
    overlay.querySelector(".pal-item.is-active")?.scrollIntoView({ block: "nearest" });
  }
  function closePalette() { S.palette = false; drawPalette(); }
  function runPalette(i) {
    const it = S.palItems[i];
    if (!it) return;
    closePalette();
    if (it.go) location.hash = it.go;
    else if (it.act) act(it.act, document.body);
  }

  function flash(text, near) {
    const f = document.createElement("div");
    f.className = "flash";
    f.innerHTML = `${ic("external", 14)}<span>${V.esc(text)}</span>`;
    document.body.appendChild(f);
    const r = near ? near.getBoundingClientRect() : { left: innerWidth / 2, bottom: innerHeight / 2 };
    f.style.left = `${Math.min(innerWidth - 300, r.left)}px`;
    f.style.top = `${r.bottom + 8}px`;
    setTimeout(() => f.remove(), 2200);
  }

  /* ───────── Actions ───────── */
  const later = (ms, fn) => setTimeout(fn, root.dataset.motion === "reduced" ? 0 : ms);

  function answer(id, how) {
    const cards = document.querySelectorAll(`.req[data-req="${id}"], .dcard`);
    cards.forEach((c) => c.classList.add("folding"));
    later(200, () => {
      S.answers[id] = { how, at: "10:46" };
      if (id === "tests") S.status.tests = how === "deny" ? "idle" : "run";
      S.badgePop = true;
      render();
    });
  }

  function startRun() {
    if (!isThreadCtx()) { location.hash = "#/thread"; }
    S.run = "preparing";
    S.outputCleared = false;
    S.panel.run = true; S.panel.peek = null;
    render();
    later(1100, () => {
      if (S.run !== "preparing") return;
      S.run = "running"; S.runStart[S.ctx] = Date.now(); S.streamRun = true;
      render();
    });
  }

  function send(key, steer) {
    const t = document.querySelector(`[data-draft="${key}"]`);
    const text = (t ? t.value : S.drafts[key] || "").trim();
    if (!text) { t?.focus(); return; }
    S.drafts[key] = "";
    if (key === "new") {
      const id = `n${S.newThreads.length + 1}`;
      S.newThreads.unshift({ id, project: "mc", title: text.length > 48 ? `${text.slice(0, 46)}…` : text, text, status: "run", age: "now", fresh: true });
      location.hash = `#/t/${id}`;
      return;
    }
    if (key === "main" && !steer && !S.stopped.main) {
      (S.queue.main = S.queue.main || []).forEach((m) => { m.fresh = false; });
      S.queue.main.push({ text, fresh: true });
    } else {
      (S.sent[key] = S.sent[key] || []).push(steer ? `${text}` : text);
    }
    render();
  }

  function act(name, el, ev) {
    const d = el.dataset || {};
    switch (name) {
      case "palette": openPalette(); break;
      case "close-palette": closePalette(); break;
      case "new-thread": location.hash = "#/new"; break;
      case "toggle-sidebar": S.sidebar = S.sidebar === "hidden" || S.sidebarAuto ? "shown" : "hidden"; if (S.sidebar === "shown" && S.sidebarAuto) { S.panel.run = S.panel.term = false; S.panel.peek = null; } render(); break;
      case "fold": ev?.stopPropagation(); S.folded[d.id] = !S.folded[d.id]; render(); break;
      case "toggle-term":
        if (!isThreadCtx()) return;
        S.panel.term = !S.panel.term; if (S.panel.term) S.panel.peek = null; render(); break;
      case "run-start": startRun(); break;
      case "run-restart": S.run = "idle"; startRun(); break;
      case "run-stop": S.run = "stopped"; render(); break;
      case "run-show": S.panel.run = !S.panel.run || !!S.panel.peek; S.panel.peek = null; render(); break;
      case "hide-run": S.panel.run = false; render(); break;
      case "unfold": S.panel.peek = null; if (d.pane === "run") S.panel.run = true; if (d.pane === "term") S.panel.term = true; render(); break;
      case "close-peek": S.panel.peek = null; render(); break;
      case "peek":
        if (ev && (ev.ctrlKey || ev.metaKey)) { location.hash = `#/child/${d.id}`; return; }
        if (S.route !== "thread") { location.hash = `#/thread/peek/${d.id}`; return; }
        S.panel.peek = S.panel.peek === d.id ? null : d.id; render(); break;
      case "copy-output": flash("Copied 13 lines", el); break;
      case "clear-output": S.outputCleared = true; render(); break;
      case "open-link": flash("Opened http://localhost:5173 in your browser", el); break;
      case "focus-peek-req": { const r = document.querySelector(".panel .req"); if (r) { r.scrollIntoView({ block: "nearest", behavior: "smooth" }); r.focus({ preventScroll: true }); r.classList.remove("nudge"); void r.offsetWidth; r.classList.add("nudge"); } break; }
      case "undo-keep": S.receipt.kept = false; render(); break;
      case "strip-toggle": S.stripOpen = !S.stripOpen; render(); break;
      case "toggle-open": S.open[d.key] = !S.open[d.key]; render(); break;
      case "answer": answer(d.req, d.how); break;
      case "send": send(d.key); break;
      case "stop": S.stopped.main = true; S.status.queue = "idle"; S.status.audit = "idle"; S.status.tests = "idle"; render(); break;
      case "voice":
        if (S.voice.state === "recording" && S.voice.key === d.key) { act("voice-stop", el); break; }
        S.voice = { key: d.key, state: "recording", at: Date.now() }; render(); break;
      case "voice-stop":
        S.voice.state = "transcribing"; render();
        later(900, () => { const k = S.voice.key; S.drafts[k] = `${(S.drafts[k] || "").trim()} Check the tray count after the restart too.`.trim(); S.voice = { key: null, state: "idle" }; render(); document.querySelector(`[data-draft="${k}"]`)?.focus(); });
        break;
      case "q-remove": S.queue.main.splice(+d.i, 1); render(); break;
      case "q-edit": { const m = S.queue.main.splice(+d.i, 1)[0]; S.drafts.main = m.text; render(); document.querySelector('[data-draft="main"]')?.focus(); break; }
      case "cancel-followup": S.fuCancelled = true; render(); break;
      case "desk-sel": S.desk.sel = +d.i; render(); break;
      case "desk-open": { const it = document.querySelector(".dcard .open"); if (it) location.hash = it.getAttribute("href"); break; }
      case "pick-attempt": S.receipt.sel = d.att; S.receipt.kept = false; render(); break;
      case "rerun-b":
        S.receipt.b = "running"; render();
        later(1600, () => { S.receipt.b = "fresh-anim"; render(); later(1400, () => { S.receipt.b = "fresh"; }); });
        break;
      case "keep": S.receipt.kept = true; render(); break;
      case "signoff": S.receipt.signed = true; render(); break;
      case "usage-table": S.usageTable = !S.usageTable; render(); break;
      case "set-app": S.appearance[d.key] = d.val; applyAppearance(true); render(); break;
      case "reset-app": S.appearance = { modeSetting: "system", theme: "mythra", accent: "orange", uiFont: "system", codeFont: "cascadia-mono", textSize: "14", density: "default", motion: "system" }; applyAppearance(true); render(); break;
      case "toggle-switch": el.setAttribute("aria-checked", String(el.getAttribute("aria-checked") !== "true")); break;
      case "toggle-check": el.setAttribute("aria-checked", String(el.getAttribute("aria-checked") !== "true")); el.closest("tr")?.classList.toggle("off"); break;
      case "open-instr": S.instrFile = d.file; render(); break;
      case "relay-sync": S.relaySyncing = true; render(); later(1200, () => { S.relaySyncing = false; S.relaySynced = true; render(); }); break;
      case "finish-setup":
        if (!S.extraProjects.length) S.extraProjects.push({ id: "rs", machine: "studio", name: "relay-site", mono: "rs", path: "C:\\dev\\relay-site", open: true, threads: [] });
        location.hash = "#/new"; break;
      default: break;
    }
  }

  /* ───────── Events ───────── */
  document.addEventListener("click", (e) => {
    const palItem = e.target.closest("[data-pal]");
    if (palItem) { runPalette(+palItem.dataset.pal); return; }
    if (popEl && !e.target.closest(".pop") && !e.target.closest("[data-pop]")) closePop();
    const link = e.target.closest(".olink");
    if (link) { flash(/^https?:/.test(link.dataset.href) ? `Opened ${link.dataset.href} in your browser` : `Opened ${link.dataset.href} in your editor`, link); return; }
    const pop = e.target.closest("[data-pop]");
    if (pop && !e.target.closest(".pop")) { e.preventDefault(); openPop(pop); return; }
    const a = e.target.closest("[data-act]");
    if (a) {
      if (a.getAttribute("aria-disabled") === "true") return;
      e.preventDefault();
      const inPop = !!a.closest(".pop");
      act(a.dataset.act, a, e);
      if (inPop) closePop();
      return;
    }
    const go = e.target.closest("[data-go]");
    if (go) { e.preventDefault(); if (popEl) closePop(); if (location.hash === go.dataset.go) render(); else location.hash = go.dataset.go; return; }
    const bar = e.target.closest("a[href^='#']");
    if (bar && popEl) closePop();
  });

  document.addEventListener("pointerover", (e) => {
    const t = e.target.closest("[data-tip]");
    if (!t || t.contains(e.relatedTarget)) return;
    if (popTrigger && popTrigger === t) return;
    showTip(t);
  });
  document.addEventListener("pointerout", (e) => { const t = e.target.closest("[data-tip]"); if (t && !t.contains(e.relatedTarget)) hideTip(); });
  document.addEventListener("pointerdown", hideTip);
  document.addEventListener("scroll", () => { hideTip(); }, true);
  document.addEventListener("focusin", (e) => { const t = e.target.closest?.("[data-tip]"); if (t && t.matches(":focus-visible")) showTip(t); });
  document.addEventListener("focusout", hideTip);

  document.addEventListener("input", (e) => {
    if (e.target.id === "pal-q") { S.palQuery = e.target.value; S.palIndex = 0; drawPalette(); return; }
    if (e.target.dataset.draft) { S.drafts[e.target.dataset.draft] = e.target.value; autoGrow(); }
  });

  /* Usage chart hover */
  document.addEventListener("pointermove", (e) => {
    const hit = e.target.closest?.("[data-bar]");
    const chart = document.querySelector("[data-chart]");
    if (!chart) return;
    const tipBox = chart.querySelector(".chart-tip");
    if (!hit) { tipBox.hidden = true; return; }
    const d = D.usage.days[+hit.dataset.bar];
    const runs = [9, 14, 4, 8, 22, 26, 31][+hit.dataset.bar];
    tipBox.innerHTML = `<b>${d.d} ${d.n} December</b>$${d.v.toFixed(2)} estimated · ${runs} API runs`;
    const cr = chart.getBoundingClientRect(), hr = hit.getBoundingClientRect();
    tipBox.style.left = `${hr.left - cr.left + hr.width / 2}px`;
    tipBox.style.top = `${Math.max(0, (hit.nextElementSibling?.getBoundingClientRect().top || hr.top) - cr.top)}px`;
    tipBox.hidden = false;
  });

  const editable = (el) => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  const threadRows = () => [...document.querySelectorAll(".sb .row.thr, .sb .row.kid")];

  document.addEventListener("keydown", (e) => {
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    const inField = editable(document.activeElement);

    if (S.palette) {
      if (k === "Escape") { e.preventDefault(); closePalette(); return; }
      if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); const n = S.palItems.length; S.palIndex = (S.palIndex + (k === "ArrowDown" ? 1 : n - 1)) % Math.max(1, n); drawPalette(); return; }
      if (k === "Enter") { e.preventDefault(); runPalette(S.palIndex); return; }
      return;
    }
    if (k === "Escape") {
      if (popEl) { closePop(); return; }
      if (S.panel.peek && isThreadCtx()) { S.panel.peek = null; render(); return; }
      if (inField) document.activeElement.blur();
      return;
    }
    if (ctrl && k.toLowerCase() === "k") { e.preventDefault(); openPalette(); return; }
    if (ctrl && k.toLowerCase() === "b") { e.preventDefault(); act("toggle-sidebar", document.body); return; }
    if (ctrl && k === "\\") { e.preventDefault(); if (!isThreadCtx()) return; const P = S.panel; if (P.run || P.term || P.peek) { S.lastPanel = { ...P }; P.run = P.term = false; P.peek = null; } else Object.assign(P, S.lastPanel || { run: true }); render(); return; }
    if (ctrl && k === "1") { e.preventDefault(); location.hash = "#/desk"; return; }
    if (ctrl && e.shiftKey && k.toLowerCase() === "n") { e.preventDefault(); location.hash = "#/setup/folder"; return; }
    if (ctrl && k.toLowerCase() === "n") { e.preventDefault(); location.hash = "#/new"; return; }
    if (ctrl && k === ",") { e.preventDefault(); location.hash = "#/settings/general"; return; }
    if (ctrl && (k === "`" || e.code === "Backquote")) { e.preventDefault(); act("toggle-term", document.body); return; }
    if (k === "F5") { e.preventDefault(); if (e.shiftKey) act("run-stop", document.body); else if (S.run === "running") act("run-restart", document.body); else act("run-start", document.body); return; }
    if (ctrl && k === ".") { e.preventDefault(); if (S.route === "thread") act("stop", document.body); return; }
    if (e.altKey && (k === "ArrowLeft" || k === "ArrowRight")) { e.preventDefault(); k === "ArrowLeft" ? history.back() : history.forward(); return; }
    if (e.altKey && (k === "ArrowUp" || k === "ArrowDown")) {
      e.preventDefault();
      let rows = threadRows();
      if (e.shiftKey) rows = rows.filter((r) => r.querySelector(".dot-needs"));
      if (!rows.length) return;
      const cur = rows.findIndex((r) => r.classList.contains("is-selected"));
      const next = rows[(cur + (k === "ArrowDown" ? 1 : -1) + rows.length) % rows.length];
      location.hash = next.dataset.go;
      return;
    }
    if (ctrl && k === "Enter") {
      if (inField && document.activeElement.dataset.draft) { e.preventDefault(); send(document.activeElement.dataset.draft, true); return; }
      const card = document.querySelector(".dcard .btn-primary, .req .btn-primary[data-act='answer']");
      if (card) { e.preventDefault(); card.click(); return; }
      if (S.route === "receipt" && !S.receipt.kept) { e.preventDefault(); act("keep", document.body); }
      return;
    }
    if (ctrl && k === "Backspace" && !inField) {
      const deny = document.querySelector(".dcard [data-how='deny'], .req [data-how='deny']");
      if (deny) { e.preventDefault(); deny.click(); }
      return;
    }
    if (inField) {
      if (k === "Enter" && !e.shiftKey && document.activeElement.dataset.draft) { e.preventDefault(); send(document.activeElement.dataset.draft); }
      return;
    }
    if ((k === "Enter" || k === " ") && document.activeElement?.matches("[data-kbd-nav]")) { e.preventDefault(); document.activeElement.click(); return; }
    if (S.route === "desk" && (k === "j" || k === "k" || k === "ArrowDown" || k === "ArrowUp")) {
      e.preventDefault();
      const n = S.needsCount();
      if (!n) return;
      S.desk.sel = (S.desk.sel + (k === "j" || k === "ArrowDown" ? 1 : n - 1)) % n;
      render();
      return;
    }
    if (S.route === "desk" && k === "Enter") { act("desk-open", document.body); return; }
    if (S.route === "receipt" && (k === "ArrowLeft" || k === "ArrowRight")) { S.receipt.sel = k === "ArrowLeft" ? "A" : "B"; S.receipt.kept = false; render(); }
  });

  /* Live timers: only text that the engine would report changes; nothing re-renders. */
  setInterval(() => {
    document.querySelectorAll('[data-elapsed="run"]').forEach((n) => { n.textContent = S.fmtRun(); });
    if (S.voice.state === "recording") document.querySelectorAll('[data-elapsed="voice"]').forEach((n) => { const s = Math.floor((Date.now() - (S.voice.at || Date.now())) / 1000) + 3; n.textContent = `0:${String(s).padStart(2, "0")}`; });
  }, 1000);

  window.addEventListener("hashchange", applyRoute);
  applyAppearance();
  applyRoute();
})();

/* Mythra Code 2.0 · round 3.2 · the prototype's state, selectors, render loop, actions and keyboard.
 * One state object; every change goes through render(), which morphs seven regions. Layout changes
 * pass flip: "layout", content changes inside a list pass flip: "local" (core.js). */
(function () {
  "use strict";
  const root = document.documentElement;
  const $ = (s) => document.querySelector(s);
  const app = $("#app");
  const NOW = Date.now();

  /* ───────── URL: #/thread/queue?drawer=run&phase=asking … (flags exist so every shot is a URL) ───────── */
  const hash = location.hash.replace(/^#\/?/, "");
  const [path, query] = hash.split("?");
  const parts = (path || "thread/queue").split("/");
  const q = new URLSearchParams(query || "");
  MC.still = root.hasAttribute("data-still");
  MC.slow = +(q.get("slow") || 1);

  /* The main thread's story. Its sub-agents run on their own; only Opus's own request is yours. */
  function phase(p) {
    const D = { req: "none", over: {}, at: {}, all: false, p3: false, sent: false, p4: false, checks: null, landed: false, follow: "waiting", queue: true };
    if (p === "asking") D.req = "pending";
    if (p === "allowed") D.req = "allowed";
    if (p === "done") Object.assign(D, { req: "allowed", all: true });
    if (p === "checks") Object.assign(D, { req: "allowed", all: true, p3: true, sent: true, p4: true, checks: ["pass", "pass", "run"] });
    if (p === "landed") Object.assign(D, { req: "allowed", all: true, p3: true, sent: true, p4: true, checks: ["pass", "pass", "pass"], landed: true, follow: "started" });
    return D;
  }
  function loadAppearance() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("mythra-r3-appearance") || "{}"); } catch (e) { saved = {}; }
    const A = Object.assign({ modePref: "system", theme: "mythra", accent: "orange", uiFont: "segoe-var", codeFont: "cascadia-mono", text: 15, density: "default", motion: "system" }, saved);
    const map = { mode: "modePref", theme: "theme", accent: "accent", font: "uiFont", code: "codeFont", text: "text", density: "density", motion: "motion" };
    for (const [k, f] of Object.entries(map)) if (q.get(k)) A[f] = f === "text" ? +q.get(k) : q.get(k);
    return A;
  }
  /* The Agents panel stays where you left it, across threads and restarts (rule 21). The real app
   * starts with it hidden; the prototype starts with it open, as if you had opened it earlier. */
  const AGENTS_KEY = "mythra-r31-agents";
  function loadAgentsOpen() {
    if (q.get("agents")) return q.get("agents") === "1";
    try { const v = localStorage.getItem(AGENTS_KEY); if (v !== null) return v === "1"; } catch (e) { /* file:// may refuse */ }
    return true;
  }

  const layerQ = q.get("layer");
  /* "Desk" is called Inbox in the UI (decisions/0008 §6); the old URL still works. */
  const routeName = parts[0] === "inbox" ? "desk" : parts[0] || "thread";
  const S = {
    route: { name: routeName, id: parts[1] || (routeName === "thread" ? "queue" : undefined) },
    sbPref: q.get("sidebar") === "0" ? "closed" : "open",
    sb: "open", peek: false, narrow: false, agentsOver: false,
    agentsOpen: loadAgentsOpen(),
    drawers: {},       // per thread: { open, tab: "run" | "t<id>" }
    drawerH: 0,        // 0: the default height (a token); a drag sets pixels
    layer: layerQ || null,
    settings: (layerQ === "settings" && q.get("sec")) || "general",
    projectId: "mc",
    projectSec: (layerQ === "project" && q.get("sec")) || "instructions",
    layerSel: q.get("sel") || "project",
    setupStep: +(q.get("step") || 0),
    pop: q.get("pop") || null,
    palette: q.get("palette") === "1", palQ: q.get("pq") || "", palSel: 0,
    run: q.get("run") || "running", runStart: NOW - 253000, runLines: 99, runAt: "queue",
    effort: "High",
    term: q.get("terms") === "2" ? { tabs: [{ id: 1, shell: "pwsh" }, { id: 2, shell: "bash" }], active: 1 } : { tabs: [{ id: 1, shell: "pwsh" }], active: 0 },
    demo: phase(q.get("phase") || "running"),
    worklog: q.get("log") === "1" ? { "thread/queue": true } : {}, // view key → its work log is open or closed
    recOpen: { queue: q.get("rec") === "1" },   // a thread's "Started 12 agents" record, unfolded
    finOpen: { [q.get("fin") || ""]: true },    // a group's finished agents in the panel, unfolded
    reqDetails: q.get("details") === "1",
    deskSel: +(q.get("desksel") || 0), deskGone: [],
    rsel: q.get("rsel") || "A",
    collapsed: {},
    states: q.get("states") || null,
    newProject: "mc",
    ap: loadAppearance(),
    threadStart: NOW - 192000,
    os: q.get("os") || "win",
    freshWorking: false,
    nav: null,         // "push" | "pop": the direction of the navigation being drawn
    scrollMem: {},     // view key → where you were, so "back" returns to the same place
    openedFrom: null,  // "panel" or "thread": where a sub-agent was opened, so Back returns focus there
    came: null,        // the sub-agent you just came back from
    /* round 3.2 */
    lb: q.get("lb") ? { id: q.get("lb"), tab: q.get("lbtab") || "preview", thread: parts[1] || "hero" } : null, // the full-size view
    visLoading: q.get("vis") === "loading",
    copied: null,      // a visual just copied: its button says so for a moment
    toast: null,
    titles: { on: q.get("titles") !== "0", model: q.get("tmodel") || "auto" },
    closeAction: q.get("close") || "quit", // When I close the window: quit (default) | tray
    dialog: q.get("dialog") || null,      // "quit": agents are working, stop them and quit?
    guide: q.get("guide") !== "filled" ? "" : "Use gpt-6.3 for code review and for a second opinion on a plan.\nUse Haiku 5.5 for quick searches and for reading logs.\nKeep Opus for anything that edits more than a few files.",
    inboxClear: q.get("inbox") === "clear",
  };
  if (S.route.name === "thread" && S.route.id === "dedupe") S.route = { name: "receipt" };
  if (q.get("pins") === "1") root.setAttribute("data-show-pin-acts", "");
  if (q.get("drawer")) S.drawers[viewKeyOf(S.route)] = { open: true, tab: q.get("drawer") === "term" ? `t${S.term.tabs[S.term.active].id}` : "run" };
  window.__S = S; // for the capture scripts

  function viewKeyOf(r) { return `${r.name}/${r.id || ""}`; }

  /* ───────── Selectors ───────── */
  const MS = (window.MS = {});
  const pad = (n) => String(n).padStart(2, "0");
  MS.fmt = (sec) => (sec < 60 ? `${Math.floor(sec)}s` : `${Math.floor(sec / 60)}m ${pad(Math.floor(sec % 60))}s`);
  /* Coarse time for lists of agents: it changes once a minute, so ten rows never tick together. */
  MS.short = (sec) => (sec < 60 ? `${Math.max(1, Math.floor(sec))}s` : `${Math.floor(sec / 60)}m`);
  const since = (t) => Math.max(0, Math.floor((MC.now() - t) / 1000));
  MS.isThread = (S) => S.route.name === "thread" || S.route.name === "agent";
  MS.runState = (S) => (S.route.name === "thread" && S.route.id === S.runAt ? S.run : "idle");
  MS.runTime = (S) => { const s = since(S.runStart); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
  MS.threadTime = (S) => MS.fmt(since(S.threadStart));
  MS.find = (id) => {
    for (const p of MD.projects) {
      const t = p.threads.find((x) => x.id === id);
      if (t) return { p, t };
    }
    return { p: MD.projects[0], t: MD.projects[0].threads[0] };
  };
  MS.rowIndex = (t) => { for (const p of MD.projects) { const i = p.threads.indexOf(t); if (i >= 0) return i; } return 0; };

  /* Sub-agents */
  MS.agentState = (S, id) => {
    const a = MD.agents[id];
    if (a.parent === "queue") {
      if (S.demo.over[id]) return S.demo.over[id];
      if (S.demo.all) return a.state === "stopped" ? "stopped" : "done";
    }
    return a.state;
  };
  MS.active = (st) => st === "run" || st === "wait" || st === "queued";
  MS.agentSecs = (S, id) => {
    const a = MD.agents[id];
    const st = MS.agentState(S, id);
    if (st === "done" || st === "stopped") return a.took || 64;
    if (S.demo.at[id]) return since(S.demo.at[id]);
    return since(NOW - a.started * 1000);
  };
  MS.agentNow = (S, id) => {
    const a = MD.agents[id];
    const st = MS.agentState(S, id);
    if (st === "done") return a.parent === "queue" && S.demo.all ? "Finished: Opus has the result" : a.now;
    if (st === "run" && a.state === "queued") return "Starting";
    if (st === "run" && a.state === "wait") return "Running crash-write tests";
    return a.now;
  };
  MS.counts = (S, parent) => {
    const c = { run: 0, wait: 0, queued: 0, done: 0, stopped: 0 };
    for (const id of MD.agentsOf[parent] || []) c[MS.agentState(S, id)]++;
    return c;
  };
  /* The Agents panel's groups: one per parent thread with agents still at work, in sidebar order.
   * A group whose agents have all finished stays until its thread lands, folded to one line. */
  MS.groups = (S) => {
    const out = [];
    for (const p of MD.projects) for (const t of p.threads) {
      const ids = MD.agentsOf[t.id];
      if (!ids) continue;
      const active = ids.filter((id) => MS.active(MS.agentState(S, id)));
      const finished = ids.filter((id) => !MS.active(MS.agentState(S, id)));
      if (!active.length && (t.id !== "queue" || S.demo.landed)) continue;
      out.push({ p, t, active, finished });
    }
    return out;
  };
  /* Each view keeps its own work log open or closed: a thread's starts closed, an agent's open. */
  MS.logOpen = (S) => { const k = viewKeyOf(S.route); return k in S.worklog ? S.worklog[k] : S.route.name === "agent"; };
  MS.activeCount = (S) => MS.groups(S).reduce((n, g) => n + g.active.length, 0);
  MS.workingCount = (S) => MS.groups(S).reduce((n, g) => n + g.active.filter((id) => MS.agentState(S, id) !== "queued").length, 0);
  /* What a thread's agent answered for its sub-agents: the requests you never saw (rule 17). */
  MS.handled = (S, parent) => MD.handled.concat(S.demo.over.crash ? [{ ok: true, what: "pnpm vitest run crash-write", who: "crash", at: "10:49" }] : []).filter((h) => MD.agents[h.who].parent === parent);

  MS.status = (S, id) => {
    if (id === "queue") return S.demo.landed ? "review" : S.demo.req === "pending" ? "needs" : "run";
    if (id === "docs") return S.demo.follow === "started" ? "run" : "queued";
    if (S.deskGone.includes(id)) return "run";
    return MS.find(id).t.status;
  };
  MS.age = (S, t) => (t.id === "queue" && S.demo.landed ? "now" : t.age);
  MS.criteria = (S) => [{ s: "pass" }, { s: S.demo.landed ? "pass" : "unverified" }];
  MS.liveLine = (S) => {
    const D = S.demo;
    if (D.landed || D.checks) return null;
    const c = MS.counts(S, "queue");
    const left = c.run + c.wait + c.queued;
    if (left) return { text: `Waiting on ${left} agent${left > 1 ? "s" : ""}` };
    if (!D.p3 || D.sent) return { text: "Working" };
    return null;
  };
  const answer = (id) => `<button class="btn key lg" data-act="desk-answer" data-id="${id}" data-tip="Allow once" data-kbd="Ctrl+Enter">Allow once</button><button class="btn lg" data-act="desk-answer" data-id="${id}">Allow for this thread</button><button class="btn ghost lg" data-act="desk-answer" data-id="${id}" data-tip="Deny" data-kbd="Ctrl+Backspace">Deny</button>`;
  /* The Desk lists what needs you. A sub-agent never needs you: its parent answers it (rule 17). */
  MS.deskItems = (S) => {
    if (S.inboxClear) return { needs: [], failed: [], review: [], running: 3, follow: 1 };
    const needs = [];
    const R = MD.thread.request;
    if (S.demo.req === "pending") needs.push({ id: "queue-req", kind: "request", who: "Opus", what: R.verb, where: "mythra-code › Queue entries survive an engine restart", age: "now", glyph: "needs", thread: "queue", why: R.why, cmd: R.cmd, cwd: R.cwd, actions: `<button class="btn key lg" data-act="allow" data-tip="Allow once" data-kbd="Ctrl+Enter">Allow once</button><button class="btn lg" data-act="allow">Allow for this thread</button><button class="btn ghost lg" data-act="deny" data-tip="Deny" data-kbd="Ctrl+Backspace">Deny</button>` });
    if (!S.deskGone.includes("bench")) needs.push({ id: "bench", kind: "request", who: "Opus", what: "wants to edit 3 files", where: "agent-relay › Benchmark tokenizer", age: "1m", glyph: "needs", thread: "bench", why: "To keep the fastest tokenizer variant and remove the other two.", files: ["M  src/tokenize/index.ts", "D  src/tokenize/regex.ts", "D  src/tokenize/split.ts"], actions: answer("bench") });
    if (!S.deskGone.includes("pricing")) needs.push({ id: "pricing", kind: "request", who: "Opus", what: "has a question", where: "mythra-web › Pricing page copy", age: "6m", glyph: "needs", thread: "pricing", why: "The page lists three plans. Which one should be highlighted as the default?", actions: ["Pro", "Team", "None"].map((x) => `<button class="btn lg" data-act="desk-answer" data-id="pricing">${x}</button>`).join("") });
    const failed = [{ id: "digest", who: "Skill digest mismatch on Windows paths", what: "pnpm test -- digest: 2 of 31 failed", where: "agent-relay", age: "14m", glyph: "fail", thread: "digest" }];
    const review = [];
    if (S.demo.landed) review.push({ id: "queue", who: "Queue entries survive an engine restart", what: "Done when 2 of 2 met · 4 files", where: "mythra-code", age: "now", glyph: "review", thread: "queue" });
    review.push({ id: "dedupe", who: "Prevent duplicate sends on reconnect", what: "2 attempts ready, 1 running", where: "mythra-code", age: "7m", glyph: "review", thread: "dedupe" });
    review.push({ id: "tray", who: "Tray counts only what needs you", what: "Done when 1 of 1 met · 3 files", where: "mythra-code", age: "1h", glyph: "review", thread: "tray" });
    return { needs, failed, review, running: 3, follow: S.demo.follow === "started" ? 0 : 1 };
  };
  MS.working = (S) => {
    const out = [];
    for (const p of MD.projects) for (const t of p.threads) {
      /* Everything quitting would stop: a running thread's agent, and any sub-agent that is
       * working, waiting or queued, even under a thread that is waiting on you. */
      const self = MS.status(S, t.id) === "run";
      const subs = (MD.agentsOf[t.id] || []).filter((id) => MS.active(MS.agentState(S, id))).length;
      if (self || subs) out.push({ t, self, subs });
    }
    return out;
  };
  MS.deskCount = (S) => MS.deskItems(S).needs.length;
  MS.deskSummary = (D) => [D.needs.length && `${D.needs.length} need${D.needs.length === 1 ? "s" : ""} you`, D.failed.length && `${D.failed.length} failed check`, D.review.length && `${D.review.length} ready to review`].filter(Boolean).join(" · ");
  MS.deskFlat = (S) => { const D = MS.deskItems(S); return [...D.needs, ...D.failed, ...D.review]; };

  const ic = (n, s) => MI.ic(n, s);
  MS.paletteItems = (S) => {
    const all = [];
    const add = (group, key, icon, label, sub, act, id, kbd) => all.push({ group, key, icon, label, sub, act, id, kbd });
    for (const id of ["queue", "dedupe", "digest", "bench", "pricing", "tray"]) {
      const { p, t } = MS.find(id);
      add("Threads", `t-${id}`, MV.glyph(MS.status(S, id)), t.title, p.name, id === "dedupe" ? "receipt" : "open", id);
    }
    for (const g of MS.groups(S)) for (const id of g.active) add("Agents", `a-${id}`, MV.glyph(MS.agentState(S, id) === "run" ? "run" : "queued"), MD.agents[id].title, `for ${g.t.title}`, "agent", id);
    add("Actions", "new", ic("compose"), "New thread", "", "new", "", "Ctrl+N");
    add("Actions", "desk", ic("inbox"), "Open the Inbox", `${MS.deskCount(S)} waiting on you`, "desk", "", "Ctrl+1");
    add("Actions", "agents", ic("agents"), S.agentsOpen ? "Hide agents" : "Show agents", `${MS.activeCount(S)} at work`, "toggle-agents", "", "Ctrl+Shift+A");
    if (S.route.name === "thread") add("Actions", "run", ic("play"), MS.runState(S) === "running" ? "Restart pnpm dev" : "Run pnpm dev", MS.find(S.route.id).p.name, MS.runState(S) === "running" ? "run-restart" : "run", "", "F5");
    if (MS.isThread(S)) add("Actions", "term", ic("terminal"), "Open a terminal", "", "terminal", "", "Ctrl+`");
    add("Actions", "sidebar", ic("sidebar"), S.sb === "open" ? "Hide the sidebar" : "Show the sidebar", "", "sidebar", "", "Ctrl+B");
    add("Actions", "mode", ic(root.dataset.mode === "dark" ? "sun" : "moon"), root.dataset.mode === "dark" ? "Switch to light mode" : "Switch to dark mode", "", `ap:mode:${root.dataset.mode === "dark" ? "light" : "dark"}`, "");
    add("Actions", "settings", ic("gear"), "Settings", "", "settings", "", "Ctrl+,");
    add("Actions", "usage", ic("gauge"), "Usage", "$14.20 today", "usage", "");
    add("Actions", "add", ic("folder-plus"), "Add a project", "", "add-project", "");
    for (const p of MD.projects) add("Projects", `p-${p.id}`, MV.tile(p), p.name, p.path, "project", p.id);
    const qq = S.palQ.trim().toLowerCase();
    if (!qq) return all.filter((x) => x.group === "Threads" || x.group === "Projects" || (x.group === "Actions" && ["new", "desk", "agents", "run", "term", "settings"].includes(x.key)));
    return all.filter((x) => x.label.toLowerCase().includes(qq) || (x.sub || "").toLowerCase().includes(qq)).map((x) => {
      const i = x.label.toLowerCase().indexOf(qq);
      return i < 0 ? x : { ...x, label: `${MC.esc(x.label.slice(0, i))}<mark>${MC.esc(x.label.slice(i, i + qq.length))}</mark>${MC.esc(x.label.slice(i + qq.length))}` };
    });
  };

  /* The drawer (Run and Terminal) belongs to the thread on screen: each thread remembers its own. */
  MS.drawer = (S) => {
    if (!MS.isThread(S) || S.states === "loading") return { open: false, tab: "run" };
    const d = S.drawers[viewKeyOf(S.route)] || { open: false, tab: "run" };
    // A sub-agent has no Run of its own (that is its thread's app): its drawer is the terminal.
    return S.route.name === "agent" && d.tab === "run" ? { ...d, tab: `t${S.term.tabs[S.term.active].id}` } : d;
  };

  /* ───────── Appearance ───────── */
  function applyAppearance(save) {
    const A = S.ap;
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const mode = A.modePref === "system" ? (dark ? "dark" : "light") : A.modePref;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    Object.assign(root.dataset, {
      mode, theme: A.theme, accent: A.accent, density: A.density, uiFont: A.uiFont, codeFont: A.codeFont, textSize: String(A.text),
      motion: A.motion === "system" ? (reduced ? "reduced" : "full") : A.motion,
    });
    MC.readTokens();
    if (save) try { localStorage.setItem("mythra-r3-appearance", JSON.stringify(A)); } catch (e) { /* file:// may refuse */ }
  }

  /* ───────── Render ───────── */
  const view = () => (S.route.name === "new" ? MV.newThread(S) : S.route.name === "desk" ? MV.desk(S) : S.route.name === "receipt" ? MV.receipt(S) : S.route.name === "usage" ? MV.usage(S) : S.route.name === "agent" ? MV.agentThread(S) : MV.thread(S));
  const regions = [
    ["sidebar", () => MV.sidebar(S)],
    ["toolbar", () => MV.toolbar(S)],
    ["view", view],
    ["agents", () => MV.agentsPanel(S)],
    ["layer", () => MV.layer(S)],
    ["overlay", () => MV.overlay(S)],
  ].map(([id, fn]) => ({ id, el: document.getElementById(id), fn }));
  const last = {};
  let mounted = false;
  let lastView = "";
  let paletteWasOpen = false;
  let restoreFocus = null;
  let dialogWasOpen = false;
  let scrollTo = q.get("scroll") || null; // a shot can open the thread scrolled to one visual
  let agFocus = q.get("agfocus") || null; // ...or with focus on a row in the Agents panel
  const live = (sel) => document.querySelector(`#view > .vw:not([data-ghost]) ${sel}`);

  function layoutFlags() {
    const w = innerWidth;
    const aw = S.agentsW || Math.min(336, Math.max(280, 0.21 * w));
    const sbw = S.sbW || 256;
    S.narrow = sbw + 520 + (S.agentsOpen ? aw : 0) > w;
    S.agentsOver = 520 + aw > w;
    if (!S.narrow) S.peek = false;
    S.sb = S.narrow ? (S.peek ? "peek" : "closed") : S.sbPref;
  }

  function render(o = {}) {
    layoutFlags();
    const sel = o.flip === "layout" ? "[data-flip]:not([data-flip-local])" : o.flip === "local" ? "[data-flip-local]" : null;
    const before = mounted ? MC.capture(sel) : null;
    const viewKey = `${viewKeyOf(S.route)}/${S.states || ""}`;
    const sc = live('[data-scroll="main"]');
    const pinned = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;
    if (sc && viewKey !== lastView) S.scrollMem[lastView] = { top: sc.scrollTop, pinned };
    const rl = live('[data-scroll="run"]');
    const runPinned = rl && rl.scrollHeight - rl.scrollTop - rl.clientHeight < 32;

    // Push and pop: the view on screen leaves the way the next one arrives (motion: shared axis)
    const cur = $("#view > .vw:not([data-ghost])");
    if (cur && mounted) { if (S.nav) cur.setAttribute("data-exit", `${S.nav}-out`); else cur.removeAttribute("data-exit"); }
    // ...and so do its own toolbar controls (the checkout, Run, terminal, ⋯): they clear, then the next set fades in
    const tbv = $("#toolbar .tb-view:not([data-ghost])");
    if (tbv && mounted) { if (S.nav) tbv.setAttribute("data-exit", "with-view"); else tbv.removeAttribute("data-exit"); }

    const dr = MS.drawer(S);
    app.dataset.sidebar = S.sb;
    app.dataset.agents = S.agentsOpen ? "open" : "closed";
    app.toggleAttribute("data-agents-over", !!(S.agentsOpen && S.agentsOver));
    app.toggleAttribute("data-drawer", dr.open);
    app.dataset.os = S.os;

    for (const r of regions) {
      const html = r.fn();
      if (html === last[r.id]) continue;
      MC.patch(r.el, html, { animate: mounted });
      last[r.id] = html;
    }

    const sc2 = live('[data-scroll="main"]');
    if (sc2) {
      if (viewKey !== lastView) { const m = S.scrollMem[viewKey]; sc2.scrollTop = m && !m.pinned ? m.top : sc2.scrollHeight; }
      else if (pinned || o.bottom) sc2.scrollTop = sc2.scrollHeight;
    }
    const rl2 = live('[data-scroll="run"]');
    if (rl2 && (runPinned || !rl || rl2 !== rl)) rl2.scrollTop = rl2.scrollHeight;
    lastView = viewKey;

    document.querySelectorAll("#overlay .pop:not([data-ghost])").forEach((p) => {
      const id = p.getAttribute("data-for");
      const anchor = [...document.querySelectorAll(`[data-pop="${CSS.escape(id)}"]`)].find((a) => !a.closest("[data-ghost]") && a.offsetParent);
      MC.place(p, anchor);
    });
    MC.play(before, { colY: o.colY });
    syncSpinners();
    if (S.came) { cameFrom(S.came); S.came = null; }
    if (scrollTo) { const el = live(`.vis[data-vid="${scrollTo}"]`); scrollTo = null; if (el) { const sc3 = live('[data-scroll="main"]'); sc3.scrollTop = el.offsetTop - 24; } }
    if (agFocus) { const el = document.querySelector(`#agents .ag-row[data-id="${agFocus}"]`); agFocus = null; if (el) el.focus({ preventScroll: true }); }
    if (S.dialog && !dialogWasOpen) { restoreFocus = document.activeElement; const b = $(".dlg-box [data-autofocus]"); if (b) b.focus(); }
    if (!S.dialog && dialogWasOpen && restoreFocus && restoreFocus.isConnected) restoreFocus.focus();
    dialogWasOpen = !!S.dialog;
    S.nav = null;
    initMark();

    if (S.palette && !paletteWasOpen) {
      restoreFocus = document.activeElement;
      const input = $(".pal-q");
      if (input) { input.value = S.palQ; input.focus(); }
    }
    if (!S.palette && paletteWasOpen && restoreFocus && restoreFocus.isConnected) restoreFocus.focus();
    paletteWasOpen = S.palette;
    mounted = true;
    syncHash();
  }
  window.__render = render;

  /* Spinners turn in step, so a column of working agents reads as one rhythm, not ten. */
  function syncSpinners() {
    if (MC.still) return;
    const t = performance.now() % 900;
    document.querySelectorAll(".spin:not([data-x-sync])").forEach((el) => { el.style.animationDelay = `-${t.toFixed(0)}ms`; el.setAttribute("data-x-sync", ""); });
  }
  /* Back in the parent: the row you left from glows once, so your eye lands where you were, and focus
     returns to the control that opened the agent (its panel row, or its place in the record). */
  function cameFrom(id) {
    const el = live(`.arow[data-id="${id}"]`) || live(".dlg-head");
    const from = (S.openedFrom === "panel" && S.agentsOpen && document.querySelector(`#agents .ag-row[data-id="${id}"]`)) || el;
    if (from) from.focus({ preventScroll: true });
    if (!el || MC.still) return;
    el.setAttribute("data-x-came", "");
    setTimeout(() => el.removeAttribute("data-x-came"), 1400 * MC.slow);
  }

  function syncHash() {
    if (MC.still) return;
    const r = S.route;
    const p = r.name === "thread" || r.name === "agent" ? `${r.name}/${r.id}` : r.name === "desk" ? "inbox" : r.name;
    const extra = S.layer ? `?layer=${S.layer}${S.layer === "settings" ? `&sec=${S.settings}` : S.layer === "project" ? `&sec=${S.projectSec}` : ""}` : "";
    const h = `#/${p}${extra}`;
    if (location.hash !== h) history.replaceState(null, "", h);
  }

  /* ───────── The animated mark (port of legacy/brand/AnimatedMythraLogo) ───────── */
  function initMark() {
    const host = $(".ml-btn:not([data-init])");
    if (!host) return;
    host.dataset.init = "1";
    const still = () => MC.still || root.dataset.motion === "reduced";
    let assembled = still();
    let onScreen = true;
    const sync = () => host.toggleAttribute("data-idle", assembled && onScreen && document.visibilityState === "visible" && !still());
    if (!still()) {
      host.setAttribute("data-scattered", "");
      host.getBoundingClientRect();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        host.removeAttribute("data-scattered");
        setTimeout(() => { assembled = true; sync(); }, 1300 * MC.slow);
      }));
    }
    new IntersectionObserver((e) => { onScreen = e[e.length - 1].isIntersecting; sync(); }).observe(host);
    document.addEventListener("visibilitychange", sync);
    sync();
    let frame = 0;
    let px = 0;
    let py = 0;
    const tilt = (rx, ry) => { host.style.setProperty("--ml-rx", rx); host.style.setProperty("--ml-ry", ry); };
    host.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") host.setAttribute("aria-pressed", "true"); });
    host.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") host.setAttribute("aria-pressed", "false"); cancelAnimationFrame(frame); frame = 0; tilt("0deg", "0deg"); });
    host.addEventListener("pointermove", (e) => {
      if (still()) return;
      px = e.clientX; py = e.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = host.getBoundingClientRect();
        if (!r.width) return;
        tilt(`${((-(py - r.top) / r.height + 0.5) * 12).toFixed(2)}deg`, `${(((px - r.left) / r.width - 0.5) * 16).toFixed(2)}deg`);
      });
    });
    host.addEventListener("click", () => host.setAttribute("aria-pressed", String(host.getAttribute("aria-pressed") !== "true")));
  }

  /* ───────── The scripted demo: answer Opus, watch the agents finish and the thread land ───────── */
  let seq = 0;
  async function answerRequest(kind) {
    if (S.demo.req !== "pending") return;
    const my = ++seq;
    const D = S.demo;
    const step = async (ms, fn, flip = "local") => { await MC.wait(ms); if (my !== seq) throw new Error("cancelled"); fn(); render({ flip }); };
    D.req = kind === "deny" ? "denied" : "allowed";
    S.reqDetails = false;
    render({ flip: "local" });
    MC.say(kind === "deny" ? "Denied." : "Allowed once.");
    try {
      await playAgents(step);
      await step(700, () => { D.p3 = true; });
      await step(900, () => { D.sent = true; });
      await step(1100, () => { D.p4 = true; });
      await step(600, () => { D.checks = ["run", "run", "run"]; });
      await step(550, () => { D.checks = ["pass", "run", "run"]; });
      await step(380, () => { D.checks = ["pass", "pass", "run"]; });
      await step(380, () => { D.checks = ["pass", "pass", "pass"]; });
      await step(450, () => { D.landed = true; D.follow = "started"; });
      MC.say("Queue entries survive an engine restart is ready to review.");
    } catch (e) { /* a newer sequence took over */ }
  }
  /* The agents finish one by one; a freed slot starts a queued one. */
  async function playAgents(step) {
    const D = S.demo;
    const start = (id) => { D.over[id] = "run"; D.at[id] = MC.now(); };
    await step(800, () => { D.over.crash = "done"; start("load"); });
    await step(700, () => { D.over.order = "done"; start("notes"); });
    await step(700, () => { D.over.migrate = "done"; });
    await step(700, () => { D.over.tests = "done"; });
    await step(600, () => { D.over.load = "done"; });
    await step(600, () => { D.over.notes = "done"; D.all = true; });
  }
  async function requestArrives(ms = 900) {
    S.demo = phase("running");
    render();
    await MC.wait(ms);
    S.demo.req = "pending";
    render({ flip: "local" });
    MC.say("Opus needs you: it wants to run a command.");
  }
  window.__demo = { answerRequest, requestArrives, phase: (p) => { S.demo = phase(p); render(); } };

  let runSeq = 0;
  async function startRun() {
    if (S.route.name !== "thread" || S.states === "error") return;
    const my = ++runSeq;
    S.runAt = S.route.id;
    S.run = "starting";
    S.runLines = 0;
    const k = viewKeyOf(S.route);
    const d = S.drawers[k];
    // Run opens its output if the drawer is closed; an open drawer stays on the tab you were using.
    if (!d || !d.open) S.drawers[k] = { open: true, tab: "run" };
    render({ flip: "layout", colY: true });
    for (let i = 1; i <= MD.runOutput.length; i++) {
      await MC.wait(i < 4 ? 120 : 70);
      if (my !== runSeq) return;
      S.runLines = i;
      if (i === 8) { S.run = "running"; S.runStart = MC.now(); render({ flip: "layout" }); } else render();
    }
  }
  function stopRun() { if (MS.runState(S) === "idle") return; runSeq++; S.run = "idle"; render({ flip: "layout" }); }

  function sendNew(text) {
    const id = `fresh${Date.now()}`;
    const title = text.length > 56 ? `${text.slice(0, 54).trim()}…` : text;
    const p = MD.projects.find((x) => x.id === S.newProject) || MD.projects[0];
    p.threads.unshift({ id, title, status: "run", age: "now" });
    MD.others[id] = { ask: text, kind: "fresh" };
    S.route = { name: "thread", id };
    S.freshWorking = false;
    render({ flip: "layout" });
    MC.wait(1400).then(() => { S.freshWorking = true; render(); });
  }

  /* ───────── Navigation: threads, and sub-agents pushed on top of their parent ───────── */
  const back = [];
  let ahead = [];
  const parentOf = (r) => (r && r.name === "agent" ? MD.agents[r.id].parent : null);
  function go(route, nav) {
    const from = S.route;
    if (!nav && (route.name !== from.name || route.id !== from.id)) { back.push(from); ahead = []; }
    // Into a sub-agent from anywhere is a push; out of one to its parent is a pop.
    if (route.name === "agent" && from.name !== "agent") S.nav = "push";
    else if (from.name === "agent" && parentOf(from) === route.id && route.name === "thread") { S.nav = "pop"; S.came = from.id; }
    S.route = route;
    S.layer = null;
    S.pop = null;
    S.palette = false;
    if (S.narrow) S.peek = false;
    render({ flip: "layout" });
  }
  /* A sub-agent sits on top of its thread, like a page pushed on a stack. Back, Esc and Alt+← all
   * pop it, to its thread, wherever you opened it from; Alt+→ pushes it again. */
  const toParent = () => {
    if (S.route.name !== "agent") return;
    const parent = { name: "thread", id: parentOf(S.route) };
    const top = back[back.length - 1];
    if (top && top.name === "thread" && top.id === parent.id) back.pop();
    ahead = [S.route];
    go(parent, true);
  };
  function setDrawer(tab) {
    const k = viewKeyOf(S.route);
    const d = S.drawers[k] || { open: false, tab: "run" };
    const t = tab || d.tab;
    S.drawers[k] = d.open && d.tab === t && tab ? { open: false, tab: t } : { open: tab ? true : !d.open, tab: t };
    S.pop = null;
    render({ flip: "layout", colY: true });
  }
  const termTab = () => `t${S.term.tabs[S.term.active].id}`;
  /* ───────── Visuals: the full-size view ───────── */
  const visOf = (id) => (MD.visuals[S.lb ? S.lb.thread : S.route.id] || []).find((v) => v.id === id);
  const withSource = (v) => v && (v.kind === "chart" || v.kind === "html");
  function openLb(id, tab) {
    const v = visOf(id) || (MD.visuals[S.route.id] || []).find((x) => x.id === id);
    if (!v) return;
    S.lb = { id, thread: S.route.id, tab: v.blocked ? "source" : withSource(v) && tab === "source" ? "source" : "preview" };
    S.pop = null;
    render();
  }
  function closeLb() {
    if (!S.lb) return;
    // Land on the frame you'll see: bring it into view first, behind the scrim, then shrink into it
    const el = live(`.vis[data-vid="${S.lb.id}"]`);
    const sc = live('[data-scroll="main"]');
    if (el && sc) {
      const a = el.getBoundingClientRect();
      const b = sc.getBoundingClientRect();
      if (a.top < b.top || a.bottom > b.bottom) sc.scrollTop += a.top - b.top - Math.max(24, (b.height - a.height) / 2);
    }
    S.lb = null;
    render();
  }
  function stepLb(d) {
    const list = MD.visuals[S.lb.thread];
    const i = Math.max(0, Math.min(list.length - 1, list.findIndex((v) => v.id === S.lb.id) + d));
    const v = list[i];
    if (v.id === S.lb.id) return;
    S.lb = { ...S.lb, id: v.id, tab: v.blocked ? "source" : withSource(v) ? S.lb.tab : "preview" };
    render();
  }
  let toastT = 0;
  function toast(text, icon = "check") {
    S.toast = { text, icon, n: (S.toast ? S.toast.n : 0) + 1 };
    render();
    clearTimeout(toastT);
    toastT = setTimeout(() => { S.toast = null; render(); }, 2800 * MC.slow);
  }
  let copyT = 0;
  /* The window's close button. Quit is the default; agents still working get one question first. */
  function quit() {
    if (S.closeAction === "tray") return toast("Mythra Code is still running in the tray. Agents keep working.", "info");
    if (MS.working(S).length) { S.dialog = "quit"; S.pop = null; S.palette = false; return render(); }
    toast("Quitting Mythra Code", "info");
  }

  function setAgents(open) {
    S.agentsOpen = open;
    try { localStorage.setItem(AGENTS_KEY, open ? "1" : "0"); } catch (e) { /* file:// may refuse */ }
    S.pop = null;
    render({ flip: "layout" });
  }
  function setAp(key, val) {
    S.ap[key === "mode" ? "modePref" : key] = key === "text" ? +val : val;
    applyAppearance(true);
    render();
  }

  const ACT = {
    noop: () => { S.pop = null; render(); },
    new: (el) => { if (el && el.dataset.project) S.newProject = el.dataset.project; go({ name: "new" }); },
    desk: () => go({ name: "desk" }),
    usage: () => go({ name: "usage" }),
    open: (el) => { const id = el.dataset.id; go(id === "dedupe" ? { name: "receipt" } : { name: "thread", id }); },
    agent: (el) => {
      const panel = !!(el.closest && el.closest(".agents"));
      S.openedFrom = panel ? "panel" : "thread";
      if (S.agentsOver && panel) S.agentsOpen = false;
      go({ name: "agent", id: el.dataset.id });
    },
    back: () => toParent(),
    receipt: () => go({ name: "receipt" }),
    "receipt-thread": () => go({ name: "receipt" }),
    attempt: (el) => { S.rsel = el.dataset.id; if (S.route.name !== "receipt") go({ name: "receipt" }); else render(); },
    "toggle-proj": (el) => { const id = el.dataset.id; S.collapsed[id] = !S.collapsed[id]; render({ flip: "local" }); },
    project: (el) => { S.projectId = (el && el.dataset.id) || "mc"; S.projectSec = "instructions"; S.layer = "project"; S.pop = null; S.palette = false; render(); },
    "project-agents": () => { S.layer = "project"; S.projectSec = "agents"; S.pop = null; render(); },
    "project-checks": () => { S.layer = "project"; S.projectSec = "checks"; S.pop = null; render(); },
    settings: () => { S.layer = S.layer === "settings" ? null : "settings"; S.pop = null; S.palette = false; render(); },
    "add-project": () => { S.layer = "setup"; S.setupStep = 0; S.pop = null; S.palette = false; render(); },
    "layer-close": () => { S.layer = null; render(); },
    "set-sec": (el) => { S.settings = el.dataset.id; render(); },
    "proj-sec": (el) => { S.projectSec = el.dataset.id; render(); },
    "layer-sel": (el) => { S.layerSel = el.dataset.id; render(); },
    "setup-step": (el) => { S.setupStep = +el.dataset.id; render(); },
    sidebar: () => { if (S.narrow) S.peek = !S.peek; else S.sbPref = S.sbPref === "open" ? "closed" : "open"; render({ flip: "layout" }); },
    "toggle-agents": () => setAgents(!S.agentsOpen),
    "show-agents": () => setAgents(true),
    palette: () => { S.palette = !S.palette; S.palQ = ""; S.palSel = 0; S.pop = null; render(); },
    "palette-close": () => { S.palette = false; render(); },
    pop: (el) => { const id = el.dataset.pop; S.pop = S.pop === id ? null : id; render(); },
    run: () => { S.pop = null; startRun(); },
    "run-stop": () => stopRun(),
    "run-restart": () => { S.pop = null; startRun(); },
    "run-output": () => setDrawer("run"),
    terminal: () => setDrawer(termTab()),
    "drawer-tab": (el) => { const k = viewKeyOf(S.route); const t = el.dataset.id; if (t.startsWith("t")) S.term.active = S.term.tabs.findIndex((x) => `t${x.id}` === t); S.drawers[k] = { open: true, tab: t }; render(); },
    "drawer-hide": () => { S.drawers[viewKeyOf(S.route)] = { ...MS.drawer(S), open: false }; render({ flip: "layout", colY: true }); },
    "term-close": (el) => {
      const i = S.term.tabs.findIndex((x) => `t${x.id}` === el.dataset.id);
      if (i < 0 || S.term.tabs.length < 2) return;
      S.term.tabs.splice(i, 1);
      S.term.active = Math.min(S.term.active, S.term.tabs.length - 1);
      S.drawers[viewKeyOf(S.route)] = { open: true, tab: termTab() };
      render();
    },
    "rec-toggle": (el) => { const id = el.dataset.id; S.recOpen[id] = !S.recOpen[id]; render({ flip: "local" }); },
    "fin-toggle": (el) => { const id = el.dataset.id; S.finOpen[id] = !S.finOpen[id]; render({ flip: "local" }); },
    "show-record": () => { S.pop = null; S.recOpen.queue = true; render({ flip: "local" }); const el = live(".dlg"); if (el) el.scrollIntoView({ block: "center", behavior: MC.still ? "auto" : "smooth" }); },
    allow: () => answerRequest("allow"),
    deny: () => answerRequest("deny"),
    "req-details": () => { S.reqDetails = !S.reqDetails; render({ flip: "local" }); },
    worklog: () => { S.worklog[viewKeyOf(S.route)] = !MS.logOpen(S); render({ flip: "local" }); },
    "queue-send": () => { S.demo.sent = true; render({ flip: "local" }); },
    "queue-drop": () => { S.demo.queue = false; S.demo.sent = false; render(); },
    "stop-agent": () => { S.pop = null; render(); },
    "desk-sel": (el, e) => { if (e.target.closest("button")) return; S.deskSel = +el.dataset.i; render({ flip: "local" }); },
    "desk-answer": (el) => { S.deskGone.push(el.dataset.id); render({ flip: "local" }); clampDesk(); },
    send: () => send(),
    "lb-open": (el) => openLb(el.dataset.id, el.dataset.tab),
    "lb-close": (el, e) => { if (e && e.target.closest && e.target.closest(".lb-media")) return; closeLb(); },
    "lb-tab": (el) => { S.lb = { ...S.lb, tab: el.dataset.id }; render(); },
    "lb-step": (el) => stepLb(+el.dataset.id),
    "vis-copy": (el) => {
      S.copied = el.dataset.id;
      MC.say("Copied.");
      render();
      clearTimeout(copyT);
      copyT = setTimeout(() => { S.copied = null; render(); }, 1600 * MC.slow);
    },
    "vis-save": (el) => { const v = visOf(el.dataset.id); if (v) toast(`Saved ${v.file.split("/").pop()} to Downloads`, "download"); },
    quit: () => quit(),
    "quit-cancel": () => { S.dialog = null; render(); },
    "quit-confirm": () => { S.dialog = null; toast("Stopping the agents and quitting", "info"); },
    "close-pref": (el) => { S.closeAction = el.dataset.id; render(); },
    "titles-toggle": () => { S.titles.on = !S.titles.on; render(); },
    "open-general": () => { S.dialog = null; S.layer = "settings"; S.settings = "general"; render(); },
    "show-pins": () => {
      S.pop = null;
      render();
      const el = live(".pins");
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: MC.still ? "auto" : "smooth" });
      el.setAttribute("data-x-came", "");
      setTimeout(() => el.removeAttribute("data-x-came"), 1400 * MC.slow);
    },
  };
  function clampDesk() { const n = MS.deskFlat(S).length; if (S.deskSel > n - 1) { S.deskSel = Math.max(0, n - 1); render({ flip: "local" }); } }

  function send() {
    const field = live(".cz-field");
    const text = field ? field.value.trim() : "";
    if (!text) return;
    field.value = "";
    if (S.route.name === "new") return sendNew(text);
    if (S.route.id === "queue" && !S.demo.landed) { MD.thread.queued = text; S.demo.queue = true; S.demo.sent = false; render(); }
  }

  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (S.pop && !e.target.closest(".pop") && !(el && el.dataset.act === "pop")) { S.pop = null; if (!el) return render(); }
    if (S.peek && !e.target.closest(".sidebar") && !(el && el.dataset.act === "sidebar")) { S.peek = false; if (!el) return render({ flip: "layout" }); }
    if (!el || el.closest("[data-ghost]")) return;
    const act = el.dataset.act;
    if (act.startsWith("ap:")) { const [, k, v] = act.split(":"); S.pop = null; return setAp(k, v); }
    if (act.startsWith("term-new:")) {
      const id = Date.now();
      S.term.tabs.push({ id, shell: act.slice(9) });
      S.term.active = S.term.tabs.length - 1;
      S.drawers[viewKeyOf(S.route)] = { open: true, tab: `t${id}` };
      S.pop = null;
      return render({ flip: "layout", colY: true });
    }
    if (act.startsWith("title-model:")) { S.titles.model = act.slice(12); S.pop = null; return render(); }
    if (act.startsWith("effort:")) { S.effort = act.slice(7); S.pop = null; return render(); }
    if (act.startsWith("ctx-project:")) { S.newProject = act.slice(12); S.pop = null; return render(); }
    const fn = ACT[act];
    if (fn) fn(el, e);
  });
  document.addEventListener("input", (e) => {
    if (e.target.matches('[data-input="guide"]')) S.guide = e.target.value;
    if (e.target.matches(".pal-q")) { S.palQ = e.target.value; S.palSel = 0; render(); }
    if (e.target.matches('[data-input="ap-text"]')) setAp("text", e.target.value);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { applyAppearance(); render(); });

  /* ───────── Keyboard: everything one step away (ia.md §10) ───────── */
  document.addEventListener("keydown", (e) => {
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    const typing = e.target.matches && e.target.matches("textarea, input:not([type=range])");
    // A dialog owns the keyboard until it is answered; Esc is Cancel, never Stop and quit
    if (S.dialog) { if (k === "Escape") { e.preventDefault(); S.dialog = null; render(); } return; }
    if (S.lb) {
      if (k === "Escape") { e.preventDefault(); return closeLb(); }
      if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); return stepLb(k === "ArrowLeft" ? -1 : 1); }
      if (!ctrl) return;
    }
    /* The Agents panel is one Tab stop; Up, Down, Home and End move inside it (critique 3.1, weakness 7) */
    if (!typing && e.target.closest && e.target.closest("#agents") && ["ArrowDown", "ArrowUp", "Home", "End"].includes(k)) {
      e.preventDefault();
      const items = [...document.querySelectorAll("#agents .ag-gh, #agents .ag-row, #agents .ag-fin, #agents .ag-done")].filter((x) => !x.closest("[data-ghost]"));
      const i = items.indexOf(e.target.closest("button"));
      const n = k === "Home" ? 0 : k === "End" ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (k === "ArrowDown" ? 1 : -1)));
      if (items[n]) items[n].focus();
      return;
    }
    if (S.palette) {
      const items = MS.paletteItems(S);
      if (k === "Escape") { e.preventDefault(); S.palette = false; return render(); }
      if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); S.palSel = (S.palSel + (k === "ArrowDown" ? 1 : -1) + items.length) % Math.max(1, items.length); return render(); }
      if (k === "Enter") {
        e.preventDefault();
        const it = items[S.palSel];
        S.palette = false;
        if (!it) { S.route = { name: "new" }; return render({ flip: "layout" }); }
        const fake = { dataset: { id: it.id, act: it.act } };
        if (it.act.startsWith("ap:")) { const [, a, b] = it.act.split(":"); return setAp(a, b); }
        return ACT[it.act] ? ACT[it.act](fake, e) : render();
      }
      return;
    }
    if (k === "Escape") {
      if (S.pop) { S.pop = null; return render(); }
      if (S.layer) { S.layer = null; return render(); }
      if (S.peek) { S.peek = false; return render({ flip: "layout" }); }
      // In a sub-agent, Esc goes back to its parent. A draft you are typing is kept; the first Esc
      // only leaves the field.
      if (S.route.name === "agent") { if (typing && e.target.value) { e.target.blur(); return; } return toParent(); }
      return; // Esc never stops anything
    }
    if (ctrl && e.shiftKey && k.toLowerCase() === "a") { e.preventDefault(); return setAgents(!S.agentsOpen); }
    if (ctrl && k.toLowerCase() === "k") { e.preventDefault(); return ACT.palette(); }
    if (ctrl && k.toLowerCase() === "n") { e.preventDefault(); return go({ name: "new" }); }
    if (ctrl && k === "1") { e.preventDefault(); return go({ name: "desk" }); }
    if (ctrl && k.toLowerCase() === "b") { e.preventDefault(); return ACT.sidebar(); }
    if (ctrl && k.toLowerCase() === "j") { e.preventDefault(); if (MS.isThread(S)) setDrawer(); return; }
    if (ctrl && k === ",") { e.preventDefault(); return ACT.settings(); }
    if (ctrl && k === "`") { e.preventDefault(); if (MS.isThread(S)) setDrawer(termTab()); return; }
    if (k === "F5") { e.preventDefault(); return e.shiftKey ? stopRun() : startRun(); }
    if (e.altKey && !typing && (k === "ArrowLeft" || k === "ArrowRight")) {
      e.preventDefault();
      const [from, to] = k === "ArrowLeft" ? [back, ahead] : [ahead, back];
      if (k === "ArrowLeft" && S.route.name === "agent") return toParent();
      if (from.length) { to.push(S.route); go(from.pop(), true); }
      return;
    }
    if (ctrl && k === ".") { e.preventDefault(); return ACT["stop-agent"](); }
    // A held key never answers two requests: the next one has to be read first
    if (ctrl && (k === "Enter" || k === "Backspace") && e.repeat) { e.preventDefault(); return; }
    if (ctrl && k === "Enter") {
      if (S.route.name === "desk") { const it = MS.deskFlat(S)[S.deskSel]; if (it && it.id === "queue-req") return answerRequest("allow"); if (it && it.kind === "request") { S.deskGone.push(it.id); render({ flip: "local" }); return clampDesk(); } }
      if (S.demo.req === "pending" && S.route.id === "queue") { e.preventDefault(); return answerRequest("allow"); }
    }
    if (ctrl && k === "Backspace" && !typing && S.demo.req === "pending") return answerRequest("deny");
    if (typing && k === "Enter" && !e.shiftKey && e.target.matches(".cz-field")) { e.preventDefault(); return send(); }
    if (!typing && S.route.name === "desk" && (k === "j" || k === "k" || k === "ArrowDown" || k === "ArrowUp")) {
      e.preventDefault();
      const n = MS.deskFlat(S).length;
      S.deskSel = Math.max(0, Math.min(n - 1, S.deskSel + (k === "j" || k === "ArrowDown" ? 1 : -1)));
      return render({ flip: "local" });
    }
    if (!typing && S.route.name === "desk" && k === "Enter") { const it = MS.deskFlat(S)[S.deskSel]; if (it) return ACT.open({ dataset: { id: it.thread } }); }
  });

  /* ───────── Resizing: the sidebar, the Agents panel and the drawer follow the pointer ───────── */
  document.addEventListener("pointerdown", (e) => {
    const h = e.target.closest("[data-resize]");
    if (!h) return;
    e.preventDefault();
    const which = h.dataset.resize;
    app.setAttribute("data-dragging", which === "drawer" ? "y" : "x");
    h.setAttribute("data-drag", "");
    const main = $(".main").getBoundingClientRect();
    const move = (ev) => {
      if (which === "sidebar") { S.sbW = Math.max(220, Math.min(360, ev.clientX)); app.style.setProperty("--sidebar-w", `${S.sbW}px`); }
      else if (which === "agents") { S.agentsW = Math.max(260, Math.min(420, innerWidth - ev.clientX)); app.style.setProperty("--agents-w", `${S.agentsW}px`); }
      else { S.drawerH = Math.max(160, Math.min((main.height - 44) * 0.7, main.bottom - ev.clientY)); app.style.setProperty("--drawer-h", `${Math.round(S.drawerH)}px`); }
    };
    const up = () => { app.removeAttribute("data-dragging"); h.removeAttribute("data-drag"); removeEventListener("pointermove", move); removeEventListener("pointerup", up); render(); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  });
  let rz = 0;
  addEventListener("resize", () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => render()); });

  /* Timers change text only; nothing re-renders every second. */
  if (!MC.still) {
    setInterval(() => {
      document.querySelectorAll("[data-tick]").forEach((el) => {
        const k = el.dataset.tick;
        const v = k === "run" ? MS.runTime(S) : k === "thread" ? MS.threadTime(S) : k.startsWith("agent:") ? MS.fmt(MS.agentSecs(S, k.slice(6))) : k.startsWith("agentm:") ? MS.short(MS.agentSecs(S, k.slice(7))) : null;
        if (v !== null && el.textContent !== v) el.textContent = v;
      });
    }, 1000);
  }

  /* ───────── Start ───────── */
  $(".caption").innerHTML = `<button aria-label="Minimize">${MI.ic("cap-min", 16)}</button><button aria-label="Maximize">${MI.ic("cap-max", 16)}</button><button class="close" data-act="quit" aria-label="Close">${MI.ic("cap-close", 16)}</button>`;
  applyAppearance();
  render();
  if (q.get("demo") === "toast") toast("Saved pricing-after.png to Downloads", "download");
  if (q.get("demo") === "arrive") requestArrives(+(q.get("wait") || 900));
  if (q.get("demo") === "land") { S.demo.req = "pending"; render(); MC.wait(+(q.get("wait") || 600)).then(() => answerRequest("allow")); }
  root.removeAttribute("data-booting");
})();

/* Mythra Code 2.0 · round 3 · the prototype's state, selectors, render loop, actions and keyboard.
 * One state object; every change goes through render(), which morphs six regions. Layout changes
 * pass flip: "layout", content changes inside a list pass flip: "local" (core.js). */
(function () {
  "use strict";
  const root = document.documentElement;
  const $ = (s) => document.querySelector(s);
  const app = $("#app");
  const NOW = Date.now();

  /* ───────── URL: #/thread/queue?panel=run&phase=asking … (flags exist so every shot is a URL) ───────── */
  const hash = location.hash.replace(/^#\/?/, "");
  const [path, query] = hash.split("?");
  const parts = (path || "thread/queue").split("/");
  const q = new URLSearchParams(query || "");
  MC.still = root.hasAttribute("data-still");
  MC.slow = +(q.get("slow") || 1);

  function phase(p) {
    const D = { req: "pending", audit: "run", tests: "needs", p3: false, sent: false, p4: false, checks: null, landed: false, follow: "waiting", queue: true };
    if (p === "pre") Object.assign(D, { req: "none", tests: "run" });
    if (p === "allowed") Object.assign(D, { req: "allowed", tests: "run" });
    if (p === "done") Object.assign(D, { req: "allowed", audit: "done", tests: "done" });
    if (p === "checks") Object.assign(D, { req: "allowed", audit: "done", tests: "done", p3: true, sent: true, p4: true, checks: ["pass", "pass", "run"] });
    if (p === "landed") Object.assign(D, { req: "allowed", audit: "done", tests: "done", p3: true, sent: true, p4: true, checks: ["pass", "pass", "pass"], landed: true, follow: "started" });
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

  const layerQ = q.get("layer");
  const S = {
    route: { name: parts[0] || "thread", id: parts[1] || (parts[0] === "thread" || !parts[0] ? "queue" : undefined) },
    sbPref: q.get("sidebar") === "0" ? "closed" : "open",
    sb: "open", peek: false, narrow: false, panelOver: false,
    panel: q.get("panel") || null,
    panelLast: q.get("panel") || "run",
    layer: layerQ || null,
    settings: (layerQ === "settings" && q.get("sec")) || "appearance",
    projectId: "mc",
    projectSec: (layerQ === "project" && q.get("sec")) || "instructions",
    layerSel: q.get("sel") || "project",
    setupStep: +(q.get("step") || 0),
    pop: q.get("pop") || null,
    palette: q.get("palette") === "1", palQ: q.get("pq") || "", palSel: 0,
    run: q.get("run") || "running", runStart: NOW - 253000, runLines: 99, runAt: "queue",
    effort: "High", panelAway: null,
    term: q.get("terms") === "2" ? { tabs: [{ id: 1, shell: "pwsh" }, { id: 2, shell: "bash" }], active: 1 } : { tabs: [{ id: 1, shell: "pwsh" }], active: 0 },
    demo: phase(q.get("phase") || "asking"),
    worklogOpen: q.get("log") === "1",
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
  };
  if (S.route.name === "thread" && S.route.id === "dedupe") S.route = { name: "receipt" };
  window.__S = S; // for the capture scripts

  /* ───────── Selectors ───────── */
  const MS = (window.MS = {});
  const pad = (n) => String(n).padStart(2, "0");
  MS.fmt = (sec) => `${Math.floor(sec / 60)}m ${pad(Math.floor(sec % 60))}s`;
  const since = (t) => Math.max(0, Math.floor((MC.now() - t) / 1000));
  /* A run belongs to a checkout: only the thread whose worktree runs pnpm dev shows it. */
  MS.runState = (S) => (S.route.name === "thread" && S.route.id === S.runAt ? S.run : "idle");
  MS.runTime = (S) => { const s = since(S.runStart); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
  MS.threadTime = (S) => MS.fmt(since(S.threadStart));
  MS.agentTime = (S, id) => MS.fmt(since(NOW - MD.agents[id].started * 1000));
  MS.find = (id) => {
    for (const p of MD.projects) {
      const t = p.threads.find((x) => x.id === id);
      if (t) return { p, t };
    }
    return { p: MD.projects[0], t: MD.projects[0].threads[0] };
  };
  MS.rowIndex = (t) => { for (const p of MD.projects) { const i = p.threads.indexOf(t); if (i >= 0) return i; } return 0; };
  MS.agentsStarted = () => true;
  MS.agentStatus = (S, id) => S.demo[id];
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
    if (D.req === "pending") return { text: "Waiting on 1 agent" };
    const left = ["audit", "tests"].filter((id) => D[id] !== "done").length;
    if (left) return { text: `Waiting on ${left} agent${left > 1 ? "s" : ""}` };
    if (!D.p3 || D.sent) return { text: "Working" };
    return null;
  };
  const answer = (id) => `<button class="btn key lg" data-act="desk-answer" data-id="${id}" data-tip="Allow once" data-kbd="Ctrl+Enter">Allow once</button><button class="btn lg" data-act="desk-answer" data-id="${id}">Allow for this thread</button><button class="btn ghost lg" data-act="desk-answer" data-id="${id}" data-tip="Deny" data-kbd="Ctrl+Backspace">Deny</button>`;
  MS.deskItems = (S) => {
    const needs = [];
    const R = MD.thread.request;
    if (S.demo.req === "pending") needs.push({ id: "tests", kind: "request", who: MD.agents.tests.title, what: "wants to run a command", where: "mythra-code › Queue entries survive an engine restart · sub-agent", age: "1m", glyph: "needs", thread: "queue", why: R.why, cmd: R.cmd, cwd: R.cwd, actions: `<button class="btn key lg" data-act="allow" data-tip="Allow once" data-kbd="Ctrl+Enter">Allow once</button><button class="btn lg" data-act="allow">Allow for this thread</button><button class="btn ghost lg" data-act="deny" data-tip="Deny" data-kbd="Ctrl+Backspace">Deny</button>` });
    if (!S.deskGone.includes("bench")) needs.push({ id: "bench", kind: "request", who: "Opus", what: "wants to edit 3 files", where: "agent-relay › Benchmark tokenizer", age: "1m", glyph: "needs", thread: "bench", why: "To keep the fastest tokenizer variant and remove the other two.", files: ["M  src/tokenize/index.ts", "D  src/tokenize/regex.ts", "D  src/tokenize/split.ts"], actions: answer("bench") });
    if (!S.deskGone.includes("pricing")) needs.push({ id: "pricing", kind: "request", who: "Opus", what: "has a question", where: "mythra-web › Pricing page copy · MacBook Pro", age: "6m", glyph: "needs", thread: "pricing", why: "The page lists three plans. Which one should be highlighted as the default?", actions: ["Pro", "Team", "None"].map((x) => `<button class="btn lg" data-act="desk-answer" data-id="pricing">${x}</button>`).join("") });
    const failed = [{ id: "digest", who: "Skill digest mismatch on Windows paths", what: "pnpm test -- digest: 2 of 31 failed", where: "agent-relay", age: "14m", glyph: "fail", thread: "digest" }];
    const review = [];
    if (S.demo.landed) review.push({ id: "queue", who: "Queue entries survive an engine restart", what: "Done when 2 of 2 met · 4 files", where: "mythra-code", age: "now", glyph: "review", thread: "queue" });
    review.push({ id: "dedupe", who: "Prevent duplicate sends on reconnect", what: "2 attempts ready, 1 running", where: "mythra-code", age: "7m", glyph: "review", thread: "dedupe" });
    review.push({ id: "tray", who: "Tray count includes child requests", what: "Done when 1 of 1 met · 3 files", where: "mythra-code", age: "1h", glyph: "review", thread: "tray" });
    return { needs, failed, review, running: 3, follow: S.demo.follow === "started" ? 0 : 1 };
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
    add("Actions", "new", ic("compose"), "New thread", "", "new", "", "Ctrl+N");
    add("Actions", "desk", ic("desk"), "Open the Desk", `${MS.deskCount(S)} need you`, "desk", "", "Ctrl+1");
    if (S.route.name === "thread") add("Actions", "run", ic("play"), MS.runState(S) === "running" ? "Restart pnpm dev" : "Run pnpm dev", MS.find(S.route.id).p.name, MS.runState(S) === "running" ? "run-restart" : "run", "", "F5");
    add("Actions", "term", ic("terminal"), "Open a terminal", "", "terminal", "", "Ctrl+`");
    add("Actions", "sidebar", ic("sidebar"), S.sb === "open" ? "Hide the sidebar" : "Show the sidebar", "", "sidebar", "", "Ctrl+B");
    add("Actions", "mode", ic(root.dataset.mode === "dark" ? "sun" : "moon"), root.dataset.mode === "dark" ? "Switch to light mode" : "Switch to dark mode", "", `ap:mode:${root.dataset.mode === "dark" ? "light" : "dark"}`, "");
    add("Actions", "settings", ic("gear"), "Settings", "", "settings", "", "Ctrl+,");
    add("Actions", "usage", ic("gauge"), "Usage", "$14.20 today", "usage", "");
    add("Actions", "add", ic("folder-plus"), "Add a project", "", "add-project", "");
    for (const p of MD.projects) add("Projects", `p-${p.id}`, MV.tile(p), p.name, p.machine === "mbp" ? "MacBook Pro" : "Studio", "project", p.id);
    const qq = S.palQ.trim().toLowerCase();
    if (!qq) return all.filter((x) => x.group !== "Actions" || ["new", "desk", "run", "term", "mode", "settings"].includes(x.key));
    return all.filter((x) => x.label.toLowerCase().includes(qq) || (x.sub || "").toLowerCase().includes(qq)).map((x) => {
      const i = x.label.toLowerCase().indexOf(qq);
      return i < 0 ? x : { ...x, label: `${MC.esc(x.label.slice(0, i))}<mark>${MC.esc(x.label.slice(i, i + qq.length))}</mark>${MC.esc(x.label.slice(i + qq.length))}` };
    });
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
  const regions = [
    ["sidebar", () => MV.sidebar(S)],
    ["toolbar", () => MV.toolbar(S)],
    ["view", () => (S.route.name === "new" ? MV.newThread(S) : S.route.name === "desk" ? MV.desk(S) : S.route.name === "receipt" ? MV.receipt(S) : S.route.name === "usage" ? MV.usage(S) : MV.thread(S))],
    ["panel", () => MV.panel(S)],
    ["layer", () => MV.layer(S)],
    ["overlay", () => MV.overlay(S)],
  ].map(([id, fn]) => ({ id, el: document.getElementById(id), fn }));
  const last = {};
  let mounted = false;
  let lastView = "";
  let paletteWasOpen = false;
  let restoreFocus = null;

  function layoutFlags() {
    const w = innerWidth;
    const pw = S.panelW || Math.min(600, Math.max(400, 0.34 * w));
    const sbw = S.sbW || 256;
    S.narrow = sbw + 520 + (S.panel ? pw : 0) > w;
    S.panelOver = 520 + pw > w;
    if (!S.narrow) S.peek = false;
    S.sb = S.narrow ? (S.peek ? "peek" : "closed") : S.sbPref;
  }

  function render(o = {}) {
    layoutFlags();
    const sel = o.flip === "layout" ? "[data-flip]:not([data-flip-local])" : o.flip === "local" ? "[data-flip-local]" : null;
    const before = mounted ? MC.capture(sel) : null;
    const sc = $('[data-scroll="main"]');
    const pinned = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48;
    const rl = $('[data-scroll="run"]');
    const runPinned = rl && rl.scrollHeight - rl.scrollTop - rl.clientHeight < 32;

    app.dataset.sidebar = S.sb;
    app.dataset.panel = S.panel ? "open" : "closed";
    app.toggleAttribute("data-panel-over", !!(S.panel && S.panelOver));
    app.dataset.os = S.os;
    const lined = !(S.route.name === "thread" && S.route.id === "queue") || S.states === "error";
    $("#toolbar").toggleAttribute("data-lined", lined);

    for (const r of regions) {
      const html = r.fn();
      if (html === last[r.id]) continue;
      MC.patch(r.el, html, { animate: mounted });
      last[r.id] = html;
    }

    const viewKey = `${S.route.name}/${S.route.id || ""}/${S.states || ""}`;
    const sc2 = $('[data-scroll="main"]');
    if (sc2 && (viewKey !== lastView || pinned || o.bottom)) sc2.scrollTop = sc2.scrollHeight;
    const rl2 = $('[data-scroll="run"]');
    if (rl2 && (runPinned || !rl || rl2 !== rl)) rl2.scrollTop = rl2.scrollHeight;
    lastView = viewKey;

    document.querySelectorAll("#overlay .pop:not([data-ghost])").forEach((p) => {
      const id = p.getAttribute("data-for");
      const anchor = [...document.querySelectorAll(`[data-pop="${CSS.escape(id)}"]`)].find((a) => !a.closest("[data-ghost]") && a.offsetParent);
      MC.place(p, anchor);
    });
    MC.play(before);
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

  function syncHash() {
    if (MC.still) return;
    const r = S.route;
    const p = r.name === "thread" ? `thread/${r.id}` : r.name;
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

  /* ───────── The scripted demo: answer the request, watch the thread land ───────── */
  let seq = 0;
  async function answerRequest(kind) {
    if (S.demo.req !== "pending") return;
    const my = ++seq;
    const step = async (ms, fn, flip = "local") => { await MC.wait(ms); if (my !== seq) throw new Error("cancelled"); fn(); render({ flip }); };
    S.demo.req = kind === "deny" ? "denied" : "allowed";
    S.demo.tests = "run";
    S.reqDetails = false;
    render({ flip: "local" });
    MC.say(kind === "deny" ? "Denied." : "Allowed once. The tests agent is running the command.");
    try {
      await step(1100, () => { S.demo.audit = "done"; });
      await step(800, () => { S.demo.tests = "done"; });
      await step(700, () => { S.demo.p3 = true; });
      await step(900, () => { S.demo.sent = true; });
      await step(1100, () => { S.demo.p4 = true; });
      await step(600, () => { S.demo.checks = ["run", "run", "run"]; });
      await step(550, () => { S.demo.checks = ["pass", "run", "run"]; });
      await step(380, () => { S.demo.checks = ["pass", "pass", "run"]; });
      await step(380, () => { S.demo.checks = ["pass", "pass", "pass"]; });
      await step(450, () => { S.demo.landed = true; S.demo.follow = "started"; });
      MC.say("Queue entries survive an engine restart is ready to review.");
    } catch (e) { /* a newer sequence took over */ }
  }
  async function requestArrives(ms = 900) {
    S.demo = phase("pre");
    render();
    await MC.wait(ms);
    S.demo.req = "pending";
    S.demo.tests = "needs";
    render({ flip: "local" });
    MC.say("Write restart recovery tests needs you: it wants to run a command.");
  }
  window.__demo = { answerRequest, requestArrives, phase: (p) => { S.demo = phase(p); render(); } };

  let runSeq = 0;
  async function startRun() {
    if (S.route.name !== "thread" || S.states === "error") return;
    const my = ++runSeq;
    S.runAt = S.route.id;
    S.run = "starting";
    S.runLines = 0;
    if (!S.panel) S.panel = "run";
    S.panelLast = "run";
    render({ flip: "layout" });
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

  /* ───────── Actions ───────── */
  const back = [];
  let ahead = [];
  function go(route, nav) {
    if (!nav && (route.name !== S.route.name || route.id !== S.route.id)) { back.push(S.route); ahead = []; }
    S.route = route;
    S.layer = null;
    S.pop = null;
    S.palette = false;
    if (S.narrow) S.peek = false;
    if (S.panel && S.panel.startsWith("agent:") && !(route.name === "thread" && route.id === "queue")) S.panel = null;
    if (route.name !== "thread" && S.panel) { S.panelAway = S.panel; S.panel = null; }
    if (route.name === "thread" && !S.panel && S.panelAway) { S.panel = S.panelAway; S.panelAway = null; }
    render({ flip: "layout" });
  }
  function togglePanel(id) {
    if (S.panel === id) S.panel = null;
    else { S.panel = id; S.panelLast = id; }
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
    palette: () => { S.palette = !S.palette; S.palQ = ""; S.palSel = 0; S.pop = null; render(); },
    "palette-close": () => { S.palette = false; render(); },
    pop: (el) => { const id = el.dataset.pop; S.pop = S.pop === id ? null : id; render(); },
    run: () => { S.pop = null; startRun(); },
    "run-stop": () => stopRun(),
    "run-restart": () => { S.pop = null; startRun(); },
    "run-output": () => togglePanel("run"),
    terminal: () => togglePanel("term"),
    "term-tab": (el) => { S.term.active = +el.dataset.id; render(); },
    "panel-close": () => { S.panel = null; render({ flip: "layout" }); },
    agent: (el, e) => { const id = `agent:${el.dataset.id}`; if (S.route.name !== "thread" || S.route.id !== "queue") S.route = { name: "thread", id: "queue" }; S.layer = null; if (S.panel === id && !(e && e.detail === 0)) S.panel = null; else { S.panel = id; S.panelLast = id; } S.pop = null; render({ flip: "layout" }); },
    "agent-full": () => { S.pop = null; render(); },
    allow: () => answerRequest("allow"),
    deny: () => answerRequest("deny"),
    "req-details": () => { S.reqDetails = !S.reqDetails; render({ flip: "local" }); },
    worklog: () => { S.worklogOpen = !S.worklogOpen; render({ flip: "local" }); },
    "queue-send": () => { S.demo.sent = true; render({ flip: "local" }); },
    "queue-drop": () => { S.demo.queue = false; S.demo.sent = false; render(); },
    "stop-agent": () => { S.pop = null; render(); },
    "desk-sel": (el, e) => { if (e.target.closest("button")) return; S.deskSel = +el.dataset.i; render({ flip: "local" }); },
    "desk-answer": (el) => { S.deskGone.push(el.dataset.id); render({ flip: "local" }); clampDesk(); },
    send: () => send(),
  };
  function clampDesk() { const n = MS.deskFlat(S).length; if (S.deskSel > n - 1) { S.deskSel = Math.max(0, n - 1); render({ flip: "local" }); } }

  function send() {
    const field = $(".vw .cz-field");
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
    if (act.startsWith("term-new:")) { const id = Date.now(); S.term.tabs.push({ id, shell: act.slice(9) }); S.term.active = S.term.tabs.length - 1; S.panel = "term"; S.panelLast = "term"; S.pop = null; return render({ flip: "layout" }); }
    if (act.startsWith("effort:")) { S.effort = act.slice(7); S.pop = null; return render(); }
    if (act.startsWith("ctx-project:")) { S.newProject = act.slice(12); S.pop = null; return render(); }
    const fn = ACT[act];
    if (fn) fn(el, e);
  });
  document.addEventListener("input", (e) => {
    if (e.target.matches(".pal-q")) { S.palQ = e.target.value; S.palSel = 0; render(); }
    if (e.target.matches('[data-input="ap-text"]')) setAp("text", e.target.value);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { applyAppearance(); render(); });

  /* ───────── Keyboard: everything one step away (ia.md §10) ───────── */
  document.addEventListener("keydown", (e) => {
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    const typing = e.target.matches && e.target.matches("textarea, input:not([type=range])");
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
      return; // Esc never stops anything
    }
    if (ctrl && k.toLowerCase() === "k") { e.preventDefault(); return ACT.palette(); }
    if (ctrl && k.toLowerCase() === "n") { e.preventDefault(); return go({ name: "new" }); }
    if (ctrl && k === "1") { e.preventDefault(); return go({ name: "desk" }); }
    if (ctrl && k.toLowerCase() === "b") { e.preventDefault(); return ACT.sidebar(); }
    if (ctrl && k === "\\") { e.preventDefault(); if (S.route.name === "thread") togglePanel(S.panel || S.panelLast || "run"); return; }
    if (ctrl && k === ",") { e.preventDefault(); return ACT.settings(); }
    if (ctrl && k === "`") { e.preventDefault(); if (S.route.name === "thread") togglePanel("term"); return; }
    if (k === "F5") { e.preventDefault(); return e.shiftKey ? stopRun() : startRun(); }
    if (e.altKey && !typing && (k === "ArrowLeft" || k === "ArrowRight")) {
      e.preventDefault();
      const [from, to] = k === "ArrowLeft" ? [back, ahead] : [ahead, back];
      if (from.length) { to.push(S.route); go(from.pop(), true); }
      return;
    }
    if (ctrl && k === ".") { e.preventDefault(); return ACT["stop-agent"](); }
    // A held key never answers two requests: the next one has to be read first
    if (ctrl && (k === "Enter" || k === "Backspace") && e.repeat) { e.preventDefault(); return; }
    if (ctrl && k === "Enter") {
      if (S.route.name === "desk") { const it = MS.deskFlat(S)[S.deskSel]; if (it && it.id === "tests") return answerRequest("allow"); if (it && it.kind === "request") { S.deskGone.push(it.id); render({ flip: "local" }); return clampDesk(); } }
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

  /* ───────── Resizing: the sidebar and the panel follow the pointer, nothing animates meanwhile ───────── */
  document.addEventListener("pointerdown", (e) => {
    const h = e.target.closest("[data-resize]");
    if (!h) return;
    e.preventDefault();
    const which = h.dataset.resize;
    app.setAttribute("data-dragging", "");
    h.setAttribute("data-drag", "");
    const move = (ev) => {
      if (which === "sidebar") { S.sbW = Math.max(220, Math.min(360, ev.clientX)); app.style.setProperty("--sidebar-w", `${S.sbW}px`); }
      else { S.panelW = Math.max(360, Math.min(innerWidth / 2, innerWidth - ev.clientX)); app.style.setProperty("--panel-w", `${S.panelW}px`); }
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
        const v = k === "run" ? MS.runTime(S) : k === "thread" ? MS.threadTime(S) : k.startsWith("agent:") ? MS.agentTime(S, k.slice(6)) : null;
        if (v !== null && el.textContent !== v) el.textContent = v;
      });
    }, 1000);
  }

  /* ───────── Start ───────── */
  $(".caption").innerHTML = `<button aria-label="Minimize">${MI.ic("cap-min", 16)}</button><button aria-label="Maximize">${MI.ic("cap-max", 16)}</button><button class="close" aria-label="Close">${MI.ic("cap-close", 16)}</button>`;
  applyAppearance();
  render();
  if (q.get("demo") === "arrive") requestArrives(+(q.get("wait") || 900));
  if (q.get("demo") === "land") MC.wait(+(q.get("wait") || 600)).then(() => answerRequest("allow"));
  root.removeAttribute("data-booting");
})();

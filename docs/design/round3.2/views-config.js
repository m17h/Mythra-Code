/* Mythra Code 2.0 · round 3.2 · views: the layers over the main area. Settings (with Appearance),
 * a project's page (instructions, agents, checks and Run, skills), and project setup. */
(function () {
  "use strict";
  const V = (window.MV = window.MV || {});
  const ic = (n, s, c) => MI.ic(n, s, c);
  const esc = MC.esc;
  const kbd = MC.kbd;
  const chev = () => ic("chevron-down", 12, "chev");

  const sw = (on, label, act = "noop") => `<button class="switch" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-act="${act}"></button>`;
  const srow = (t, d, r, extra = "") => `<div class="srow"${extra}><div class="l"><div class="t">${t}</div>${d ? `<div class="d">${d}</div>` : ""}</div><div class="r">${r}</div></div>`;
  const segc = (name, value, opts) =>
    `<div class="segc" role="radiogroup" aria-label="${esc(name)}">${opts.map(([v, l, icon]) => `<button role="radio" aria-checked="${value === v}" data-act="ap:${name}:${v}">${value === v ? `<span class="thumb" data-share="seg-${name}"></span>` : ""}${icon ? ic(icon, 14) : ""}${l}</button>`).join("")}</div>`;

  function head(S, title, meta = "", extra = "") {
    const toggle = S.sb !== "open" ? `<button class="ib" data-act="sidebar" aria-label="Show sidebar" data-tip="Show sidebar" data-kbd="Ctrl+B">${ic("sidebar")}</button>` : "";
    /* Back sits on the left: a close X on the right would sit beside the window's own close button. */
    return `<header class="lay-head">${toggle}<button class="ib" data-act="layer-close" aria-label="Back" data-tip="Back" data-kbd="Esc">${ic("arrow-left")}</button><h1 class="lay-title">${title}${meta ? `<span class="meta">${meta}</span>` : ""}</h1>${extra}</header>`;
  }
  function nav(S, list, cur, act, label) {
    return `<nav class="lay-nav" aria-label="${label}">${list.map(([id, l, icon]) => `<button class="row" data-act="${act}" data-id="${id}"${cur === id ? ' aria-current="page"' : ""}>${cur === id ? `<span class="navsel" data-share="nav-${act}"></span>` : ""}${ic(icon)}<span>${l}</span></button>`).join("")}</nav>`;
  }

  /* ───────── Settings ───────── */
  const SETTINGS = [
    ["general", "General", "sliders"], ["appearance", "Appearance", "palette"], ["providers", "Providers", "plug"],
    ["subagents", "Sub-agents", "agents"], ["relay", "Agent Relay", "relay"], ["keyboard", "Keyboard", "keyboard"],
  ];

  function preview(mode) {
    return `<div class="pvw" data-scope="${mode}">
      <div class="pvw-side"><div class="pvw-row">${ic("compose", 12)}New thread</div><div class="pvw-row">${ic("inbox", 12)}Inbox</div>
        <div class="pvw-row p">mythra-code</div><div class="pvw-row sel">Queue entries survive a…</div><div class="pvw-row"><span class="dot"></span>Benchmark tokenizer</div><div class="pvw-row">Tray count includes chi…</div></div>
      <div class="pvw-main"><div class="pvw-bubble">Persist held entries and replay them on boot.</div>
        <div class="pvw-prose">Held entries only live in memory today. I now persist them in <code>store.ts</code> and replay them from <code>boot.ts</code>.</div>
        <div class="pvw-req"><span class="dot"></span><b>Opus</b> wants to run a command<div class="pvw-btns"><span class="pvw-btn key">Allow once</span><span class="pvw-btn">Deny</span></div></div>
        <div class="pvw-cz"><i></i></div></div>
      <span class="pvw-tag">${mode === "light" ? "Light" : "Dark"}</span></div>`;
  }

  function appearance(S) {
    const A = S.ap;
    const themes = [["mythra", "Mythra"], ["warm", "Warm"], ["slate", "Slate"], ["contrast", "High contrast"]];
    const accents = [["orange", "Orange"], ["amber", "Amber"], ["teal", "Teal"], ["blue", "Blue"], ["violet", "Violet"], ["magenta", "Magenta"], ["graphite", "Graphite"]];
    const mode = document.documentElement.dataset.mode || "dark";
    const fonts = { "segoe-var": "Segoe UI Variable", segoe: "Segoe UI", bahnschrift: "Bahnschrift" };
    const codeFonts = { "cascadia-mono": "Cascadia Mono", "cascadia-code": "Cascadia Code", consolas: "Consolas" };
    return `<h2 class="set-title">Appearance</h2><p class="set-sub">Changes apply as you make them. The preview shows both modes, so a theme works by day and by night.</p>
      <div class="preview" aria-label="Preview of light and dark">${preview("light")}${preview("dark")}</div>
      <div class="group"><div class="rows">
        ${srow("Mode", "System follows Windows.", segc("mode", A.modePref, [["system", "System", "contrast"], ["light", "Light", "sun"], ["dark", "Dark", "moon"]]))}
        <div class="srow col"><div class="l"><div class="t">Theme</div><div class="d">Tints every surface. The text stays readable at the same contrast.</div></div>
          <div class="themes" role="radiogroup" aria-label="Theme">${themes.map(([v, l]) => `<button class="theme" role="radio" aria-checked="${A.theme === v}" data-act="ap:theme:${v}" data-theme="${v}"><div class="sw"><div data-scope="light"><i></i><b></b></div><div data-scope="dark"><i></i><b></b></div></div><div class="nm"><span>${l}</span>${A.theme === v ? ic("check", 14) : ""}</div></button>`).join("")}</div></div>
        ${srow("Accent", "Marks what needs you: a waiting request, the Desk count. Nothing else.", `<div class="swatches" role="radiogroup" aria-label="Accent">${accents.map(([v, l]) => `<button class="swatch" role="radio" aria-checked="${A.accent === v}" aria-label="${l}" data-tip="${l}" data-act="ap:accent:${v}" data-accent="${v}"><i data-scope="${mode}"></i></button>`).join("")}</div>`)}
        ${srow("Interface font", "", `<button class="select" data-act="pop" data-pop="set-uifont" aria-haspopup="menu"><span>${fonts[A.uiFont]}</span>${ic("chevron-down", 14)}</button>`)}
        ${srow("Code font", "", `<button class="select" data-act="pop" data-pop="set-codefont" aria-haspopup="menu"><span style="font-family:var(--font-mono)">${codeFonts[A.codeFont]}</span>${ic("chevron-down", 14)}</button>`)}
        ${srow("Conversation text", "The size of messages and replies. Menus and lists keep theirs.", `<div class="slider"><input type="range" min="13" max="17" step="1" value="${A.text}" data-input="ap-text" aria-label="Conversation text size"><span class="num">${A.text} px</span></div>`)}
        ${srow("Density", "How tall rows and controls are.", segc("density", A.density, [["compact", "Compact"], ["default", "Default"], ["comfortable", "Roomy"]]))}
        ${srow("Motion", "Reduced: nothing slides or scales. Changes fade quickly instead.", segc("motion", A.motion, [["system", "System"], ["full", "Full"], ["reduced", "Reduced"]]))}
      </div></div>`;
  }

  /* One choice with a sentence each: what happens to your agents is the point, so it's spelled out */
  const choice = (act, id, on, t, d, tag = "") => `<button class="choice" role="radio" aria-checked="${on}" data-act="${act}" data-id="${id}"><span class="radio" aria-hidden="true">${on ? '<i data-share="radio-close"></i>' : ""}</span><span class="ct"><span class="t">${t}${tag ? `<span class="tag">${tag}</span>` : ""}</span><span class="d">${d}</span></span></button>`;
  const TITLE_MODELS = { auto: ["Same provider as the thread", ""], haiku: ["Haiku 5.5", "claude"], sonnet: ["Sonnet 5.5", "claude"], mini: ["gpt-6.3-mini", "codex"], gpt: ["gpt-6.3", "codex"] };

  function general(S) {
    const tm = TITLE_MODELS[S.titles.model] || TITLE_MODELS.auto;
    const tmLogo = tm[1] ? V.provider(tm[1]) : `<span class="logo-pair">${V.provider("claude")}${V.provider("codex")}</span>`;
    const off = !S.titles.on;
    const tmD = S.titles.model === "auto" ? "Haiku 5.5 for Claude threads, gpt-6.3-mini for Codex threads." : "For every thread, through your own plan or key.";
    return `<h2 class="set-title">General</h2><p class="set-sub">What closing the window does, how new threads get their names, and what Mythra tells you.</p>
      <div class="group"><h3 class="group-title">Window</h3><div class="rows">
        <div class="srow col"><div class="l"><div class="t">When I close the window</div></div>
          <div class="choices" role="radiogroup" aria-label="When I close the window">
            ${choice("close-pref", "quit", S.closeAction === "quit", "Quit Mythra Code", "Closes the app. If agents are working, Mythra asks before it stops them, and they show as interrupted next time.", "Default")}
            ${choice("close-pref", "tray", S.closeAction === "tray", "Keep running in the tray", "Agents keep working with the window closed. Open it again or quit from the tray icon.")}
          </div></div>
        ${srow("Start when you sign in", "Opens Mythra Code when you sign in to Windows.", sw(false, "Start when you sign in"))}
      </div></div>
      <div class="group"><h3 class="group-title">Thread titles</h3><div class="rows">
        ${srow("Name new threads for me", "After your first message, a small, fast model writes a short title. A title you've edited is never replaced.", sw(S.titles.on, "Name new threads for me", "titles-toggle"))}
        ${srow("Written by", tmD, `<button class="select model-select" data-act="pop" data-pop="title-model" aria-haspopup="menu" aria-expanded="${S.pop === "title-model"}"${off ? " disabled" : ""}>${tmLogo}<span>${tm[0]}</span>${ic("chevron-down", 14)}</button>`, off ? ' aria-disabled="true"' : "")}
        <div class="title-eg"${off ? ' aria-disabled="true"' : ""}><span class="lbl">For example</span><span class="ask ell">“Held queue entries are lost when the engine restarts. Persist them…”</span>${ic("arrow-right", 14)}<span class="out">${off ? "Held queue entries are lost when the engine re…" : "Queue entries survive an engine restart"}</span></div>
      </div></div>
      <div class="group"><h3 class="group-title">Notifications</h3><div class="rows">
        ${srow("Notify me when something is waiting on me", "Questions, approvals, failed checks and finished threads. Not every message.", sw(true, "Notifications"))}
      </div></div>`;
  }
  function voiceAndUpdates() {
    return `
      <div class="group"><h3 class="group-title">Voice</h3><div class="rows">
        ${srow("Hold to talk", "Dictate into any message box.", kbd("Ctrl+Space"))}
        ${srow("Language", "", `<button class="select" data-act="noop"><span>English (United States)</span>${ic("chevron-down", 14)}</button>`)}
        ${srow("Read replies aloud", "When you sent the message by voice.", sw(false, "Read replies aloud"))}
      </div></div>
      <div class="group"><h3 class="group-title">Updates</h3><div class="rows">
        ${srow("Alpha channel", "Version 2.0.0-alpha.3 · checked 10:02", `<button class="btn" data-act="noop">Check now</button>`)}
      </div></div>`;
  }

  /* Sub-agents: one level, like T3 Code's (decisions/0008 §2–3). The guidance goes into the
   * instructions of every agent that can start sub-agents; a chat overrides it. */
  function subagents(S) {
    const models = `<div class="models-hint"><span class="lbl">Models you can name</span>${[["claude", "Opus 5.5"], ["claude", "Sonnet 5.5"], ["claude", "Haiku 5.5"], ["claude", "Fable 5.2"], ["codex", "gpt-6.3"], ["codex", "gpt-6.3-mini"]].map(([p, m]) => `<span class="mh">${V.provider(p, 12)}${m}</span>`).join("")}</div>`;
    return `<h2 class="set-title">Sub-agents</h2><p class="set-sub">An agent can start sub-agents to split up its work. Sub-agents work for that agent: they ask it, not you, and they can't start sub-agents of their own.</p>
      <div class="group"><div class="field guide">
        <label for="guide">How and when to use other models as sub-agents</label>
        <textarea id="guide" class="input area" data-k="guide" data-input="guide" rows="5" spellcheck="true" placeholder="Use GPT for code review. Use Haiku for quick searches.">${esc(S.guide)}</textarea>
        <p class="note">${ic("info", 14)}<span>What you say in a chat overrides this.</span></p>
        ${models}
      </div></div>
      <div class="group"><div class="rows">
        ${srow("Access", "The same as the agent that starts them, never more. Their requests go to that agent.", '<span class="tag">Same as the thread</span>')}
        ${srow("At most at once", "Per thread. More wait in a queue until one finishes.", '<span class="tag">4</span><button class="btn ghost sm" data-act="noop">Change</button>')}
      </div></div>`;
  }
  function providers() {
    return `<h2 class="set-title">Providers</h2><p class="set-sub">The agents Mythra runs, and how each one is paid for.</p>
      <div class="group"><div class="rows">
        ${srow(`${V.provider("claude", 16)}Claude Code`, '<span class="ok-line">' + ic("check-circle", 14) + "Signed in · Claude Max · 2.6.1</span>", `<button class="btn" data-act="noop">Manage</button>`)}
        ${srow(`${V.provider("codex", 16)}Codex`, '<span class="ok-line">' + ic("check-circle", 14) + "Signed in · ChatGPT Pro · 0.98.0</span>", `<button class="btn" data-act="noop">Manage</button>`)}
      </div></div>
      <div class="group"><h3 class="group-title">API keys</h3><div class="rows">
        ${srow(`${V.provider("claude", 16)}Claude API key`, "For Claude models your plan doesn't include, like Fable 5.2.", `<span class="tag mono">sk-ant-…4f2a</span><button class="btn ghost sm" data-act="noop">Replace</button>`)}
        ${srow(`${V.provider("codex", 16)}Codex API key`, "An OpenAI key, for Codex models your plan doesn't include.", `<span class="tag mono">sk-…91c0</span><button class="btn ghost sm" data-act="noop">Replace</button>`)}
        ${srow("Weekly spending limit", "Agents on API keys pause at the limit and ask you.", `<span class="tag">$100</span><button class="btn ghost sm" data-act="noop">Change</button>`)}
      </div></div>`;
  }
  function relay() {
    return `<h2 class="set-title">Agent Relay</h2><p class="set-sub">Keeps your skills and your own instruction files the same on every computer.</p>
      <div class="group"><div class="rows">
        ${srow("Sync", '<span class="ok-line">' + ic("check-circle", 14) + "In step with your other computers · synced 10:31</span>", `<button class="btn" data-act="noop">${ic("sync", 14)}Sync now</button>`)}
        ${srow("What syncs", "34 skills, ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md", `<button class="btn ghost" data-act="noop">Choose…</button>`)}
      </div></div>`;
  }
  function keyboard() {
    const keys = [
      ["Search and commands", "Ctrl+K"], ["New thread", "Ctrl+N"], ["Inbox", "Ctrl+1"], ["Show or hide the sidebar", "Ctrl+B"],
      ["Show or hide agents", "Ctrl+Shift+A"], ["Show or hide Run and Terminal", "Ctrl+J"], ["Terminal", "Ctrl+`"], ["Run", "F5"], ["Stop the run", "Shift+F5"],
      ["Stop the agent", "Ctrl+."], ["Allow, or answer", "Ctrl+Enter"], ["Deny", "Ctrl+Backspace"], ["Settings", "Ctrl+,"],
      ["Back. From a sub-agent, to its thread (so do Esc and the Back button)", "Alt+←"], ["Forward", "Alt+→"], ["Close a menu, palette or page; leave a sub-agent", "Esc"],
    ];
    return `<h2 class="set-title">Keyboard</h2><p class="set-sub">Everything is one step away. Esc closes things; it never stops an agent.</p>
      <div class="group"><div class="rows">${keys.map(([l, k]) => srow(l, "", kbd(k))).join("")}</div></div>`;
  }

  function settings(S) {
    const sec = S.settings;
    const body = { general: () => general(S) + voiceAndUpdates(), appearance: () => appearance(S), providers, subagents: () => subagents(S), relay, keyboard }[sec]();
    return `<section class="layer" data-k="layer-settings" data-enter="layer" data-exit="layer" role="dialog" aria-label="Settings">${head(S, "Settings")}
      <div class="lay-body">${nav(S, SETTINGS, sec, "set-sec", "Settings sections")}
        <div class="lay-main" data-scroll="layer"><div class="lay-in" data-k="s-${sec}" data-enter="fade" data-flip="layer-in">${body}</div></div></div></section>`;
  }

  /* ───────── A project's page ───────── */
  const PROJECT = [["instructions", "Instructions", "book"], ["agents", "Agents", "agents"], ["checks", "Checks & Run", "checks"], ["skills", "Skills", "sparkle"], ["general", "General", "sliders"]];

  function mdLines(text) {
    return text.split("\n").map((l) => {
      const e = esc(l);
      if (l.startsWith("#")) return `<span class="h">${e}</span>`;
      return e.replace(/\*\*([^*]+)\*\*/g, '<span class="s">**$1**</span>');
    });
  }
  /* One row per line of the file, so a wrapped line keeps its own number. */
  const edRows = (lines) => `<div class="ed-body">${lines.map((l, i) => `<div class="ed-ln"><span class="g">${i + 1}</span><span class="x">${l || " "}</span></div>`).join("")}</div>`;
  function instructions(S) {
    const P = MD.project;
    const sel = S.layerSel;
    const lines = mdLines(P.agentsMd);
    const layer = P.layers.find((l) => l.id === sel) || P.layers[1];
    const note = layer.needs
      ? `<div class="ed-note">${ic("info", 14)}<span class="grow">packages/core/CLAUDE.md has rules AGENTS.md doesn't. Agents would read different instructions.</span><button class="btn sm" data-act="noop">Use AGENTS.md</button><button class="btn sm" data-act="noop">Use CLAUDE.md</button><button class="btn ghost sm" data-act="noop">Keep both</button></div>`
      : "";
    const file = sel === "global" ? "~/.claude/CLAUDE.md" : sel === "core" ? "packages/core/AGENTS.md" : "AGENTS.md";
    return `<h2 class="set-title">Instructions</h2><p class="set-sub">What every agent reads before it starts, in this order. CLAUDE.md imports AGENTS.md, so Claude Code and Codex read the same rules.</p>
      <div class="md"><div><div class="layers" role="listbox" aria-label="Instruction layers">${P.layers.map((l) => `<button class="lyr" role="option" data-act="layer-sel" data-id="${l.id}" aria-current="${l.id === sel}" aria-selected="${l.id === sel}"><span class="n">${l.n}</span><span class="t">${esc(l.t)}</span><span class="s ${l.needs ? "needs" : "t3"}">${esc(l.s)}</span><span class="d">${esc(l.d)}</span></button>`).join("")}</div>
        <button class="lyr-add" data-act="noop">${ic("plus", 14)}Add rules for a folder</button><p class="merge-note">Later layers add to earlier ones and win where they disagree.</p></div>
        <div class="editor" data-k="ed-${sel}" data-enter="fade">${note}
          <div class="ed-head">${ic("file", 14)}<span class="path">${file}</span>${sel === "project" ? '<span class="meta">CLAUDE.md imports it</span>' : ""}<span class="end"><button class="btn ghost sm" data-act="noop">${ic("external", 14)}Open in editor</button></span></div>
          ${edRows(lines)}
          <div class="ed-foot">${sw(true, "Keep CLAUDE.md importing AGENTS.md")}<span>Keep <span class="mono">CLAUDE.md</span> importing this file</span><span class="end"><span class="meta">Saved 10:12</span></span></div>
        </div></div>`;
  }
  function agents() {
    const P = MD.project;
    const pick = (icon, label) => `<button class="role-pick" data-act="noop">${icon}<span>${esc(label)}</span>${chev()}</button>`;
    return `<h2 class="set-title">Agents</h2><p class="set-sub">Which model does what in this project, and what it may do without asking.</p>
      <div class="group"><h3 class="group-title">Roles<span class="meta">Preset: <button class="link-btn" data-act="noop">Balanced</button></span></h3><div class="rows">
        ${P.roles.map((r) => srow(esc(r.t), esc(r.d), `${pick(V.provider(r.provider), r.model)}${pick(ic("shield", 14), r.access)}${pick(MI.effort(r.effort), r.effort[0].toUpperCase() + r.effort.slice(1))}`)).join("")}
      </div></div>
      <div class="group"><h3 class="group-title">Commands</h3><div class="rows">
        ${srow("Always allowed", `<div class="tags" style="margin-top:6px">${P.allow.map((c) => `<span class="tag mono">${esc(c)}</span>`).join("")}</div>`, `<button class="btn ghost sm" data-act="noop">Edit</button>`)}
        ${srow("Always ask", `<div class="tags" style="margin-top:6px">${P.ask.map((c) => `<span class="tag">${esc(c)}</span>`).join("")}</div>`, `<button class="btn ghost sm" data-act="noop">Edit</button>`)}
      </div></div>
      <p class="src">${ic("file", 12)}<span>Shared with the repo in <span class="mono">.mythra/project.json</span> · 1 personal override on this PC: Threads use High effort</span></p>`;
  }
  function checks() {
    const P = MD.project;
    return `<h2 class="set-title">Checks &amp; Run</h2><p class="set-sub">Run starts your app. Checks prove a thread is done before it lands on your Desk.</p>
      <div class="group"><h3 class="group-title">Run</h3><div class="rows">
        ${P.run.map((r) => srow(`${esc(r.name)}${r.def ? ' <span class="tag">F5</span>' : ""}`, `<span class="mono">${esc(r.cmd)}</span>`, `<button class="btn ghost sm" data-act="noop">Edit</button>`)).join("")}
      </div><button class="btn ghost sm" style="margin-top:8px" data-act="noop">${ic("plus", 14)}Add a command</button></div>
      <div class="group"><h3 class="group-title">Checks</h3><div class="rows">
        ${P.checks.map((c) => srow(`<span class="mono">${esc(c.cmd)}</span>`, c.note ? esc(c.note) : "", sw(c.on, c.cmd))).join("")}
      </div></div>
      <div class="group"><h3 class="group-title">New worktrees</h3><div class="rows">${srow("Prepare with", `<span class="mono">${esc(P.prepare)}</span>`, `<button class="btn ghost sm" data-act="noop">Edit</button>`)}</div></div>`;
  }
  function skills() {
    return `<h2 class="set-title">Skills</h2><p class="set-sub">What agents in this project can reach for. Your Agent Relay skills, plus this project's own.</p>
      <div class="group"><div class="rows">${MD.project.skills.map((k) => srow(`<span class="mono">${esc(k.name)}</span><span class="tag">${esc(k.from)}</span>`, esc(k.d), sw(k.on, k.name))).join("")}</div></div>`;
  }
  function projGeneral() {
    return `<h2 class="set-title">General</h2><div class="group"><div class="rows">
      ${srow("Name", "", '<input class="input" value="mythra-code" aria-label="Name" style="width:240px">')}
      ${srow("Default branch", "New worktrees start here.", '<span class="tag mono">main</span>')}
      ${srow("Worktrees", '<span class="mono">C:\\dev\\.worktrees\\mythra-code</span>', '<button class="btn ghost sm" data-act="noop">Change</button>')}
      ${srow("Machine", "Studio, this PC", "")}
    </div></div>`;
  }
  function projectPage(S) {
    const p = MD.projects.find((x) => x.id === S.projectId) || MD.projects[0];
    const sec = S.projectSec;
    const body = { instructions: () => instructions(S), agents, checks, skills, general: projGeneral }[sec]();
    return `<section class="layer" data-k="layer-project" data-enter="layer" data-exit="layer" role="dialog" aria-label="${esc(p.name)} settings">${head(S, `${V.tile(p)}<span>${esc(p.name)}</span>`, `<span class="mono">${esc(p.path)}</span>`, `<button class="btn ghost sm" data-act="noop">${ic("folder", 14)}Open folder</button>`)}
      <div class="lay-body">${nav(S, PROJECT, sec, "proj-sec", "Project sections")}
        <div class="lay-main" data-scroll="layer"><div class="lay-in${sec === "instructions" ? " wide" : ""}" data-k="p-${sec}" data-enter="fade" data-flip="layer-in">${body}</div></div></div></section>`;
  }

  /* ───────── Project setup: prefilled, five steps, "Create" from the first ───────── */
  function setupStep(S) {
    const U = MD.setup;
    const step = S.setupStep;
    if (step === 0) {
      return `<h2 class="set-title">Folder</h2><p class="set-sub">We looked at the folder and filled in what we could.</p>
        <div class="group" style="display:grid;gap:16px"><div class="field"><label>Folder</label><div style="display:flex;gap:8px"><input class="input grow mono" value="${esc(U.folder)}" aria-label="Folder"><button class="btn lg" data-act="noop">Browse…</button></div></div>
        <div class="field"><label>Name</label><input class="input" value="${esc(U.name)}" aria-label="Name" style="max-width:320px"></div></div>
        <div class="group"><h3 class="group-title">What we found</h3><div class="detect">${U.detected.map((d, i) => `<div>${i === 3 ? ic("info", 14, "t3") : ic("check-circle", 14)}<span>${esc(d)}</span></div>`).join("")}</div></div>`;
    }
    if (step === 1) {
      return `<h2 class="set-title">Instructions</h2><p class="set-sub">Agents read AGENTS.md before they start. CLAUDE.md will import it, so there is one copy.</p>
        <div class="group presets" role="radiogroup">${[["Start from what we found", "Commands and folders filled in from the repo.", true], ["Copy from a project", "Start from mythra-code's rules.", false], ["None for now", "You can add them later.", false]].map(([t, d, on]) => `<button class="preset" role="radio" aria-checked="${on}" data-act="noop"><span class="t">${t}</span><span class="d">${d}</span></button>`).join("")}</div>
        <div class="group editor"><div class="ed-head">${ic("file", 14)}<span class="path">AGENTS.md</span><span class="meta">new</span></div>${edRows(['<span class="h"># pocket-ledger</span>', "", '- Install with <span class="s">pnpm install</span>; run with <span class="s">pnpm dev</span>.', '- Before you hand back, run <span class="s">pnpm typecheck</span> and <span class="s">pnpm test</span>.', '- Packages live in <span class="s">packages/</span>; the app is <span class="s">apps/web</span>.', "- Keep changes to the files your task needs."])}</div>`;
    }
    if (step === 2) {
      return `<h2 class="set-title">Agents</h2><p class="set-sub">Pick how much agents may do on their own. You can tune each role later.</p>
        <div class="group presets" role="radiogroup">${[["Careful", "Agents ask before every command and edit.", false, ""], ["Balanced", "Edits are free; commands ask unless you allowed them.", true, "Recommended"], ["Hands-off", "Full access, but only in their own worktree.", false, ""]].map(([t, d, on, tag]) => `<button class="preset" role="radio" aria-checked="${on}" data-act="noop"><span class="t">${t}</span><span class="d">${d}</span>${tag ? `<span class="tag">${tag}</span>` : ""}</button>`).join("")}</div>
        <div class="group"><div class="rows">${srow("Threads", "", `<span class="role-pick">${V.provider("claude")}Opus 5.5</span>`)}${srow("Sub-agents", "Up to 4 at once · they ask the thread's agent", `<span class="role-pick">${V.provider("claude")}Sonnet 5.5</span>`)}${srow("Follow-ups", "Own worktree", `<span class="role-pick">${V.provider("codex")}gpt-6.3</span>`)}</div></div>`;
    }
    if (step === 3) {
      return `<h2 class="set-title">Checks &amp; Run</h2><p class="set-sub">Found in package.json. Checks run before a thread lands on your Desk.</p>
        <div class="group"><h3 class="group-title">Run</h3><div class="rows">${srow("dev", '<span class="mono">pnpm dev</span>', '<span class="tag">F5</span>')}</div></div>
        <div class="group"><h3 class="group-title">Checks</h3><div class="rows">${srow('<span class="mono">pnpm typecheck</span>', "", sw(true, "typecheck"))}${srow('<span class="mono">pnpm test</span>', "", sw(true, "test"))}${srow('<span class="mono">pnpm lint</span>', "Found, but it fails today", sw(false, "lint"))}</div></div>`;
    }
    return `<h2 class="set-title">Skills</h2><p class="set-sub">From your Agent Relay library. Turn on what fits this project.</p>
      <div class="group"><div class="rows">${MD.project.skills.slice(0, 3).map((k) => srow(`<span class="mono">${esc(k.name)}</span>`, esc(k.d), sw(k.name !== "release-notes", k.name))).join("")}</div></div>`;
  }
  function setup(S) {
    const U = MD.setup;
    const step = S.setupStep;
    const steps = `<nav class="lay-nav" aria-label="Steps"><div class="steps">${U.steps.map((t, i) => `<button class="step${i < step ? " done" : ""}" data-act="setup-step" data-id="${i}"${i === step ? ' aria-current="step"' : ""}><span class="n">${i < step ? ic("check", 12) : i + 1}</span><span>${t}</span></button>`).join("")}</div></nav>`;
    const next = step < 4 ? `<button class="btn" data-act="setup-step" data-id="${step + 1}">Next: ${U.steps[step + 1]}</button>` : "";
    return `<section class="layer" data-k="layer-setup" data-enter="layer" data-exit="layer" role="dialog" aria-label="Add project">${head(S, "Add project", `<span class="mono">${esc(U.folder)}</span>`)}
      <div class="lay-body">${steps}<div class="lay-main" data-scroll="layer"><div class="lay-in" data-k="st-${step}" data-enter="fade" data-flip="layer-in">${setupStep(S)}</div></div></div>
      <footer class="lay-foot">${step > 0 ? `<button class="btn ghost" data-act="setup-step" data-id="${step - 1}">Back</button>` : ""}<span class="grow meta">Everything here can change later, in the project's settings.</span>${next}<button class="btn key" data-act="layer-close">Create project</button></footer></section>`;
  }

  V.layer = function (S) {
    if (S.layer === "settings") return settings(S);
    if (S.layer === "project") return projectPage(S);
    if (S.layer === "setup") return setup(S);
    return "";
  };
})();

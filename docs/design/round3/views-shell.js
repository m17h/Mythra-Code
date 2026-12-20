/* Mythra Code 2.0 · round 3 · views: shared helpers, the sidebar, the toolbar and Run control,
 * menus and sheets, the Ctrl+K palette. Views are pure: state in, HTML string out. */
(function () {
  "use strict";
  const V = (window.MV = window.MV || {});
  const ic = (n, s, c) => MI.ic(n, s, c);
  const esc = MC.esc;
  const kbd = MC.kbd;
  const chev = () => ic("chevron-down", 12, "chev");

  /* Inline markdown: `code` and **bold**, escaped first. */
  V.md = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  /* One status column, one meaning per glyph. Keyed by state, so a change pops in (core.js). */
  V.glyph = (s, size = 14) => {
    let g = "";
    if (s === "needs") g = `<span class="dot" data-k="needs" data-enter="pop"></span>`;
    else if (s === "run") g = `<span data-k="run" data-exit="fade">${MI.spinner(size)}</span>`;
    else if (s === "review") g = `<span class="dot review" data-k="review" data-enter="pop"></span>`;
    else if (s === "fail") g = `<span class="g-fail" data-k="fail" data-enter="pop">${ic("x-circle", size)}</span>`;
    else if (s === "pass") g = `<span class="g-pass" data-k="pass" data-enter="pop">${ic("check-circle", size)}</span>`;
    else if (s === "queued" || s === "wait") g = `<span class="g-wait" data-k="wait">${ic("clock", size)}</span>`;
    else if (s === "unverified") g = `<span class="g-wait" data-k="unv">${ic("circle", size)}</span>`;
    return `<span class="glyph">${g}</span>`;
  };
  V.tile = (p) => (p.icon === "mark" ? `<span class="tile mark">${MI.mark(16)}</span>` : `<span class="tile" aria-hidden="true">${esc(p.icon)}</span>`);
  V.provider = (p, size = 14) => ic(p === "codex" ? "codex" : "claude", size);

  /* ───────── Sidebar: New thread, Desk, Add project; then machine › project › thread ───────── */
  V.sidebar = function (S) {
    const r = S.route;
    const cur = (name) => (r.name === name && !S.layer ? ' aria-current="page"' : "");
    const empty = S.states === "empty";
    const dc = empty ? 0 : MS.deskCount(S);
    let list = "";
    if (S.states === "empty") {
      list = `<div class="sb-empty" data-k="empty"><p>No projects yet.</p><p class="t3">Use <b class="t2">Add project</b> above, or drop a folder anywhere in this window.</p></div>`;
    } else {
      const multi = MD.machines.length > 1;
      for (const m of MD.machines) {
        const ps = MD.projects.filter((p) => p.machine === m.id);
        if (!ps.length) continue;
        if (multi) list += `<div class="sb-machine" data-k="m-${m.id}"><span>${esc(m.name)}</span>${m.note === "this PC" ? '<span class="off">this PC</span>' : ""}</div>`;
        for (const p of ps) list += project(S, p);
      }
    }
    return `<div class="sb-top">
      <span class="brand-mark" aria-hidden="true">${MI.mark(18)}</span><span class="brand">Mythra Code</span>
      <button class="ib sm" data-act="palette" aria-label="Search and commands" data-tip="Search and commands" data-kbd="Ctrl+K">${ic("search")}</button>
    </div>
    <nav class="sb-nav" aria-label="Main">
      <button class="row" data-act="new"${S.states === "empty" ? "" : cur("new")}>${ic("compose")}<span>New thread</span><span class="end hover-kbd">${kbd("Ctrl+N")}</span></button>
      <button class="row" data-act="desk"${cur("desk")}>${ic("desk")}<span>Desk</span><span class="end">${dc ? `<span class="count needs" data-k="dc${dc}" data-enter="pop" aria-label="${dc} need you">${dc}</span>` : ""}</span></button>
      <button class="row" data-act="add-project"${S.layer === "setup" ? ' aria-current="page"' : ""}>${ic("folder-plus")}<span>Add project</span></button>
    </nav>
    <div class="sb-list" aria-label="Projects and threads">${list}</div>
    <div class="sb-foot">
      <button class="row" data-act="usage"${cur("usage")}>${ic("gauge")}<span>Usage</span>${empty ? "" : '<span class="end meta">$14.20 today</span>'}</button>
      <button class="row" data-act="settings"${S.layer === "settings" ? ' aria-current="page"' : ""}>${ic("gear")}<span>Settings</span><span class="end hover-kbd">${kbd("Ctrl+,")}</span></button>
    </div>
    <div class="resize" data-resize="sidebar" aria-hidden="true"></div>`;
  };

  function project(S, p) {
    const collapsed = !!S.collapsed[p.id];
    const needs = p.threads.some((t) => MS.status(S, t.id) === "needs");
    const rows = collapsed ? "" : p.threads.map((t) => threadRow(S, t)).join("");
    return `<div class="proj" data-k="p-${p.id}" data-flip="p-${p.id}" data-flip-local data-flip-axis="y"${collapsed ? " data-collapsed" : ""}>
      <div class="proj-head">
        <button class="row prow" data-act="toggle-proj" data-id="${p.id}" aria-expanded="${!collapsed}"${S.layer === "project" && S.projectId === p.id ? ' aria-current="page"' : ""}>${V.tile(p)}<span class="ell">${esc(p.name)}</span>${chev()}<span class="pcount">${collapsed ? (needs ? '<span class="dot" aria-label="needs you"></span>' : p.threads.length) : ""}</span></button>
        <span class="row-acts">
          <button class="ib sm" data-act="new" data-project="${p.id}" aria-label="New thread in ${esc(p.name)}" data-tip="New thread in ${esc(p.name)}">${ic("plus", 14)}</button>
          <button class="ib sm" data-act="project" data-id="${p.id}" aria-label="${esc(p.name)} settings" data-tip="Project settings">${ic("gear", 14)}</button>
        </span>
      </div>${rows}</div>`;
  }

  function threadRow(S, t) {
    const st = MS.status(S, t.id);
    const r = S.route;
    const cur = !S.layer && ((r.name === "thread" && r.id === t.id) || (r.name === "receipt" && t.task));
    let kids = "";
    if (cur && t.id === "queue" && MS.agentsStarted(S)) kids = ["audit", "tests"].map((id) => child(S, id)).join("");
    if (cur && t.task) kids = MD.receipt.attempts.map((a) => attempt(S, a)).join("");
    return `<div class="trow-wrap" data-k="t-${t.id}" data-enter="rise" data-i="${MS.rowIndex(t)}" data-exit="fade">
      <button class="row trow" data-act="open" data-id="${t.id}"${cur ? ' aria-current="page"' : ""} data-tip-overflow>${V.glyph(st)}<span class="title">${esc(t.title)}</span><span class="age">${esc(MS.age(S, t))}</span></button>
      <span class="row-acts"><button class="ib sm" data-act="pop" data-pop="trow:${t.id}" aria-label="More for ${esc(t.title)}" aria-haspopup="menu">${ic("more", 14)}</button></span>
    </div>${kids}`;
  }
  function child(S, id) {
    const a = MD.agents[id];
    const st = MS.agentStatus(S, id);
    const open = S.panel === `agent:${id}`;
    return `<button class="row trow child" data-k="c-${id}" data-act="agent" data-id="${id}"${open ? ' aria-current="true"' : ""} data-enter="fade" data-tip-overflow aria-label="Sub-agent: ${esc(a.title)}">${V.glyph(st === "done" ? "pass" : st, 12)}<span class="title">${esc(a.title)}</span></button>`;
  }
  function attempt(S, a) {
    const sel = S.rsel === a.label && S.route.name === "receipt";
    return `<button class="row trow child" data-k="a-${a.label}" data-act="attempt" data-id="${a.label}"${sel ? ' aria-current="true"' : ""} data-enter="fade"><span class="attempt">${a.label}</span><span class="title">${esc(a.model)}</span>${a.running ? `<span class="glyph">${MI.spinner(12)}</span>` : ""}</button>`;
  }

  /* ───────── Toolbar ───────── */
  V.toolbar = function (S) {
    const r = S.route;
    const open = S.sb === "open";
    const dc = MS.deskCount(S);
    const left = [
      `<button class="ib" data-act="sidebar" aria-label="${open ? "Hide" : "Show"} sidebar" data-tip="${open ? "Hide" : "Show"} sidebar" data-kbd="Ctrl+B">${ic("sidebar")}</button>`,
    ];
    if (!open) {
      left.push(`<button class="ib" data-k="tb-new" data-enter="fade" data-act="new" aria-label="New thread" data-tip="New thread" data-kbd="Ctrl+N">${ic("compose")}</button>`);
      left.push(`<button class="ib desk-ib" data-k="tb-desk" data-enter="fade" data-act="desk" aria-label="Desk${dc ? `, ${dc} need you` : ""}" data-tip="Desk" data-kbd="Ctrl+1">${ic("desk")}${dc ? `<span class="badge" data-k="b${dc}" data-enter="pop">${dc}</span>` : ""}</button>`);
    }
    left.push('<span class="tb-gap"></span>', crumb(S));
    const right = [];
    if (r.name === "thread") {
      if (S.states !== "error") right.push(checkout(S));
      right.push(V.runControl(S));
      right.push(`<button class="ib" data-act="terminal" aria-pressed="${S.panel === "term"}" aria-label="Terminal" data-tip="${S.panel === "term" ? "Hide terminal" : "Terminal"}" data-kbd="Ctrl+\`">${ic("terminal")}</button>`);
    }
    if (r.name === "thread") right.push(`<button class="ib" data-act="pop" data-pop="thread-menu" aria-label="Thread actions" aria-haspopup="menu" aria-expanded="${S.pop === "thread-menu"}">${ic("more")}</button>`);
    return `<div class="tb-left" data-flip="tb-left">${left.join("")}</div><div class="tb-right">${right.join("")}</div>`;
  };

  function crumb(S) {
    const r = S.route;
    const here = (t) => `<span class="here" data-tip-overflow>${esc(t)}</span>`;
    const up = (p) => `<button class="up" data-act="project" data-id="${p.id}" data-tip="Project settings">${esc(p.name)}</button><span class="slash">/</span>`;
    let inner = "";
    if (r.name === "thread") {
      const { p, t } = MS.find(r.id);
      inner = up(p) + here(t.title);
    } else if (r.name === "receipt") inner = up(MD.projects[0]) + here(MD.receipt.title);
    else if (r.name === "new") inner = here(S.states === "empty" ? "Welcome" : "New thread");
    else if (r.name === "desk") inner = here("Desk");
    else if (r.name === "usage") inner = here("Usage");
    return `<nav class="crumb" aria-label="You are here">${inner}</nav>`;
  }

  function checkout(S) {
    const b = MS.find(S.route.id).t.branch || "main";
    return `<button class="chip checkout" data-flip="checkout" data-act="pop" data-pop="checkout" aria-haspopup="dialog" aria-expanded="${S.pop === "checkout"}" aria-label="Checkout: ${b === "main" ? "the main checkout" : `worktree ${esc(b)}`}">${ic(b === "main" ? "folder" : "branch", 14)}<span class="ell">${esc(b)}</span>${chev()}</button>`;
  }

  /* The Run control: one home, every state. The main part shows or hides the output. */
  V.runControl = function (S) {
    const st = MS.runState(S);
    if (S.states === "error") return `<div class="runc" data-k="runc" role="group" aria-label="Run" aria-disabled="true"><button disabled data-tip="Waiting for the engine">${ic("play", 14, "play")}<span>Run</span></button></div>`;
    const menu = `<button data-act="pop" data-pop="run-menu" aria-label="Run options" aria-haspopup="menu" aria-expanded="${S.pop === "run-menu"}">${ic("chevron-down", 14)}</button>`;
    const shown = S.panel === "run";
    if (st === "idle") {
      return `<div class="runc" data-k="runc" role="group" aria-label="Run"><button data-act="run" data-tip="Run pnpm dev" data-kbd="F5">${ic("play", 14, "play")}<span>Run</span></button>${menu}</div>`;
    }
    const label = st === "starting" ? "Starting" : st === "exited" ? "Exited" : "Running";
    const lamp = st === "starting" ? MI.spinner(12) : `<span class="dot ${st === "exited" ? "fail" : "live"}" data-k="lamp-${st}" data-enter="pop"></span>`;
    const time = st === "exited" ? '<span class="time">code 1</span>' : `<span class="time" data-tick="run">${MS.runTime(S)}</span>`;
    const second = st === "exited"
      ? `<button class="stop" data-act="run" aria-label="Run again" data-tip="Run again" data-kbd="F5">${ic("restart", 14)}</button>`
      : `<button class="stop" data-act="run-stop" aria-label="Stop pnpm dev" data-tip="Stop pnpm dev" data-kbd="Shift+F5">${ic("stop", 12)}</button>`;
    return `<div class="runc" data-k="runc" role="group" aria-label="Run"><button data-act="run-output" aria-pressed="${shown}" data-tip="${shown ? "Hide" : "Show"} output"><span class="state">${lamp}</span><span>${label}</span>${time}</button>${second}${menu}</div>`;
  };

  /* ───────── Menus and sheets ───────── */
  const mi = (act, icon, label, hint = "", extra = "") =>
    `<button class="mi" role="menuitem" data-act="${act}"${extra}>${icon ? ic(icon) : ""}<span>${label}</span>${hint ? `<span class="hint">${hint}</span>` : ""}</button>`;
  const radio = (act, label, on, sub = "", icon = "") =>
    `<button class="mi" role="menuitemradio" aria-checked="${on}" data-act="${act}">${icon}<span>${label}${sub ? ` <span class="sub">${sub}</span>` : ""}</span>${on ? ic("check", 16, "tick") : ""}</button>`;
  const sep = '<div class="msep" role="separator"></div>';

  const POPS = {
    "run-menu": (S) => ({
      align: "end", label: "Run options",
      html: `<div class="mlabel">Commands</div>${radio("noop", "dev", true, "pnpm dev")}${radio("noop", "web only", false, "pnpm --filter web dev")}${sep}
        ${MS.runState(S) === "running" ? mi("run-restart", "restart", "Restart", kbd("F5")) + mi("noop", "external", "Open localhost:5173") : ""}${mi("run-output", "terminal", S.panel === "run" ? "Hide output" : "Show output")}${sep}
        ${mi("project-checks", "sliders", "Edit commands…")}`,
    }),
    checkout: (S) => {
      const { p, t } = MS.find(S.route.id);
      const b = t.branch || "main";
      const main = b === "main";
      const path = main ? p.path : t.id === "queue" ? MD.thread.worktree : `C:\\dev\\.worktrees\\${p.name}\\${b}`;
      return {
        align: "end", cls: "wide", label: "Checkout",
        html: `<div class="sheet-head"><span>${main ? "The main checkout" : "Worktree"}</span><span class="meta">${main ? "shared with you" : `from ${esc(MD.thread.base)}`}</span></div>
          <div class="mfoot mono path">${esc(path)}</div>${sep}
          ${mi("noop", "external", "Open in VS Code")}${mi("noop", "folder", "Open folder")}${mi("noop", "copy", "Copy path")}${sep}
          ${main ? mi("noop", "worktree", "Move to a new worktree…") : mi("noop", "arrow-left", "Hand off to the main checkout…") + mi("noop", "pr", "Create a pull request…")}`,
      };
    },
    "thread-menu": () => ({
      align: "end", label: "Thread actions",
      html: `${mi("noop", "pencil", "Rename", kbd("F2"))}${mi("noop", "flag", "Pin a Done-when…")}${mi("noop", "launch", "Launch a follow-up…")}${mi("noop", "fork", "Fork from here")}${sep}
        ${mi("noop", "link", "Copy link")}${mi("noop", "download", "Export transcript")}${sep}${mi("noop", "archive", "Archive", kbd("Ctrl+Shift+A"))}`,
    }),
    trow: () => ({
      label: "Thread",
      html: `${mi("noop", "pencil", "Rename")}${mi("noop", "pin", "Pin to top")}${mi("noop", "external", "Open in a new window")}${sep}${mi("noop", "archive", "Archive")}`,
    }),
    shell: () => ({
      align: "end", label: "New terminal",
      html: `<div class="mlabel">New terminal</div>${MD.shells.map((s) => mi(`term-new:${s.id}`, "terminal", esc(s.name))).join("")}${sep}${mi("noop", "sliders", "Default shell…")}`,
    }),
    /* One chip for who thinks and how hard: the model list, then effort as one row. */
    model: (S, where) => {
      const agent = where === "panel" && S.panel && S.panel.startsWith("agent:") ? MD.agents[S.panel.slice(6)] : null;
      const cur = agent ? agent.model : "Opus 5.5";
      const effort = agent ? agent.effort : S.effort;
      const m = (name, sub, prov) => radio("noop", name, cur === name, sub, ic(prov));
      return {
        label: "Model and effort",
        html: `<div class="mlabel">Claude Code · Claude Max</div>${m("Opus 5.5", "", "claude")}${m("Sonnet 5.5", "", "claude")}${m("Haiku 5.5", "", "claude")}${m("Fable 5.2", "API key", "claude")}
          <div class="mlabel">Codex · ChatGPT Pro</div>${m("gpt-6.3", "", "codex")}${m("gpt-6.3-mini", "", "codex")}${sep}
          <div class="mlabel">Effort</div><div class="mseg" role="group" aria-label="Effort">${["Low", "Medium", "High", "Max"].map((x) => `<button role="menuitemradio" aria-checked="${effort === x}" data-act="${agent ? "noop" : `effort:${x}`}">${x}</button>`).join("")}</div>
          <div class="mfoot">${agent ? "Applies to this sub-agent only." : "Higher effort thinks longer before it acts. Max is slower and uses more of your plan."}</div>`,
      };
    },
    access: () => ({
      label: "Access",
      html: `${radio("noop", "Read only", false)}${radio("noop", "Ask first", true)}${radio("noop", "Edit files", false, "asks before commands")}${radio("noop", "Full access", false, "own worktree only")}
        <div class="mfoot">Applies to this thread. Project default: Ask first.</div>`,
    }),
    "ctx-project": (S) => ({
      label: "Project",
      html: MD.projects.map((p) => radio(`ctx-project:${p.id}`, esc(p.name), S.newProject === p.id, p.machine === "mbp" ? "MacBook Pro" : "", V.tile(p))).join("") + sep + mi("add-project", "folder-plus", "Add project…"),
    }),
    "ctx-tree": () => ({
      label: "Where it works",
      html: `${radio("noop", "New worktree from main", true)}${radio("noop", "This checkout", false, "main")}${radio("noop", "Existing worktree…", false)}<div class="mfoot">A worktree keeps this thread's changes apart until you keep them.</div>`,
    }),
    "receipt-more": (S) => ({
      align: "end", label: `More for attempt ${S.rsel}`,
      html: `${mi("noop", "arrow-left", "Hand off to the main checkout…")}${mi("noop", "pr", "Create a pull request…")}${sep}${mi("noop", "external", "Open in VS Code")}${mi("noop", "copy", "Copy branch name")}`,
    }),
    "desk-machine": () => ({ align: "end", label: "Machines", html: `${radio("noop", "All machines", true)}${radio("noop", "Studio", false, "this PC")}${radio("noop", "MacBook Pro", false)}` }),
    "usage-range": () => ({ align: "end", label: "Range", html: `${radio("noop", "Last 7 days", true)}${radio("noop", "Last 30 days", false)}${radio("noop", "This month", false)}` }),
    "set-uifont": (S) => ({ align: "end", label: "Interface font", html: [["segoe-var", "Segoe UI Variable"], ["segoe", "Segoe UI"], ["bahnschrift", "Bahnschrift"]].map(([v, l]) => radio(`ap:uiFont:${v}`, l, S.ap.uiFont === v)).join("") }),
    "set-codefont": (S) => ({ align: "end", label: "Code font", html: [["cascadia-mono", "Cascadia Mono"], ["cascadia-code", "Cascadia Code"], ["consolas", "Consolas"]].map(([v, l]) => radio(`ap:codeFont:${v}`, l, S.ap.codeFont === v)).join("") }),
    "strip-done": (S) => ({ cls: "sheet", label: "Done when", html: V.sheetDone(S) }),
    "strip-agents": (S) => ({ cls: "sheet", label: "Agents", html: V.sheetAgents(S) }),
    "strip-follow": (S) => ({ cls: "sheet", label: "Follow-up", html: V.sheetFollow(S) }),
  };

  POPS["model-p"] = (S) => POPS.model(S, "panel");
  POPS["access-p"] = POPS.access;

  function popover(S, id) {
    const [base, arg] = id.split(":");
    const fn = POPS[base];
    if (!fn) return "";
    const o = fn(S, arg);
    const sheet = (o.cls || "").includes("sheet");
    return `<div class="pop ${o.cls || ""}" data-k="pop-${id}" data-for="${id}" data-align="${o.align || "start"}" role="${sheet ? "dialog" : "menu"}" aria-label="${o.label}" data-enter="${sheet ? "sheet" : "menu"}" data-exit="menu">${o.html}</div>`;
  }

  /* ───────── The palette ───────── */
  function palette(S) {
    const items = MS.paletteItems(S);
    let html = "";
    let g = "";
    items.forEach((it, i) => {
      if (it.group !== g) {
        g = it.group;
        html += `<div class="pal-group">${esc(g)}</div>`;
      }
      html += `<button class="pal-item" role="option" data-k="pi-${it.key}" data-act="${it.act}"${it.id ? ` data-id="${it.id}"` : ""} data-i="${i}"${i === S.palSel ? " data-active" : ""} aria-selected="${i === S.palSel}">${it.icon}<span class="ell">${it.label}</span>${it.sub ? `<span class="sub">${esc(it.sub)}</span>` : ""}<span class="end">${it.kbd ? kbd(it.kbd) : ""}</span></button>`;
    });
    if (!items.length) html = `<div class="pal-empty">Nothing matches “${esc(S.palQ)}”. Press Enter to start a new thread with it.</div>`;
    return `<div class="palette" data-k="palette" role="dialog" aria-modal="true" aria-label="Search and commands" data-enter="palette" data-exit="palette">
      <div class="pal-in">${ic("search", 16)}<input class="pal-q" data-k="pal-q" placeholder="Search threads, projects and commands" aria-label="Search threads, projects and commands" autocomplete="off" spellcheck="false">${kbd("Esc")}</div>
      <div class="pal-list" role="listbox">${html}</div>
      <div class="pal-foot"><span>${kbd("↑")}${kbd("↓")} move</span><span>${kbd("Enter")} open</span><span>${kbd("Ctrl+Enter")} open in the panel</span></div>
    </div>`;
  }

  V.overlay = function (S) {
    let out = "";
    if (S.pop) out += popover(S, S.pop);
    if (S.palette) out += `<div class="scrim" data-k="scrim" data-act="palette-close" data-enter="fade" data-exit="fade"></div>${palette(S)}`;
    return out;
  };
})();

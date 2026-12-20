/* Mythra Code 2.0 · round 3.2 · views: shared helpers, the sidebar, the toolbar and Run control,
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
  /* A sub-agent's state. Working and waiting share the thread glyphs; an agent that finished is not a
   * check that passed, so done and stopped are quiet grey marks, never green or red. */
  V.agentGlyph = (S, id, size = 14) => {
    const st = MS.agentState(S, id);
    if (st === "done") return `<span class="glyph"><span class="g-done" data-k="done" data-enter="pop">${ic("check", size)}</span></span>`;
    if (st === "stopped") return `<span class="glyph"><span class="g-done" data-k="stopped">${ic("stop", size)}</span></span>`;
    return V.glyph(st === "run" ? "run" : "queued", size);
  };
  V.tile = (p) => (p.icon === "mark" ? `<span class="tile mark">${MI.mark(16)}</span>` : `<span class="tile" aria-hidden="true">${esc(p.icon)}</span>`);
  V.provider = (p, size = 14) => MI.logo(p === "codex" ? "codex" : "claude", size);

  /* ───────── Sidebar: New thread, Inbox, Add project; then project › thread ─────────
   * No machine grouping in 2.0: other machines come after it (decisions/0008 §5). */
  V.sidebar = function (S) {
    const r = S.route;
    const cur = (name) => (r.name === name && !S.layer ? ' aria-current="page"' : "");
    const empty = S.states === "empty";
    const dc = empty ? 0 : MS.deskCount(S);
    let list = "";
    if (S.states === "empty") {
      list = `<div class="sb-empty" data-k="empty"><p>No projects yet.</p><p class="t3">Use <b class="t2">Add project</b> above, or drop a folder anywhere in this window.</p></div>`;
    } else {
      list = `<div class="sb-label">Projects</div>${MD.projects.map((p) => project(S, p)).join("")}`;
    }
    return `<div class="sb-top">
      <span class="brand-mark" aria-hidden="true">${MI.mark(18)}</span><span class="brand">Mythra Code</span>
      <button class="ib sm" data-act="palette" aria-label="Search and commands" data-tip="Search and commands" data-kbd="Ctrl+K">${ic("search")}</button>
    </div>
    <nav class="sb-nav" aria-label="Main">
      <button class="row" data-act="new"${S.states === "empty" ? "" : cur("new")}>${ic("compose")}<span>New thread</span><span class="end hover-kbd">${kbd("Ctrl+N")}</span></button>
      <button class="row" data-act="desk"${cur("desk")} data-tip="What's waiting on you: questions, approvals, work to review, failed checks" data-kbd="Ctrl+1">${ic("inbox")}<span>Inbox</span><span class="end">${dc ? `<span class="count needs" data-k="dc${dc}" data-enter="pop" aria-label="${dc} waiting on you">${dc}</span>` : ""}</span></button>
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

  /* The sidebar is the map of threads. Sub-agents live in the Agents panel; the one you are viewing
   * nests under its parent here, so the map always shows where you are. */
  function threadRow(S, t) {
    const st = MS.status(S, t.id);
    const r = S.route;
    const cur = !S.layer && ((r.name === "thread" && r.id === t.id) || (r.name === "receipt" && t.task));
    const inChild = !S.layer && r.name === "agent" && MD.agents[r.id].parent === t.id;
    let kids = "";
    if (inChild) kids = child(S, r.id);
    if (cur && t.task) kids = MD.receipt.attempts.map((a) => attempt(S, a)).join("");
    return `<div class="trow-wrap" data-k="t-${t.id}" data-enter="rise" data-i="${MS.rowIndex(t)}" data-exit="fade">
      <button class="row trow${inChild ? " parent" : ""}" data-act="open" data-id="${t.id}"${cur ? ' aria-current="page"' : ""} data-tip-overflow>${V.glyph(st)}<span class="title">${esc(t.title)}</span><span class="age">${esc(MS.age(S, t))}</span></button>
      <span class="row-acts"><button class="ib sm" data-act="pop" data-pop="trow:${t.id}" aria-label="More for ${esc(t.title)}" aria-haspopup="menu">${ic("more", 14)}</button></span>
    </div>${kids}`;
  }
  function child(S, id) {
    const a = MD.agents[id];
    return `<button class="row trow child" data-k="c-${id}" data-act="agent" data-id="${id}" aria-current="page" data-enter="fade" data-exit="fade" data-tip-overflow aria-label="Sub-agent: ${esc(a.title)}">${V.agentGlyph(S, id, 12)}<span class="title">${esc(a.title)}</span></button>`;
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
      left.push(`<button class="ib desk-ib" data-k="tb-desk" data-enter="fade" data-act="desk" aria-label="Inbox${dc ? `, ${dc} waiting on you` : ""}" data-tip="Inbox: what's waiting on you" data-kbd="Ctrl+1">${ic("inbox")}${dc ? `<span class="badge" data-k="b${dc}" data-enter="pop">${dc}</span>` : ""}</button>`);
    }
    left.push('<span class="tb-gap"></span>', crumb(S));
    const right = [];
    if (MS.isThread(S)) {
      const dr = MS.drawer(S);
      const term = dr.open && dr.tab.startsWith("t");
      const mine = [];
      if (S.states !== "error") mine.push(checkout(S));
      // Run is the thread's app, so a sub-agent's toolbar leaves it to the thread
      if (r.name === "thread") mine.push(V.runControl(S));
      mine.push(`<button class="ib" data-act="terminal" aria-pressed="${term}" aria-label="Terminal" data-tip="${term ? "Hide the terminal" : "Terminal"}" data-kbd="Ctrl+\`">${ic("terminal")}</button>`);
      const menu = r.name === "agent" ? "agent-menu" : "thread-menu";
      mine.push(`<button class="ib" data-act="pop" data-pop="${menu}" aria-label="${r.name === "agent" ? "Agent" : "Thread"} actions" aria-haspopup="menu" aria-expanded="${S.pop === menu}">${ic("more")}</button>`);
      /* These controls belong to the view on screen. Opening a sub-agent or going back swaps them with
         the view (the old set clears, then the new one fades in), so nothing slides through anything. */
      const nav = S.nav ? ' data-enter="with-view"' : "";
      right.push(`<div class="tb-view" data-k="tbv-${r.name}-${r.id}"${nav}>${mine.join("")}</div>`);
    }
    // The Agents panel's one button: on every page, at the end, over the panel it opens (rule 21)
    const n = S.states === "empty" ? 0 : MS.activeCount(S);
    const label = n ? `Agents: ${n} at work` : "Agents: none at work";
    right.push(`<button class="tb-agents" data-flip="tb-agents" data-act="toggle-agents" aria-pressed="${S.agentsOpen}" aria-label="${label}" data-tip="${S.agentsOpen ? "Hide agents" : "Show agents"}" data-kbd="Ctrl+Shift+A">${ic("agents")}<span>Agents</span>${n ? `<span class="n" data-k="n${n}" data-enter="pop">${n}</span>` : ""}</button>`);
    return `<div class="tb-left" data-flip="tb-left">${left.join("")}</div><div class="tb-right">${right.join("")}</div>`;
  };

  function crumb(S) {
    const r = S.route;
    const here = (t) => `<span class="here" data-tip-overflow>${esc(t)}</span>`;
    const up = (p) => `<button class="up" data-act="project" data-id="${p.id}" data-tip="Project settings">${esc(p.name)}</button><span class="slash">/</span>`;
    /* The title opens what this thread is for: Done when, its agents, its follow-up (rule 18). The
     * title text is a shared element: in a sub-agent it becomes the back button's label. */
    // with: on opening a sub-agent its title arrives with its view, after the thread's controls cleared
    const title = (t, key, withView, logo = "") => `<button class="here here-btn" data-k="hb-${key}"${withView ? ' data-enter="with-view"' : ""} data-act="pop" data-pop="details" aria-haspopup="dialog" aria-expanded="${S.pop === "details"}" data-tip-overflow>${logo}<span class="ell" data-k="tt-${key}" data-share="title-${key}" data-share-move>${esc(t)}</span>${chev()}</button>`;
    let inner = "";
    if (r.name === "thread") {
      const { p, t } = MS.find(r.id);
      inner = up(p) + (S.states === "loading" ? here(t.title) : title(t.title, t.id));
    } else if (r.name === "agent") {
      // Rule 20: one obvious way back, always visible, named after where it goes
      const a = MD.agents[r.id];
      const { t } = MS.find(a.parent);
      const needs = MS.status(S, a.parent) === "needs";
      inner = `<button class="backb" data-act="back" aria-label="Back to ${esc(t.title)}" data-tip="Back to ${esc(t.title)}" data-kbd="Esc"><span class="bk-arrow" data-enter="after-title">${ic("arrow-left", 14)}</span>${needs ? '<span class="dot" aria-label="needs you"></span>' : ""}<span class="ell" data-k="tt-${t.id}" data-share="title-${t.id}" data-share-move>${esc(t.title)}</span></button>${title(a.title, a.id, S.nav === "push", `<span class="tb-logo" data-tip="${a.provider === "codex" ? "Codex" : "Claude"} ${esc(a.model)}">${V.provider(a.provider)}</span>`)}`;
    } else if (r.name === "receipt") inner = up(MD.projects[0]) + here(MD.receipt.title);
    else if (r.name === "new") inner = here(S.states === "empty" ? "Welcome" : "New thread");
    else if (r.name === "desk") inner = here("Inbox");
    else if (r.name === "usage") inner = here("Usage");
    return `<nav class="crumb" aria-label="You are here">${inner}</nav>`;
  }

  function checkout(S) {
    const a = S.route.name === "agent" ? MD.agents[S.route.id] : null;
    const b = a ? a.branch || (a.isolation === "Own worktree" ? `${a.id}-worktree` : MS.find(a.parent).t.branch) : MS.find(S.route.id).t.branch || "main";
    return `<button class="chip checkout" data-flip="checkout-${S.route.name}-${S.route.id}" data-act="pop" data-pop="checkout" aria-haspopup="dialog" aria-expanded="${S.pop === "checkout"}" aria-label="Checkout: ${b === "main" ? "the main checkout" : `worktree ${esc(b)}`}">${ic(b === "main" ? "folder" : "branch", 14)}<span class="ell">${esc(b)}</span>${chev()}</button>`;
  }

  /* The Run control: one home, every state. The main part shows or hides the output. */
  V.runControl = function (S) {
    const st = MS.runState(S);
    if (S.states === "error") return `<div class="runc" data-k="runc" role="group" aria-label="Run" aria-disabled="true"><button disabled data-tip="Waiting for the engine">${ic("play", 14, "play")}<span>Run</span></button></div>`;
    const menu = `<button data-act="pop" data-pop="run-menu" aria-label="Run options" aria-haspopup="menu" aria-expanded="${S.pop === "run-menu"}">${ic("chevron-down", 14)}</button>`;
    const dr = MS.drawer(S);
    const shown = dr.open && dr.tab === "run";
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
        ${MS.runState(S) === "running" ? mi("run-restart", "restart", "Restart", kbd("F5")) + mi("noop", "external", "Open localhost:5173") : ""}${mi("run-output", "terminal", MS.drawer(S).open && MS.drawer(S).tab === "run" ? "Hide output" : "Show output", kbd("Ctrl+J"))}${sep}
        ${mi("project-checks", "sliders", "Edit commands…")}`,
    }),
    checkout: (S) => {
      const a = S.route.name === "agent" ? MD.agents[S.route.id] : null;
      const { p, t } = MS.find(a ? a.parent : S.route.id);
      const b = a ? a.branch || (a.isolation === "Own worktree" ? `${a.id}-worktree` : t.branch) : t.branch || "main";
      const main = b === "main";
      const path = main ? p.path : t.id === "queue" && !a ? MD.thread.worktree : `C:\\dev\\.worktrees\\${p.name}\\${b}`;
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
      html: `${mi("noop", "pencil", "Rename", kbd("F2"))}${mi("noop", "fork", "Fork from here")}${sep}
        ${mi("noop", "link", "Copy link")}${mi("noop", "download", "Export transcript")}${sep}${mi("noop", "archive", "Archive")}`,
    }),
    "agent-menu": () => ({
      align: "end", label: "Agent actions",
      html: `${mi("stop-agent", "stop", "Stop this agent", kbd("Ctrl+."))}${sep}${mi("noop", "link", "Copy link")}${mi("noop", "download", "Export transcript")}`,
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
      const agent = S.route.name === "agent" ? MD.agents[S.route.id] : null;
      const cur = agent ? agent.model : "Opus 5.5";
      const effort = agent ? agent.effort : S.effort;
      const m = (name, sub, prov) => radio("noop", name, cur === name, sub, V.provider(prov));
      return {
        label: "Model and effort",
        html: `<div class="mlabel">Claude Code · Claude Max</div>${m("Opus 5.5", "", "claude")}${m("Sonnet 5.5", "", "claude")}${m("Haiku 5.5", "", "claude")}${m("Fable 5.2", "API key", "claude")}
          <div class="mlabel">Codex · ChatGPT Pro</div>${m("gpt-6.3", "", "codex")}${m("gpt-6.3-mini", "", "codex")}${sep}
          <div class="mlabel">Effort</div><div class="mseg" role="group" aria-label="Effort">${["Low", "Medium", "High", "Max"].map((x) => `<button role="menuitemradio" aria-checked="${effort === x}" data-act="${agent ? "noop" : `effort:${x}`}">${x}</button>`).join("")}</div>
          <div class="mfoot">${agent ? "Applies to this sub-agent only." : "Higher effort thinks longer before it acts. Max is slower and uses more of your plan."}</div>`,
      };
    },
    access: (S) => S.route.name === "agent"
      ? {
        label: "Access",
        html: `${radio("noop", "Same as Opus", true, "Ask first")}${radio("noop", "Read only", false)}
          <div class="mfoot">Its requests and questions go to Opus, never to you. A sub-agent never gets more access than its thread.</div>`,
      }
      : {
        label: "Access",
        html: `${radio("noop", "Read only", false)}${radio("noop", "Ask first", true)}${radio("noop", "Edit files", false, "asks before commands")}${radio("noop", "Full access", false, "own worktree only")}
          <div class="mfoot">Applies to this thread and the agents it starts. Project default: Ask first.</div>`,
      },
    "ctx-project": (S) => ({
      label: "Project",
      html: MD.projects.map((p) => radio(`ctx-project:${p.id}`, esc(p.name), S.newProject === p.id, "", V.tile(p))).join("") + sep + mi("add-project", "folder-plus", "Add project…"),
    }),
    "ctx-tree": () => ({
      label: "Where it works",
      html: `${radio("noop", "New worktree from main", true)}${radio("noop", "This checkout", false, "main")}${radio("noop", "Existing worktree…", false)}<div class="mfoot">A worktree keeps this thread's changes apart until you keep them.</div>`,
    }),
    "receipt-more": (S) => ({
      align: "end", label: `More for attempt ${S.rsel}`,
      html: `${mi("noop", "arrow-left", "Hand off to the main checkout…")}${mi("noop", "pr", "Create a pull request…")}${sep}${mi("noop", "external", "Open in VS Code")}${mi("noop", "copy", "Copy branch name")}`,
    }),
    "usage-range": () => ({ align: "end", label: "Range", html: `${radio("noop", "Last 7 days", true)}${radio("noop", "Last 30 days", false)}${radio("noop", "This month", false)}` }),
    "set-uifont": (S) => ({ align: "end", label: "Interface font", html: [["segoe-var", "Segoe UI Variable"], ["segoe", "Segoe UI"], ["bahnschrift", "Bahnschrift"]].map(([v, l]) => radio(`ap:uiFont:${v}`, l, S.ap.uiFont === v)).join("") }),
    "set-codefont": (S) => ({ align: "end", label: "Code font", html: [["cascadia-mono", "Cascadia Mono"], ["cascadia-code", "Cascadia Code"], ["consolas", "Consolas"]].map(([v, l]) => radio(`ap:codeFont:${v}`, l, S.ap.codeFont === v)).join("") }),
    "title-model": (S) => {
      const cur = S.titles.model;
      const m = (id, name, sub, prov) => radio(`title-model:${id}`, name, cur === id, sub, V.provider(prov));
      return {
        align: "end", label: "Model for thread titles",
        html: `${radio("title-model:auto", "Same provider as the thread", cur === "auto", "Default", `<span class="logo-pair">${V.provider("claude")}${V.provider("codex")}</span>`)}
          <div class="mfoot" style="padding-top:0">Haiku 5.5 for Claude threads, gpt-6.3-mini for Codex threads.</div>${sep}
          <div class="mlabel">Claude · Claude Max</div>${m("haiku", "Haiku 5.5", "fastest", "claude")}${m("sonnet", "Sonnet 5.5", "", "claude")}
          <div class="mlabel">Codex · ChatGPT Pro</div>${m("mini", "gpt-6.3-mini", "fastest", "codex")}${m("gpt", "gpt-6.3", "", "codex")}
          <div class="mfoot">Titles go through your own plan or key, like any other call. One title is about 300 tokens.</div>`,
      };
    },
    details: (S) => ({ cls: "sheet details", label: S.route.name === "agent" ? "About this agent" : "About this thread", html: V.sheetDetails(S) }),
  };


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
      <div class="pal-foot"><span>${kbd("↑")}${kbd("↓")} move</span><span>${kbd("Enter")} open</span><span>${kbd("Esc")} close</span></div>
    </div>`;
  }

  /* "When I close the window: Quit" with agents at work: one question, then nothing else asks */
  function quitDialog(S) {
    const w = MS.working(S);
    const n = w.reduce((a, x) => a + (x.self ? 1 : 0) + x.subs, 0);
    const rows = w.map((x) => `<li>${MI.spinner(14)}<span class="ell">${esc(x.t.title)}</span><span class="meta">${x.subs ? `${x.self ? "and " : ""}${x.subs} sub-agent${x.subs > 1 ? "s" : ""}` : ""}</span></li>`).join("");
    return `<div class="scrim" data-k="dscrim" data-act="quit-cancel" data-enter="fade" data-exit="fade"></div>
      <div class="dlg-box" data-k="dlg-quit" role="alertdialog" aria-modal="true" aria-labelledby="dq-t" aria-describedby="dq-d" data-enter="dialog" data-exit="dialog">
        <h2 id="dq-t">${n} agent${n > 1 ? "s are" : " is"} working. Stop them and quit?</h2>
        <p id="dq-d">They'll show as interrupted when you open Mythra Code again.</p>
        <ul class="dq-list">${rows}</ul>
        <p class="dq-hint">To keep agents working with the window closed, choose <button class="link-btn" data-act="open-general">Keep running in the tray</button> in Settings.</p>
        <div class="dq-acts"><button class="btn lg" data-act="quit-cancel" data-autofocus data-kbd="Esc">Cancel</button><button class="btn lg danger" data-act="quit-confirm">Stop and quit</button></div>
      </div>`;
  }

  V.overlay = function (S) {
    let out = "";
    if (S.lb) out += MV.lightbox(S);
    if (S.dialog === "quit") out += quitDialog(S);
    if (S.toast) out += `<div class="toast" data-k="toast-${S.toast.n}" data-enter="toast" data-exit="fade" role="status">${ic(S.toast.icon, 16)}<span>${esc(S.toast.text)}</span></div>`;
    if (S.pop) out += popover(S, S.pop);
    if (S.palette) out += `<div class="scrim" data-k="scrim" data-act="palette-close" data-enter="fade" data-exit="fade"></div>${palette(S)}`;
    return out;
  };
  /* A dialog settles in from slightly smaller; a toast rises from the bottom edge */
  MC.ENTER.dialog = (el) => { const T = MC.tokens(); return [MC.anim(el, [{ opacity: 0, transform: MC.reduced() ? "none" : "scale(0.96)" }, { opacity: 1, transform: "none" }], { duration: T.d3, easing: T.snap })]; };
  MC.EXIT.dialog = (el) => { const T = MC.tokens(); return [MC.anim(el, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: MC.reduced() ? "none" : "scale(0.98)" }], { duration: T.exit, easing: T.in, fill: "forwards" })]; };
  MC.ENTER.toast = (el) => { const T = MC.tokens(); return [MC.anim(el, [{ opacity: 0, transform: MC.reduced() ? "none" : "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: T.d4, easing: T.snap })]; };
})();

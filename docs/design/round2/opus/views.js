/* Views, part 1: helpers, sidebar, toolbar, thread, composer, side panel, menus, palette.
 * Plain functions that return HTML strings from the state object S (owned by app.js). */
(function () {
  const { ic, effort, spinner, mark, animatedMark } = window.MI;
  const D = window.MD;

  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const kbd = (k) => `<span class="kbd">${k}</span>`;
  const tip = (t, k) => `data-tip="${esc(t)}"${k ? ` data-kbd="${esc(k)}"` : ""}`;
  const prov = (p, size = 14) => ic(p === "codex" ? "codex" : "claude", size, "prov");
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  function glyph(s, size = 14) {
    switch (s) {
      case "needs": return `<span class="dot-needs" role="img" aria-label="Needs you"></span>`;
      case "run": return spinner(size);
      case "review": return `<span class="dot-review" role="img" aria-label="Ready to review"></span>`;
      case "fail": return ic("x-circle", size, "neg");
      case "queued": return ic("clock", size, "t3");
      case "kept": return ic("check", size, "t3");
      case "passed": return ic("check-circle", size, "pos");
      case "failed": return ic("x-circle", size, "neg");
      case "unverified": return ic("circle", size, "t3");
      case "task": return ic("stack", size, "t3");
      default: return `<span class="dot-idle" role="img" aria-label="Idle"></span>`;
    }
  }

  const ACCESS = {
    "Read only": { icon: "lock", sub: "Reads files and runs nothing that writes." },
    "Ask first": { icon: "shield", sub: "Asks before every command and edit outside the checkout." },
    "Auto-edit": { icon: "pencilshield", sub: "Edits files in the checkout. Asks before commands." },
    "Full access": { icon: "unlock", sub: "Runs commands and edits without asking. Checks may be influenced." },
  };

  /* ───────── Sidebar ───────── */
  function threadRows(t, S, p) {
    const st = S.status;
    const status = st[t.id] || t.status;
    const needs = S.needsOf(t.id);
    const kids = t.children || [];
    const inThis = S.sel === t.id || kids.some((k) => k.id === S.sel);
    const kidsOpen = kids.length && (inThis || S.kidsOpen[t.id]);
    const left = t.task ? glyph("task") : glyph(status === "needs" ? "idle" : status);
    let right = needs ? `<span class="dot-needs" role="img" aria-label="Needs you"></span>` : `<span class="row-meta">${t.age || ""}</span>`;
    if (kids.length && !kidsOpen) right = `<span class="row-meta kids" ${tip(`${kids.length} sub-agents working`)}>${ic("delegate", 12)}${kids.length}</span>${needs ? `<span class="dot-needs" role="img" aria-label="Needs you"></span>` : ""}`;
    let html = `<div class="row thr${S.sel === t.id ? " is-selected" : ""}" role="link" tabindex="0" data-go="${S.hrefOf(t.id)}" data-kbd-nav>
      <span class="glyph">${left}</span><span class="row-label">${esc(t.title)}</span>${right}</div>`;
    if (kidsOpen) {
      html += kids.map((k) => {
        const ks = st[k.id] || k.status;
        const kn = S.needsOf(k.id);
        return `<div class="row kid${S.sel === k.id ? " is-selected" : ""}" role="link" tabindex="0" data-go="#/child/${k.id}" data-kbd-nav>
          <span class="glyph">${glyph(ks === "needs" ? "idle" : ks)}</span><span class="row-label">${esc(k.title)}</span>${kn ? `<span class="dot-needs"></span>` : ""}</div>`;
      }).join("");
    }
    if (t.attempts) {
      html += t.attempts.map((a) => `<div class="row kid" role="link" tabindex="0" data-go="#/receipt/${a.label}" data-kbd-nav>
          <span class="glyph">${glyph(a.status)}</span><span class="letter">${a.label}</span><span class="row-label">${esc(a.model)}</span></div>`).join("");
    }
    return html;
  }

  function projectBlock(p, S) {
    const open = !S.folded[p.id];
    const needs = p.threads.some((t) => S.needsOf(t.id) || (t.children || []).some((k) => S.needsOf(k.id)));
    const threads = S.projectThreads(p);
    const body = open
      ? threads.length
        ? threads.map((t) => threadRows(t, S, p)).join("")
        : `<p class="sb-empty">No threads yet. <button data-act="new-thread">Start one</button></p>`
      : "";
    return `<div class="row proj${S.sel === `project:${p.id}` ? " is-selected" : ""}" role="link" tabindex="0" data-go="#/project/${p.id}/instructions" aria-expanded="${open}" data-kbd-nav>
        <span class="tile">${p.mono}</span><span class="row-label">${esc(p.name)}</span>
        ${!open && needs ? `<span class="dot-needs" role="img" aria-label="Needs you"></span>` : ""}
        <span class="row-actions"><button class="ib xs" data-act="new-thread" ${tip(`New thread in ${p.name}`, "Ctrl N")}>${ic("compose", 14)}</button></span>
        <button class="chev" data-act="fold" data-id="${p.id}" aria-label="${open ? "Collapse" : "Expand"} ${p.name}">${ic("chevron-down", 12)}</button>
      </div>${body}`;
  }

  function sidebar(S) {
    const groups = D.machines.map((m) => {
      const projs = D.projects.filter((p) => p.machine === m.id).concat(S.extraProjects.filter((p) => p.machine === m.id));
      return `<div class="sb-group"><b>${m.name}</b><span>· ${m.note}</span>
          <button class="ib xs" data-go="#/setup/folder" ${tip(`New project on ${m.name}`, "Ctrl Shift N")}>${ic("plus", 14)}</button></div>
        ${projs.map((p) => projectBlock(p, S)).join("")}`;
    }).join("");
    const n = S.needsCount();
    return `<div class="sb-inner">
      <div class="sb-top">
        <span class="sb-brand" aria-hidden="true">${mark(18)}</span>
        <button class="sb-search" data-act="palette" ${tip("Search threads, projects and commands", "Ctrl K")}>${ic("search", 14)}<span>Search</span>${kbd("Ctrl K")}</button>
        <button class="ib" data-act="new-thread" ${tip("New thread", "Ctrl N")}>${ic("compose")}</button>
      </div>
      <nav class="sb-scroll" data-scroll="sb" aria-label="Projects and threads">
        <div class="row${S.sel === "desk" ? " is-selected" : ""}" role="link" tabindex="0" data-go="#/desk" data-kbd-nav ${tip("Everything that needs you", "Ctrl 1")}>
          ${ic("desk")}<span class="row-label">Desk</span>${n ? `<span class="badge${S.badgePop ? " pop" : ""}" aria-label="${n} need you">${n}</span>` : ""}
        </div>
        ${groups}
      </nav>
      <div class="sb-foot">
        <div class="row${S.sel === "usage" ? " is-selected" : ""}" role="link" tabindex="0" data-go="#/usage" data-kbd-nav>${ic("gauge")}<span class="row-label">Usage</span><span class="row-meta">$14.20 today</span></div>
        <div class="row${S.sel === "settings" ? " is-selected" : ""}" role="link" tabindex="0" data-go="#/settings/general" data-kbd-nav ${tip("Settings", "Ctrl ,")}>${ic("gear")}<span class="row-label">Settings</span></div>
      </div>
    </div>`;
  }

  /* ───────── Toolbar ───────── */
  function caps() {
    return `<div class="caps"><button class="cap" aria-label="Minimize">${ic("cap-min")}</button><button class="cap" aria-label="Maximize">${ic("cap-max")}</button><button class="cap close" aria-label="Close">${ic("cap-close")}</button></div>`;
  }

  function runControl(S) {
    if (S.run === "preparing") {
      return `<div class="runctl" data-state="preparing"><button class="run-main" data-act="run-show" ${tip("Show Run output")}>${spinner(12)}<span>Preparing</span></button><button class="run-side" data-act="run-stop" ${tip("Stop Run", "Shift F5")} aria-label="Stop Run">${ic("stop", 12)}</button></div>`;
    }
    if (S.run === "running") {
      return `<div class="runctl" data-state="running"><button class="run-main" data-act="run-show" aria-pressed="${S.panel.run}" ${tip(S.panel.run ? "Hide Run output · Run keeps going" : "Show Run output")}><span class="dot-live"></span><span>Running</span><span class="elapsed" data-elapsed="run">${S.fmtRun()}</span></button><button class="run-side" data-act="run-stop" ${tip("Stop Run", "Shift F5")} aria-label="Stop Run">${ic("stop", 12)}</button><button class="run-side" data-pop="run-menu" aria-label="Run options" aria-expanded="false">${ic("chevron-down", 12)}</button></div>`;
    }
    return `<div class="runctl" data-state="${S.run}"><button class="run-main" data-act="run-start" ${tip("Run pnpm dev", "F5")}>${ic("play", 12)}<span>Run</span></button><button class="run-side" data-pop="run-menu" aria-label="Run options" aria-expanded="false">${ic("chevron-down", 12)}</button></div>`;
  }

  function toolbar(S, o) {
    return `<button class="ib" data-act="toggle-sidebar" ${tip(S.sidebar === "hidden" ? "Show sidebar" : "Hide sidebar", "Ctrl B")}>${ic("sidebar")}</button>
      ${o.left || ""}<div class="tb-spacer"></div><div class="tb-right">${o.right || ""}</div>${caps()}`;
  }

  function threadTools(S, o = {}) {
    return `${o.noRun ? "" : runControl(S)}
      <button class="ib" data-act="toggle-term" aria-pressed="${S.panel.term}" ${tip(S.panel.term ? "Hide terminal" : "Show terminal", "Ctrl `")}>${ic("terminal")}</button>
      <button class="ib" data-pop="thread-menu" aria-label="Thread actions" aria-expanded="false" ${tip("Thread actions")}>${ic("more")}</button>`;
  }

  function checkoutChip(branch, kind = "worktree") {
    return `<button class="chip sm code" data-pop="checkout" data-branch="${branch}" aria-expanded="false" ${tip(kind === "worktree" ? "Worktree: open in editor, terminal or Explorer" : "Checkout")}>${ic("branch", 14)}<span>${branch}</span>${ic("chevron-down", 12, "caret")}</button>`;
  }

  /* ───────── Task strip ───────── */
  function strip(S, o) {
    const rows = [];
    let sum = [];
    if (o.criteria) {
      const items = o.criteria.map((c, i) => {
        const g = glyph(c.status === "passed" ? "passed" : c.status === "failed" ? "failed" : "unverified");
        const text = c.kind === "command" ? `<code class="t">${esc(c.text)}</code>` : `<span class="t">${esc(c.text)}</span>`;
        return `<button class="si" data-pop="criterion" data-i="${i}" ${tip(c.status === "passed" ? `Passed at ${c.when} · checked by Mythra` : "Unverified · needs a check or your sign-off")}>${g}${text}</button>`;
      }).join("");
      rows.push(`<div class="strip-row"><span class="strip-label">Done when</span><div class="strip-items">${items}</div></div>`);
      const passed = o.criteria.filter((c) => c.status === "passed").length;
      sum.push(`<span><b>Done when</b> ${passed} of ${o.criteria.length} passed</span>`);
    }
    if (o.agents && o.agents.length) {
      const items = o.agents.map((a) => {
        const st = S.status[a.id] || a.status;
        const needs = S.needsOf(a.id);
        const meta = needs ? `<span class="m">needs you</span>` : `<span class="m" data-elapsed="${a.id}">${a.time}</span>`;
        return `<button class="si" data-act="peek" data-id="${a.id}" aria-pressed="${S.panel.peek === a.id}" ${tip(`${a.model} · ${a.access} · ${a.isolation} · ${a.billing}`)} data-hint="Click to peek · Ctrl+click opens it full size">
          ${glyph(needs ? "needs" : st)}<span class="t">${esc(a.title)}</span>${meta}</button>`;
      }).join("");
      rows.push(`<div class="strip-row"><span class="strip-label">Agents</span><div class="strip-items">${items}</div></div>`);
      const nn = o.agents.filter((a) => S.needsOf(a.id)).length;
      sum.push(`<span><b>Agents</b> ${o.agents.length}${nn ? `, ${nn} needs you` : " running"}</span>`);
    }
    if (o.followups && o.followups.length) {
      const items = o.followups.map((f) => `<button class="si${f.done ? " landed" : ""}" data-pop="followup" aria-expanded="false">${glyph(f.done ? "passed" : "queued")}<span class="t">${esc(f.title)}</span><span class="m">${f.when} · ${f.state}</span></button>`).join("");
      rows.push(`<div class="strip-row"><span class="strip-label">Follow-up</span><div class="strip-items">${items}</div></div>`);
      const done = o.followups.filter((f) => f.done).length;
      sum.push(`<span><b>Follow-up</b> ${done ? `${done} landed` : `${o.followups.length} waiting`}</span>`);
    }
    if (!rows.length) return "<div></div>";
    const summary = `<button class="strip-sum" data-act="strip-toggle" aria-expanded="${S.stripOpen}">${sum.join(`<span class="sep">·</span>`)}<span class="chev">${ic("chevron-down", 12)}</span></button>`;
    return `<div class="strip${S.stripOpen ? " is-open" : ""}"><div class="strip-in">${summary}${rows.join("")}</div></div>`;
  }

  /* ───────── Timeline pieces ───────── */
  const userMsg = (text, extra = "") => `<div class="msg-user${extra}">${text}</div>`;
  const runHead = (p, model, time) => `<div class="run-head">${prov(p, 16)}<span>${model}</span><span class="time">${time}</span></div>`;

  function worklogRow(S, key, summary, items) {
    const open = !!S.open[key];
    const list = open
      ? `<div class="wl">${items.map((w) => `<div class="wl-i">${ic(w.icon, 14)}<span>${w.verb}</span>${w.code ? `<code>${esc(w.code)}</code>` : `<span class="t2">${esc(w.text)}</span>`}<span class="meta${w.ok ? " pos" : ""}">${w.meta}</span></div>`).join("")}</div>`
      : "";
    return `<div class="ev-group"><button class="ev" data-act="toggle-open" data-key="${key}" aria-expanded="${open}"><span class="chev">${ic("chevron-right", 12)}</span><span>${summary}</span></button>${list}</div>`;
  }

  function requestCard(S, o) {
    const head = `<div class="req-head">${ic(o.icon || "shield", 16)}<span class="req-title">${o.title}</span><span class="req-meta">${o.meta}</span></div>`;
    return `<div class="req" data-req="${o.id}" tabindex="-1" role="group" aria-label="Request: ${esc(o.plain)}">${head}
      <div class="req-body">
        <p class="req-why">${o.why}</p>
        ${o.cmd ? `<code class="cmd">${esc(o.cmd)}</code>` : ""}
        ${o.scope ? `<p class="req-scope">${o.scope}</p>` : ""}
        <div class="req-actions">
          <button class="btn btn-primary" data-act="answer" data-req="${o.id}" data-how="once">${o.primary || "Allow once"} ${kbd("Ctrl ↵")}</button>
          ${o.secondary === false ? "" : `<button class="btn btn-secondary" data-act="answer" data-req="${o.id}" data-how="thread">${o.secondary || "Allow for this thread"}</button>`}
          <button class="btn btn-quiet" data-act="answer" data-req="${o.id}" data-how="deny" ${tip("Deny", "Ctrl Backspace")}>Deny</button>
          <button class="btn btn-quiet details" data-pop="req-details" data-req="${o.id}" aria-expanded="false">Details ${ic("chevron-right", 12)}</button>
        </div>
      </div></div>`;
  }

  function answered(S, id) {
    const a = S.answers[id];
    if (!a) return "";
    const map = { once: ["check", "Allowed once"], thread: ["check", "Allowed for this thread"], deny: ["x", "Denied"] };
    const [icon, label] = map[a.how];
    return `<div class="req-done">${ic(icon, 14, a.how === "deny" ? "" : "pos")}<span>${label}: <code>pnpm --filter @mythra/core test queue-restart</code></span><span class="meta">${a.at} · by you</span></div>`;
  }

  const TESTS_REQ = {
    id: "tests",
    plain: "Write restart recovery tests wants to run a command",
    why: "Starts a real engine, kills it mid-send and checks that both held entries come back.",
    cmd: "pnpm --filter @mythra/core test queue-restart",
    scope: `In <code>C:\\dev\\.worktrees\\mythra-code\\queue-restart-tests</code> · its own worktree · about 40 s`,
  };

  function liveLine(text, key, time) {
    return `<div class="live-line">${spinner(14)}<span>${text}</span><span class="num" data-elapsed="${key}">${time}</span></div>`;
  }

  /* ───────── Composer dock ───────── */
  function composer(S, o) {
    const voiceOn = S.voice.key === o.key && S.voice.state !== "idle";
    const field = voiceOn
      ? S.voice.state === "recording"
        ? `<div class="voice" aria-live="polite"><span class="rec-dot"></span><span>Listening</span><span class="levels">${"<i></i>".repeat(14)}</span><span class="num t3" data-elapsed="voice">0:03</span><span class="grow"></span><button class="btn btn-secondary btn-sm" data-act="voice-stop">Done ${kbd("Ctrl Shift Space")}</button></div>`
        : `<div class="voice" aria-live="polite">${spinner(14)}<span>Transcribing…</span></div>`
      : `<textarea class="cz-field" rows="2" placeholder="${esc(o.placeholder)}" data-draft="${o.key}" aria-label="Message">${esc(S.drafts[o.key] || "")}</textarea>`;
    const access = ACCESS[o.access];
    const c = o.compact;
    return `<div class="composer${c ? " compact" : ""}" data-key="${o.key}">${field}
      <div class="cz-row">
        <button class="ib" data-pop="attach" aria-label="Attach" aria-expanded="false" ${tip("Attach files, images or a URL")}>${ic("plus")}</button>
        <button class="chip" data-pop="model" data-key="${o.key}" aria-expanded="false" ${tip("Model")}>${prov(o.provider, 16)}<span>${o.model}</span>${ic("chevron-down", 12, "caret")}</button>
        <button class="chip" data-pop="access" data-key="${o.key}" aria-expanded="false" ${c ? `aria-label="${o.access}" ${tip(`${o.access} · ${access.sub}`)}` : tip(access.sub)}>${ic(access.icon, 16)}${c ? "" : `<span>${o.access}</span>${ic("chevron-down", 12, "caret")}`}</button>
        <button class="chip" data-pop="effort" data-key="${o.key}" aria-expanded="false" ${c ? `aria-label="Effort: ${o.effort}" ${tip(`Effort: ${cap(o.effort)}`)}` : tip("Effort")}>${effort(o.effort)}${c ? "" : `<span>${cap(o.effort)}</span>${ic("chevron-down", 12, "caret")}`}</button>
        <span class="grow"></span>
        <button class="ib" data-act="voice" data-key="${o.key}" aria-pressed="${voiceOn}" ${tip("Dictate · hold to talk, tap to toggle", "Ctrl Shift Space")}>${ic("mic")}</button>
        ${o.running ? `<button class="stopbtn" data-act="stop" aria-label="Stop" ${tip(o.kids ? `Stop ${o.short} and its ${o.kids} sub-agents` : `Stop ${o.short}`, "Ctrl .")}>${ic("stop", 12)}${c ? "" : `<span>Stop</span>`}${o.kids ? `<span class="n">+${o.kids}</span>` : ""}</button>` : ""}
        <button class="send" data-act="send" data-key="${o.key}" aria-label="${o.running ? "Queue" : "Send"}" ${tip(o.running ? "Queue · Ctrl Enter steers now" : "Send", "Enter")}>${ic("arrow-up")}</button>
      </div></div>`;
  }

  function dock(S, o) {
    const q = o.queue || [];
    const queue = q.length
      ? `<div class="queue" aria-label="Queued messages">${q.map((m, i) => `<div class="q-item${m.fresh ? " rise" : ""}"><span class="q-label">${ic("queue", 14)}Queued${q.length > 1 ? ` ${i + 1}` : ""}</span><span class="q-text">${esc(m.text)}</span>
          <button class="ib" data-act="q-edit" data-i="${i}" ${tip("Edit")}>${ic("pencil", 14)}</button><button class="ib" data-act="q-remove" data-i="${i}" ${tip("Remove from queue")}>${ic("x", 14)}</button></div>`).join("")}</div>`
      : "";
    return `<div class="dock"><div class="dock-in">${queue}${composer(S, o)}
      <div class="cz-foot"><button data-pop="sees" aria-expanded="false" ${tip("What this agent sees")}>${ic("eye", 14)}<span>${o.sees}</span></button><span>${o.billing}</span></div></div></div>`;
  }

  /* ───────── Views: new thread, thread, child, launched ───────── */
  function newThread(S) {
    return {
      tb: toolbar(S, {
        left: `<span class="tb-title">New thread</span><span class="t3">in</span>
          <button class="chip sm" data-pop="project" aria-expanded="false"><span class="tile">mc</span><span>mythra-code</span>${ic("chevron-down", 12, "caret")}</button>
          <button class="chip sm" data-pop="checkout-new" aria-expanded="false">${ic("worktree", 14)}<span>New worktree from <code>main</code></span>${ic("chevron-down", 12, "caret")}</button>`,
        right: "",
      }),
      conv: `<div class="conv"><div></div>
        <div class="tl newt" data-scroll="tl-new"><div class="newt-center"><div class="ml-slot">${animatedMark()}</div>
          <h1 class="newt-q">What should we build in <span class="proj">mythra-code</span>?</h1></div></div>
        ${dock(S, { key: "new", placeholder: "Describe the task, paste an issue or drop a file", provider: "claude", model: "Opus 5.5", access: "Ask first", effort: "high", running: false, sees: "Sees AGENTS.md, CLAUDE.md · 14 skills", billing: "Claude Max subscription" })}</div>`,
    };
  }

  function mainTimeline(S) {
    const t = D.thread;
    const parts = [];
    parts.push(userMsg("Make held queue entries survive an engine restart. Right now a restart drops them. Keep the reducer pure, and add a test that kills the engine mid-send."));
    parts.push(runHead("claude", "Opus 5.5", "10:41"));
    parts.push(`<div class="prose"><p>The queue lived only in the thread actor's memory, so an engine restart dropped every held entry. I've moved held and pending entries into the engine's SQLite store (<code>queue/store.ts</code>) and replay them on boot, before the thread accepts new sends. The reducer stays pure: replay goes through the same <code>queue.restored</code> event.</p></div>`);
    parts.push(worklogRow(S, "wl-main", "Worked 1m 42s · read 9 files · edited 2 · ran 2 commands", t.worklog));
    parts.push(`<div class="prose"><p>Two things deserve their own agents: an audit for other state that only lives in memory, and a real restart test. I've also asked for the docs to be updated in a separate thread.</p></div>`);
    parts.push(`<div class="ev-group">
      <button class="ev" data-act="peek" data-id="audit">${ic("delegate", 14)}<span>Delegated <b>Audit queue persistence</b> to Claude Sonnet 5.5 · read only</span><span class="meta">10:43</span></button>
      <button class="ev" data-act="peek" data-id="tests">${ic("delegate", 14)}<span>Delegated <b>Write restart recovery tests</b> to Codex gpt-6.3 · own worktree</span><span class="meta">10:43</span></button>
      <a class="ev" href="#/launched">${ic("launch", 14)}<span>Launched <b>Update the queue docs</b> on Codex gpt-6.3 · follow up when its checks pass</span><span class="meta">10:40</span></a>
    </div>`);
    if (!S.answers.tests && S.panel.peek === "tests") {
      parts.push(`<button class="ev pointer" data-act="focus-peek-req">${glyph("needs")}<span><b>Write restart recovery tests</b> wants to run a command. Answer it in the panel.</span><span class="meta">${ic("arrow-right", 12)}</span></button>`);
    } else if (!S.answers.tests) {
      parts.push(requestCard(S, Object.assign({}, TESTS_REQ, {
        title: "Write restart recovery tests wants to run a command",
        meta: `${prov("codex", 12)}<span>gpt-6.3 · 2m ago</span>`,
      })));
    } else parts.push(answered(S, "tests"));
    if (S.docs !== "checking" && !S.fuCancelled) parts.push(`<a class="ev${S.docs === "landing" ? " rise" : ""}" href="#/launched">${ic("check-circle", 14, "pos")}<span>Follow-up: <b>Update the queue docs</b> landed with its checks passing. Opus read its Receipt.</span><span class="meta">10:49</span></a>`);
    for (const m of S.sent.main || []) parts.push(userMsg(esc(m), " rise"));
    if (S.stopped.main) parts.push(`<div class="live-line">${ic("stop", 12, "t3")}<span>Stopped by you · Opus and 2 sub-agents</span></div>`);
    else parts.push(liveLine(S.answers.tests ? "Waiting on 2 agents" : "Waiting on 2 agents · 1 needs you", "main", "4m 12s"));
    return parts.join("");
  }

  function followupsOf(S, t) {
    if (S.fuCancelled) return [];
    if (S.docs === "checking") return t.followups;
    return t.followups.map((f) => Object.assign({}, f, { done: true, when: "checks passed", state: "Opus woke at 10:49" }));
  }

  function threadView(S) {
    const t = D.thread;
    return {
      tb: toolbar(S, { left: `<span class="tb-title">${esc(t.title)}</span>${checkoutChip(t.branch)}`, right: threadTools(S) }),
      conv: `<div class="conv">${strip(S, { criteria: t.criteria, agents: t.agents, followups: followupsOf(S, t) })}
        <div class="tl" data-scroll="tl-main"><div class="tl-in">${mainTimeline(S)}</div></div>
        ${dock(S, { key: "main", placeholder: "Queue a message, or steer now with Ctrl+Enter", provider: "claude", model: "Opus 5.5", short: "Opus", access: "Ask first", effort: "high", running: !S.stopped.main, kids: 2, queue: S.queue.main, sees: "Sees AGENTS.md, CLAUDE.md · 14 skills", billing: "Claude Max subscription" })}</div>`,
    };
  }

  const CHILD = {
    tests: {
      title: "Write restart recovery tests", provider: "codex", model: "gpt-6.3", longModel: "Codex gpt-6.3", branch: "queue-restart-tests",
      banner: `Depth 1 of 2 · Ask first, inherited · own worktree · ChatGPT Pro`,
      brief: "Write a test that starts a real engine, queues two held entries, kills the engine mid-send, restarts it and checks both entries come back in order. Use <code>spawnEngine()</code> from <code>packages/core/test/harness.ts</code>. Don't change production code.",
      prose: "I'll use the harness's <code>spawnEngine()</code> and stop it through the handle it returns, so only the engine this test started is killed. The test lives in <code>packages/core/test/queue-restart.test.ts</code>.",
      work: "Worked 2m 10s · read 4 files · created 1",
      worklog: [
        { icon: "file", verb: "Read", text: "packages/core/test/harness.ts and 3 more", meta: "" },
        { icon: "pencil", verb: "Created", code: "packages/core/test/queue-restart.test.ts", meta: "+86" },
      ],
      sees: "Sees AGENTS.md · 9 skills", billing: "ChatGPT Pro subscription", access: "Ask first",
    },
    audit: {
      title: "Audit queue persistence", provider: "claude", model: "Sonnet 5.5", longModel: "Claude Sonnet 5.5", branch: "queue-restart-A",
      banner: `Depth 1 of 2 · read only · shared checkout · Claude Max`,
      brief: "Find any other engine state that lives only in memory and would be lost on restart. Read only. Report file, line and how bad losing it is.",
      prose: "Three more places keep state only in memory:",
      findings: [
        "<code>delegation/wake.ts:41</code> <code>pendingWakes</code>: losing it means parents never wake. High.",
        "<code>run/control.ts:88</code> <code>runControlGrants</code>: a restart forgets “Allow for this thread”. Medium.",
        "<code>relay/cache.ts:17</code> skill digest cache: rebuilt on demand. Low.",
      ],
      work: "Worked 3m 08s · read 23 files · searched 6 times",
      worklog: [
        { icon: "search", verb: "Searched", text: "“new Map(” in packages/core/src", meta: "31 results" },
        { icon: "file", verb: "Read", text: "delegation/wake.ts, run/control.ts and 21 more", meta: "" },
      ],
      sees: "Sees AGENTS.md, CLAUDE.md · 14 skills", billing: "Claude Max subscription", access: "Read only",
    },
  };

  function childTimeline(S, id, compact) {
    const c = CHILD[id];
    const p = [];
    if (!compact) p.push(`<div class="banner two">${ic("delegate", 14)}<div class="grow"><div>Delegated by <a href="#/thread"><b>Queue entries survive an engine restart</b></a></div><div class="b2">${c.banner}</div></div><span class="end"><button class="btn btn-quiet btn-sm" data-pop="brief" aria-expanded="false">Show brief</button></span></div>`);
    p.push(`<div class="msg-from">${prov("claude", 12)}Brief from Opus 5.5 · 10:43</div>`);
    p.push(userMsg(c.brief));
    p.push(runHead(c.provider, c.model, "10:43"));
    if (c.findings) {
      p.push(`<div class="prose"><p>${c.prose}</p><ol>${c.findings.map((f) => `<li>${f}</li>`).join("")}</ol></div>`);
    } else p.push(`<div class="prose"><p>${c.prose}</p></div>`);
    p.push(worklogRow(S, `wl-${id}`, c.work, c.worklog));
    if (id === "tests") {
      if (!S.answers.tests) {
        p.push(requestCard(S, Object.assign({}, TESTS_REQ, { title: "gpt-6.3 wants to run a command", meta: "2m ago" })));
        p.push(`<div class="live-line">${ic("hand", 14, "t3")}<span>Waiting for your answer</span></div>`);
      } else {
        p.push(answered(S, "tests"));
        p.push(liveLine("Running the test", "tests", "0:12"));
      }
    } else {
      p.push(liveLine("Working", "audit", "3m 08s"));
    }
    return p.join("");
  }

  function childView(S, id) {
    const c = CHILD[id];
    return {
      tb: toolbar(S, {
        left: `<nav class="crumbs" aria-label="Breadcrumb"><a class="crumb" href="#/thread">Queue entries survive an engine restart</a>${ic("chevron-right", 12)}<span class="crumb cur">${c.title}</span></nav>${checkoutChip(c.branch)}`,
        right: threadTools(S),
      }),
      conv: `<div class="conv"><div></div>
        <div class="tl" data-scroll="tl-child-${id}"><div class="tl-in">${childTimeline(S, id, false)}</div></div>
        ${dock(S, { key: `child-${id}`, placeholder: `Message ${c.model}, or steer with Ctrl+Enter`, provider: c.provider, model: c.model, short: c.model, access: c.access, effort: "high", running: true, kids: 0, queue: [], sees: c.sees, billing: c.billing })}</div>`,
    };
  }

  function landingCard(S) {
    const anim = S.docs === "landing";
    return `<div class="landing${anim ? " fresh" : ""}"><div class="landing-head">${ic("check-circle", 16, `pos${anim ? " tick-draw" : ""}`)}<b>Run finished</b><span class="t3">6m 48s</span><span class="meta">10:49</span></div>
      <div class="landing-facts"><span>${ic("check-circle", 14, "pos")}<code>pnpm check</code> passed · 52 s</span><span>2 files · +10 −7</span><span>${ic("flag", 14, "t3")}No risk flags</span></div>
      <div class="landing-act"><a class="btn btn-secondary btn-sm" href="#/receipt">Review</a><span class="t3">Mythra ran the checks on Studio at 10:49</span></div></div>
      <a class="ev${anim ? " rise late" : ""}" href="#/thread">${ic("launch", 14)}<span>Mythra woke <b>Opus 5.5</b> in Queue entries survive an engine restart with this Receipt</span><span class="meta">10:49</span></a>`;
  }

  function launchedView(S) {
    const cancelled = S.fuCancelled;
    const landed = S.docs !== "checking" && !cancelled;
    const banner = landed
      ? `<div class="banner two">${ic("launch", 14)}<div class="grow"><div>Launched by <a href="#/thread"><b>Queue entries survive an engine restart</b></a></div><div class="b2">Opus 5.5 followed up at 10:49, when this thread's checks passed.</div></div></div>`
      : cancelled
      ? `<div class="banner two">${ic("launch", 14)}<div class="grow"><div>Launched by <a href="#/thread"><b>Queue entries survive an engine restart</b></a></div><div class="b2">Follow-up cancelled by you. This thread now runs on its own.</div></div></div>`
      : `<div class="banner two">${ic("launch", 14)}<div class="grow"><div>Launched by <a href="#/thread"><b>Queue entries survive an engine restart</b></a></div><div class="b2">Opus 5.5 follows up when this thread's checks pass.</div></div><span class="end"><button class="btn btn-quiet btn-sm" data-act="cancel-followup">Cancel follow-up</button></span></div>`;
    const tl = [
      banner,
      `<div class="msg-from">${prov("claude", 12)}Brief from Opus 5.5 · 10:40</div>`,
      userMsg("Update <code>docs/spec/queue.md</code> and the queue section of <code>docs/rebuild/PLAN.md</code> so they say held entries survive an engine restart. Keep it to what changed."),
      runHead("codex", "gpt-6.3", "10:40"),
      `<div class="prose"><p>Both files described the queue as in-memory. I've rewritten the “Restart” paragraph in <code>queue.md</code> and added one line to the PLAN item. Now running the project's checks.</p></div>`,
      worklogRow(S, "wl-docs", "Worked 3m 05s · read 6 files · edited 2", [
        { icon: "file", verb: "Read", text: "docs/spec/queue.md, docs/rebuild/PLAN.md and 4 more", meta: "" },
        { icon: "pencil", verb: "Edited", code: "docs/spec/queue.md", meta: "+9 −6" },
        { icon: "pencil", verb: "Edited", code: "docs/rebuild/PLAN.md", meta: "+1 −1" },
      ]),
      landed ? landingCard(S) : liveLine("Mythra is running checks · pnpm check", "docs", "0:41"),
    ].join("");
    return {
      tb: toolbar(S, { left: `<span class="tb-title">Update the queue docs</span>${checkoutChip("queue-docs")}`, right: threadTools(S, {}) }),
      conv: `<div class="conv">${strip(S, { criteria: [{ kind: "command", text: "pnpm check", status: landed ? "passed" : "unverified", when: "10:49" }, { kind: "statement", text: "Docs describe restart replay", status: "unverified" }] })}
        <div class="tl" data-scroll="tl-docs"><div class="tl-in">${tl}</div></div>
        ${dock(S, { key: "docs", placeholder: landed ? "Ask gpt-6.3 for changes" : "Queue a message, or steer now with Ctrl+Enter", provider: "codex", model: "gpt-6.3", short: "gpt-6.3", access: "Auto-edit", effort: "low", running: !landed, kids: 0, queue: [], sees: "Sees AGENTS.md · 9 skills", billing: "ChatGPT Pro subscription" })}</div>`,
    };
  }

  /* ───────── Side panel ───────── */
  function paneHead(o) {
    return `<div class="pane-head"${o.folded ? ` data-act="unfold" data-pane="${o.id}" role="button" tabindex="0" aria-expanded="false"` : ""}>
      ${o.folded ? `<span class="chev">${ic("chevron-down", 12)}</span>` : ""}${o.icon ? ic(o.icon, 14, "t3") : ""}
      <span class="pane-title">${o.title}</span><span class="pane-meta">${o.meta || ""}</span>
      <div class="pane-actions">${o.actions || ""}</div></div>`;
  }

  function runPane(S, folded) {
    const status = S.run === "running" ? `<span class="dot-live"></span>Running <span data-elapsed="run">${S.fmtRun()}</span>` : S.run === "preparing" ? "Preparing" : S.run === "exited" ? "Exited 1" : "Stopped";
    const actions = folded
      ? `<span class="pane-meta">${status}</span>`
      : `<button class="ib" data-act="copy-output" ${tip("Copy output")}>${ic("copy", 14)}</button><button class="ib" data-act="clear-output" ${tip("Clear")}>${ic("clear", 14)}</button><button class="ib" data-act="hide-run" ${tip("Hide · Run keeps going")}>${ic("x", 14)}</button>`;
    let body = "";
    if (!folded) {
      if (S.run === "preparing") {
        body = `<div class="term"><div class="line dim">Before each run</div><div class="line">pnpm install --frozen-lockfile</div><div class="line dim">Lockfile is up to date, resolution step is skipped</div><div class="line">${spinner(12)}</div></div>`;
      } else if (S.outputCleared) {
        body = `<div class="pane-empty">${ic("terminal", 20)}<span>Output cleared. Run keeps going; new lines appear here.</span></div>`;
      } else if (S.run === "idle" || S.run === "stopped") {
        body = `<div class="term">${D.runOutput.map(([c, h]) => `<div class="line${c ? ` ${c}` : ""}">${h || " "}</div>`).join("")}<div class="exit-line">${ic("stop", 12, "t3")}Stopped by you at 10:47 · ${kbd("F5")} runs it again</div></div>`;
      } else {
        body = `<div class="term" aria-live="polite">${D.runOutput.map(([c, h], i) => `<div class="line${c ? ` ${c}` : ""}${S.streamRun ? " in" : ""}"${S.streamRun ? ` style="--i:${i}"` : ""}>${h || " "}</div>`).join("")}</div>`;
      }
    }
    return `<section class="pane${folded ? " folded" : ""}" aria-label="Run output">${paneHead({ id: "run", folded, title: "Run output", meta: `<code>pnpm dev</code>`, actions })}${folded ? "" : `<div class="pane-body" data-scroll="run-out">${body}</div>`}</section>`;
  }

  function termPane(S, folded) {
    const actions = folded ? "" : `<button class="ib" data-act="noop" ${tip("New terminal")}>${ic("plus", 14)}</button><button class="ib" data-act="toggle-term" ${tip("Close this shell", "Ctrl `")}>${ic("x", 14)}</button>`;
    const ps = `<span class="ps">PS C:\\dev\\.worktrees\\mythra-code\\queue-restart-A&gt;</span>`;
    const body = folded ? "" : `<div class="pane-body" data-scroll="term"><div class="term">${D.terminal.map(([c, h]) => c === "prompt" ? `<div class="line">${ps} ${h}${h ? "" : `<span class="cursor"></span>`}</div>` : `<div class="line">${h || " "}</div>`).join("")}</div></div>`;
    return `<section class="pane${folded ? " folded" : ""}" aria-label="Terminal">${paneHead({ id: "term", folded, title: "Terminal", meta: "PowerShell · queue-restart-A", actions })}${body}</section>`;
  }

  function peekPane(S, id) {
    const c = CHILD[id];
    const actions = `<button class="ib" data-go="#/child/${id}" ${tip("Open full size", "Ctrl click")}>${ic("expand", 14)}</button><button class="ib" data-act="close-peek" ${tip("Close", "Esc")}>${ic("x", 14)}</button>`;
    return `<section class="pane grow2" aria-label="${c.title}">${paneHead({ id: "peek", title: c.title, icon: "delegate", meta: `${c.model} · ${c.access.toLowerCase()}`, actions })}
      <div class="peek-body"><div class="peek-tl" data-scroll="peek-${id}">${childTimeline(S, id, true)}</div>
      <div class="peek-dock">${composer(S, { key: `peek-${id}`, placeholder: `Message ${c.model}…`, provider: c.provider, model: c.model, short: c.model, access: c.access, effort: "high", running: true, kids: 0, compact: true })}</div></div></section>`;
  }

  function panel(S) {
    const P = S.panel;
    const panes = [];
    if (P.peek) {
      panes.push(peekPane(S, P.peek));
      if (S.run !== "idle" || P.run) panes.push(runPane(S, true));
      if (P.term) panes.push(termPane(S, true));
    } else {
      if (P.run) panes.push(runPane(S, false));
      if (P.term) panes.push((P.run ? `<div class="split" role="separator" aria-orientation="horizontal"></div>` : "") + termPane(S, false));
    }
    return panes.join("");
  }

  /* ───────── Menus and popovers ───────── */
  const mi = (o) => `<button class="mi${o.tall ? " tall" : ""}${o.danger ? " danger" : ""}" ${o.act ? `data-act="${o.act}"` : ""} ${o.go ? `data-go="${o.go}"` : ""} ${o.data || ""} role="menuitem">${o.icon || ""}${o.sub ? `<span><span>${o.label}</span><span class="sub">${o.sub}</span></span>` : `<span>${o.label}</span>`}${o.end ? `<span class="end">${o.end}</span>` : ""}</button>`;
  const check = ic("check", 14);

  const POPS = {
    "run-menu": (S) => S.run === "running"
      ? mi({ label: "Restart", icon: ic("refresh", 16), act: "run-restart", end: kbd("Ctrl Shift F5") }) + `<div class="m-sep"></div>` + mi({ label: "Open localhost:5173", icon: ic("external", 16), act: "open-link" }) + mi({ label: "Edit Run commands…", icon: ic("sliders", 16), go: "#/project/mc/checks" })
      : mi({ label: "Run pnpm dev", icon: ic("play", 16), act: "run-start", end: kbd("F5") }) + `<div class="m-sep"></div>` + mi({ label: "Edit Run commands…", icon: ic("sliders", 16), go: "#/project/mc/checks" }) + mi({ label: "Find run command", icon: ic("sparkle", 16), act: "noop", end: "asks Haiku, read only" }),
    "thread-menu": () => mi({ label: "Rename", icon: ic("pencil", 16), act: "noop", end: kbd("F2") }) + mi({ label: "Pin a Done-when criterion…", icon: ic("pin", 16), act: "noop" }) + mi({ label: "Open Receipt", icon: ic("checks", 16), go: "#/receipt" }) + `<div class="m-sep"></div>` + mi({ label: "Try another approach…", icon: ic("refresh", 16), act: "noop" }) + mi({ label: "Hand off…", icon: ic("arrow-right", 16), act: "noop" }) + `<div class="m-sep"></div>` + `<button class="mi" aria-disabled="true" role="menuitem" data-tip="Archive is unavailable while 2 agents run">${ic("download", 16)}<span>Archive</span></button>`,
    checkout: (S, el) => {
      const b = el.dataset.branch;
      return `<div class="pop-body"><div class="pop-title">Worktree <code>${b}</code></div><dl class="kv"><dt>Path</dt><dd><code>C:\\dev\\.worktrees\\mythra-code\\${b}</code></dd><dt>Branch</dt><dd><code>mythra/${b}</code></dd><dt>Based on</dt><dd><code>main · 4f2a91c</code></dd><dt>Changes</dt><dd>2 files · +60 −7, not committed</dd></dl></div><div class="m-sep"></div>`
        + mi({ label: "Open in editor", icon: ic("external", 16), act: "noop", end: kbd("Ctrl O") }) + mi({ label: "Open in Windows Terminal", icon: ic("terminal", 16), act: "noop" }) + mi({ label: "Reveal in Explorer", icon: ic("folder", 16), act: "noop" }) + mi({ label: "Copy path", icon: ic("copy", 16), act: "noop" });
    },
    model: () => `<div class="m-head">${prov("claude", 12)}Claude Code · Claude Max</div>` + ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"].map((m, i) => mi({ label: m, icon: `<span class="mi-pad"></span>`, act: "noop", end: i === 0 ? check : "" })).join("") + mi({ label: "Fable 5.2", icon: `<span class="mi-pad"></span>`, act: "noop", end: "API key" })
      + `<div class="m-head">${prov("codex", 12)}Codex · ChatGPT Pro</div>` + mi({ label: "gpt-6.3", icon: `<span class="mi-pad"></span>`, act: "noop" }) + mi({ label: "gpt-6.3-mini", icon: `<span class="mi-pad"></span>`, act: "noop" }) + `<div class="m-sep"></div>` + mi({ label: "Manage providers…", icon: ic("sliders", 16), go: "#/settings/providers" }),
    access: () => Object.entries(ACCESS).map(([k, v]) => mi({ label: k, sub: v.sub, icon: ic(v.icon, 16), tall: true, act: "noop", end: k === "Ask first" ? check : "" })).join(""),
    effort: () => ["low", "medium", "high", "max"].map((e) => mi({ label: cap(e), icon: effort(e), act: "noop", end: e === "high" ? check : e === "max" ? "slower, more tokens" : "" })).join(""),
    attach: () => mi({ label: "Files or images…", icon: ic("file", 16), act: "noop" }) + mi({ label: "Paste a URL", icon: ic("link", 16), act: "noop" }) + mi({ label: "A thread's Receipt…", icon: ic("checks", 16), act: "noop" }),
    sees: () => `<div class="pop-body"><div class="pop-title">What this agent sees</div><p class="pop-sub">Claude Code in mythra-code, in load order</p></div>`
      + `<div class="m-head">Instructions</div>` + mi({ label: "~\\.claude\\CLAUDE.md", icon: ic("file", 16), act: "noop", end: "global · Relay" }) + mi({ label: "CLAUDE.md", icon: ic("file", 16), act: "noop", end: "imports AGENTS.md" }) + mi({ label: "AGENTS.md", icon: ic("file", 16), act: "noop", end: "7.9 KB" })
      + `<div class="m-head">Skills</div><div class="m-note">14 skills from Agent Relay, none duplicated.</div><div class="m-sep"></div>` + mi({ label: "Open in Settings", icon: ic("external", 16), go: "#/settings/relay" }),
    followup: () => `<div class="pop-body"><div class="pop-title">Follow-up on “Update the queue docs”</div><dl class="kv"><dt>Launched</dt><dd>10:40 by Opus 5.5, on Codex gpt-6.3</dd><dt>Wake when</dt><dd>its checks pass</dd><dt>Now</dt><dd>Running 6m · Mythra is running <code class="nw">pnpm check</code></dd><dt>Then</dt><dd>Opus gets the Receipt and decides what's next</dd></dl></div><div class="m-sep"></div>`
      + mi({ label: "Open thread", icon: ic("arrow-right", 16), go: "#/launched" }) + mi({ label: "Change when…", icon: ic("clock", 16), act: "noop" }) + mi({ label: "Cancel follow-up", icon: ic("x", 16), act: "cancel-followup", danger: true }),
    criterion: (S, el) => {
      const c = D.thread.criteria[+el.dataset.i];
      return c.status === "passed"
        ? `<div class="pop-body"><div class="pop-title">${ic("check-circle", 14, "pos")} Passed</div><dl class="kv"><dt>Check</dt><dd><code>${c.text}</code></dd><dt>Ran</dt><dd>10:44 by Mythra on Studio · exit 0 · 4.1 s</dd><dt>Version</dt><dd>files as of 10:44, still current</dd></dl></div><div class="m-sep"></div>` + mi({ label: "Show output", icon: ic("terminal", 16), act: "noop" }) + mi({ label: "Run again", icon: ic("refresh", 16), act: "noop" })
        : `<div class="pop-body"><div class="pop-title">Unverified</div><p class="pop-text">“${c.text}” is a statement, so no check can pass it on its own. Sign it off when you've seen it, or turn it into a check.</p></div><div class="m-sep"></div>` + mi({ label: "Sign off", icon: ic("check", 16), act: "noop" }) + mi({ label: "Turn into a check…", icon: ic("checks", 16), act: "noop" });
    },
    "req-details": () => `<div class="pop-body"><div class="pop-title">Command request</div><dl class="kv"><dt>From</dt><dd>Write restart recovery tests · Codex gpt-6.3</dd><dt>Runs in</dt><dd><code>C:\\dev\\.worktrees\\mythra-code\\queue-restart-tests</code></dd><dt>Network</dt><dd>none</dd><dt>Writes</dt><dd>inside the worktree only</dd><dt>Why you're asked</dt><dd>Ask first is on for this agent</dd></dl></div>`,
    brief: () => `<div class="pop-body"><div class="pop-title">Brief from Opus 5.5</div><p class="pop-text">Write a test that starts a real engine, queues two held entries, kills the engine mid-send, restarts it and checks both entries come back in order. Don't change production code.</p></div>`,
    project: () => D.projects.map((p) => mi({ label: p.name, icon: `<span class="tile">${p.mono}</span>`, act: "noop", end: p.id === "mc" ? check : p.machine === "mbp" ? "MacBook Pro" : "" })).join("") + `<div class="m-sep"></div>` + mi({ label: "New project…", icon: ic("plus", 16), go: "#/setup/folder", end: kbd("Ctrl Shift N") }),
    "checkout-new": () => mi({ label: "New worktree from main", sub: "An isolated copy. Recommended when agents run in parallel.", icon: ic("worktree", 16), tall: true, act: "noop", end: check }) + mi({ label: "Project folder", sub: "C:\\dev\\mythra-code, shared with other threads", icon: ic("folder", 16), tall: true, act: "noop" }) + mi({ label: "Existing branch…", icon: ic("branch", 16), act: "noop" }),
  };

  /* ───────── Command palette ───────── */
  function paletteItems() {
    return [
      { g: "Needs you", glyph: glyph("needs"), label: "Write restart recovery tests · approve a command", go: "#/child/tests", end: "mythra-code" },
      { g: "Needs you", glyph: glyph("needs"), label: "Pricing page copy · question", go: "#/desk", end: "mythra-web" },
      { g: "Needs you", glyph: glyph("needs"), label: "Benchmark tokenizer · paid launch", go: "#/desk", end: "agent-relay" },
      { g: "Threads", glyph: glyph("run"), label: "Queue entries survive an engine restart", go: "#/thread", end: "mythra-code" },
      { g: "Threads", glyph: glyph("task"), label: "Prevent duplicate sends on reconnect", go: "#/receipt", end: "mythra-code" },
      { g: "Threads", glyph: glyph("run"), label: "Update the queue docs", go: "#/launched", end: "mythra-code" },
      { g: "Threads", glyph: glyph("fail"), label: "Skill digest mismatch on Windows paths", go: "#/desk", end: "agent-relay" },
      { g: "Commands", glyph: ic("play", 14), label: "Run pnpm dev", act: "run-start", end: kbd("F5") },
      { g: "Commands", glyph: ic("terminal", 14), label: "Show terminal", act: "toggle-term", end: kbd("Ctrl `") },
      { g: "Commands", glyph: ic("compose", 14), label: "New thread in mythra-code", go: "#/new", end: kbd("Ctrl N") },
      { g: "Commands", glyph: ic("folder", 14), label: "New project…", go: "#/setup/folder", end: kbd("Ctrl Shift N") },
      { g: "Commands", glyph: ic("sidebar", 14), label: "Hide sidebar", act: "toggle-sidebar", end: kbd("Ctrl B") },
      { g: "Settings", glyph: ic("contrast", 14), label: "Appearance", go: "#/settings/appearance", end: "" },
      { g: "Settings", glyph: ic("chip", 14), label: "Providers", go: "#/settings/providers", end: "" },
      { g: "Settings", glyph: ic("sync", 14), label: "Agent Relay · what this agent sees", go: "#/settings/relay", end: "" },
      { g: "Settings", glyph: ic("coin", 14), label: "Spending limits", go: "#/usage", end: "" },
    ];
  }

  function palette(S) {
    const q = S.palQuery.trim().toLowerCase();
    const items = paletteItems().filter((i) => !q || i.label.toLowerCase().includes(q) || i.g.toLowerCase().includes(q));
    S.palItems = items;
    let last = "";
    const list = items.map((it, i) => {
      const head = it.g !== last ? `<div class="pal-group">${it.g}</div>` : "";
      last = it.g;
      return `${head}<button class="pal-item${i === S.palIndex ? " is-active" : ""}" data-pal="${i}" role="option" aria-selected="${i === S.palIndex}"><span class="glyph">${it.glyph}</span><span class="ell">${esc(it.label)}</span><span class="end">${it.end}</span></button>`;
    }).join("");
    return `<div class="scrim" data-act="close-palette"></div><div class="palette" role="dialog" aria-label="Command palette">
      <div class="pal-input">${ic("search", 16)}<input id="pal-q" placeholder="Jump to a thread, project or command…" value="${esc(S.palQuery)}" autocomplete="off" aria-label="Search"></div>
      <div class="pal-list" role="listbox">${list || `<div class="pal-empty">Nothing matches “${esc(S.palQuery)}”. Try a thread title, a project or a command.</div>`}</div>
      <div class="pal-foot"><span>${kbd("↑")}${kbd("↓")} move</span><span>${kbd("Enter")} open</span><span>${kbd("Esc")} close</span></div></div>`;
  }

  window.MV = { esc, kbd, tip, prov, cap, glyph, ACCESS, sidebar, toolbar, threadTools, checkoutChip, strip, userMsg, runHead, worklogRow, requestCard, answered, liveLine, composer, dock, newThread, threadView, childView, launchedView, panel, POPS, palette, CHILD, mi };
})();

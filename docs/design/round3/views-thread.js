/* Mythra Code 2.0 · round 3 · views: a thread (strip, timeline, request card, composer),
 * the new-thread screen, and what the right panel shows. */
(function () {
  "use strict";
  const V = (window.MV = window.MV || {});
  const ic = (n, s, c) => MI.ic(n, s, c);
  const esc = MC.esc;
  const chev = () => ic("chevron-down", 12, "chev");
  const md = (t) => V.md(t);
  /* Every top-level timeline item: keyed, FLIPs vertically when something above it changes. */
  const item = (k, cls, html, enter = "rise", extra = "") =>
    `<div class="${cls}" data-k="${k}" data-flip="tl-${k}" data-flip-local data-flip-axis="y" data-enter="${enter}"${extra}>${html}</div>`;

  /* ───────── Composer (Folio lineage): queue attached on top, chips, mic, stop, send ───────── */
  V.composer = function (S, o) {
    const queue = o.queue
      ? `<div class="queue" data-k="queue" data-share="queued">${ic("queue", 14)}<span class="lbl">Queued</span><span class="ell grow">${esc(o.queue)}</span><button class="btn ghost sm" data-act="queue-send">Send now</button><button class="ib sm" data-act="queue-drop" aria-label="Remove from the queue" data-tip="Remove from the queue">${ic("x", 14)}</button></div>`
      : "";
    const model = o.model || "Opus 5.5";
    const effort = o.effort || S.effort;
    const stop = o.running ? `<button class="stopb" data-act="stop-agent" aria-label="Stop" data-tip="${esc(o.stopTip || "Stop")}" data-kbd="Ctrl+.">${ic("stop", 12)}</button>` : "";
    const ctx = o.ctx || "";
    return `<div class="measure cz-wrap" data-share="composer${o.panel ? "-panel" : ""}" data-share-slow>${queue}
      <div class="cz" data-k="cz"${o.disabled ? ' aria-disabled="true"' : ""}>
        <textarea class="cz-field" data-k="field" rows="1" placeholder="${esc(o.placeholder)}" aria-label="${esc(o.label || "Message")}"${o.disabled ? " disabled" : ""}></textarea>
        <div class="cz-row">
          ${o.panel ? "" : `<button class="ib" data-act="noop" aria-label="Attach files" data-tip="Attach files or images">${ic("plus")}</button>`}
          <button class="chip" data-act="pop" data-pop="model${o.panel ? "-p" : ""}" aria-haspopup="menu" aria-expanded="${S.pop === `model${o.panel ? "-p" : ""}`}" aria-label="Model: ${esc(model)}, ${esc(effort)} effort">${V.provider(o.provider || "claude")}<span>${esc(model)}</span><span class="sub">${esc(effort)}</span>${chev()}</button>
          <button class="chip" data-act="pop" data-pop="access${o.panel ? "-p" : ""}" aria-haspopup="menu" aria-expanded="${S.pop === `access${o.panel ? "-p" : ""}`}" aria-label="Access: ${esc(o.access || "Ask first")}">${ic("shield", 14)}<span>${esc(o.access || "Ask first")}</span>${chev()}</button>
          <span class="spacer"></span>
          <button class="ib" data-act="noop" aria-label="Dictate" data-tip="Hold to talk" data-kbd="Ctrl+Space">${ic("mic")}</button>
          ${stop}
          <button class="send" data-act="send" aria-label="${o.running ? "Queue message" : "Send"}" aria-disabled="true" data-tip="${o.running ? "Queue · Ctrl+Enter steers now" : "Send"}" data-kbd="Enter">${ic("arrow-up")}</button>
        </div>
      </div>${ctx}${o.note ? `<div class="cz-note">${o.note}</div>` : ""}
    </div>`;
  };

  /* ───────── The strip: Done when · Agents · Follow-up, each a summary that opens its sheet ───────── */
  function strip(S) {
    const segs = [];
    const crit = MS.criteria(S);
    const met = crit.filter((c) => c.s === "pass").length;
    const mini = (s) => (s === "pass" ? ic("check-circle", 14, "g-pass") : s === "run" ? MI.spinner(13) : s === "needs" ? '<span class="dot" style="margin:0 3px"></span>' : ic("circle", 14, "g-wait"));
    segs.push(`<button class="sbtn" data-act="pop" data-pop="strip-done" data-tip="What proves this thread is done" aria-haspopup="dialog" aria-expanded="${S.pop === "strip-done"}"><span class="lbl">Done when</span><span class="glyphs" data-k="dg${met}">${crit.map((c) => mini(c.s)).join("")}</span><span class="val">${met} of ${crit.length}</span></button>`);
    if (MS.agentsStarted(S)) {
      const st = ["audit", "tests"].map((id) => MS.agentStatus(S, id));
      const needs = st.filter((s) => s === "needs").length;
      const run = st.filter((s) => s === "run").length;
      const val = needs ? `<span class="val needs">${needs} needs you</span>` : run ? `<span class="val">${run} running</span>` : `<span class="val">2 finished</span>`;
      segs.push(`<button class="sbtn" data-act="pop" data-pop="strip-agents" data-tip="Sub-agents working for this thread" aria-haspopup="dialog" aria-expanded="${S.pop === "strip-agents"}"><span class="lbl">Agents</span><span class="glyphs">${st.map((s) => mini(s === "done" ? "pass" : s)).join("")}</span>${val}</button>`);
    }
    const f = MD.thread.followup;
    const started = S.demo.follow === "started";
    segs.push(`<button class="sbtn give" data-act="pop" data-pop="strip-follow" data-tip="A thread that starts when this one is done" aria-haspopup="dialog" aria-expanded="${S.pop === "strip-follow"}"><span class="lbl">Follow-up</span><span class="val ell">${esc(f.title)}</span><span class="lbl when">${started ? "started" : esc(f.when)}</span></button>`);
    return `<div class="strip" data-k="strip"><div class="measure strip-in" data-flip="strip">${segs.join('<span class="vsep"></span>')}</div></div>`;
  }

  V.sheetDone = function (S) {
    const c = MD.thread.criteria;
    const landed = S.demo.landed;
    return `<div class="sheet-head"><span>Done when</span><span class="meta">${landed ? 2 : 1} of 2 met</span></div>
      <div class="sh-row">${V.glyph("pass")}<div class="sh-main"><div class="t"><code>${esc(c[0].text)}</code></div><div class="d">Passed ${landed ? "10:52" : c[0].when} · ${c[0].time}</div></div><div class="acts"><button class="btn ghost sm" data-act="noop">Re-run</button></div></div>
      <div class="sh-row">${V.glyph(landed ? "pass" : "unverified")}<div class="sh-main"><div class="t">${esc(c[1].text)}</div><div class="d">${landed ? "Shown by queue-restart.test.ts" : "A statement: a test or your sign-off proves it"}</div></div>${landed ? "" : '<div class="acts"><button class="btn sm" data-act="noop">Sign off</button></div>'}</div>
      <div class="sheet-foot"><button class="btn ghost sm" data-act="noop">${ic("plus", 14)}Add</button><span class="meta">Pinned by you at 10:31</span></div>`;
  };
  V.sheetAgents = function (S) {
    const rows = ["audit", "tests"].map((id) => {
      const a = MD.agents[id];
      const st = MS.agentStatus(S, id);
      return `<div class="sh-row">${V.glyph(st === "done" ? "pass" : st)}<div class="sh-main"><div class="t">${esc(a.title)}</div><div class="d">${a.provider === "codex" ? "Codex" : "Claude"} ${esc(a.model)} · ${esc(a.isolation)} · ${esc(a.access)}</div></div><div class="acts"><button class="btn sm" data-act="agent" data-id="${id}">Open</button></div></div>`;
    });
    return `<div class="sheet-head"><span>Agents</span><span class="meta">up to 3 at once</span></div>${rows.join("")}
      <div class="sheet-foot"><span class="t3" style="font-size:var(--fs-meta)">New sub-agents use Sonnet 5.5, read only.</span><span class="meta"><button class="link-btn" data-act="project-agents">Change</button></span></div>`;
  };
  V.sheetFollow = function (S) {
    const f = MD.thread.followup;
    const started = S.demo.follow === "started";
    return `<div class="sheet-head"><span>Follow-up</span><span class="meta">a launched thread</span></div>
      <div class="sh-row">${V.glyph(started ? "run" : "queued")}<div class="sh-main"><div class="t">${esc(f.title)}</div><div class="d">Codex ${esc(f.model)} · own worktree · ${started ? "started at 10:52" : "starts when this thread's checks pass"}</div></div><div class="acts"><button class="btn sm" data-act="open" data-id="docs">Open</button></div></div>
      <div class="sheet-foot">${started ? "" : '<button class="btn sm" data-act="noop">Start now</button>'}<button class="btn ghost sm" data-act="noop">Edit</button><span class="meta"><button class="link-btn" data-act="noop">Cancel follow-up</button></span></div>`;
  };

  /* ───────── The request card ───────── */
  V.request = function (S, where) {
    const R = MD.thread.request;
    const a = MD.agents[R.agent];
    const details = S.reqDetails
      ? `<dl class="req-details" data-k="det" data-enter="fade"><dt>Asked by</dt><dd>${esc(a.title)}, a sub-agent of this thread (Codex ${esc(a.model)})</dd><dt>Runs in</dt><dd>Its own worktree, <span class="mono">queue-restart-tests</span></dd><dt>For this thread</dt><dd>${md(R.scope)}</dd><dt>Every time</dt><dd><button class="link-btn" data-act="project-agents">Add it to the project's allowed commands</button></dd></dl>`
      : "";
    return `<div class="req-head">${V.glyph("needs")}<span><b>${esc(a.title)}</b> ${esc(R.verb)}</span><span class="meta">just now</span></div>
      <div class="req-body">
        <p class="req-why">${md(R.why)}</p>
        <div class="req-cmd"><span class="pr">$</span><span>${esc(R.cmd)}</span><span class="cwd">in ${esc(R.cwd)}</span></div>
        <div class="req-acts">
          <button class="btn key lg" data-act="allow" data-tip="Allow once" data-kbd="Ctrl+Enter">Allow once</button>
          <button class="btn lg" data-act="allow">Allow for this thread</button>
          <button class="btn ghost lg" data-act="deny" data-tip="Deny" data-kbd="Ctrl+Backspace">Deny</button>
          <button class="btn ghost more" data-act="req-details" aria-expanded="${!!S.reqDetails}">Details ${ic(S.reqDetails ? "chevron-up" : "chevron-down", 12)}</button>
        </div>${details}
      </div>`;
  };

  /* ───────── The main thread, scripted ───────── */
  function queueTimeline(S) {
    const D = S.demo;
    const T = MD.thread;
    const out = [];
    out.push(item("u1", "t-user", `<div class="bubble">${md(T.ask)}</div>`));
    const log = S.worklogOpen
      ? `<div class="wlog" data-k="wlog" data-enter="fade">${T.worklog.map((w) => `<div class="wl">${ic(w.icon, 14)}<span class="verb">${w.verb}</span>${w.code ? `<code class="ell">${esc(w.code)}</code>` : `<span class="ell">${esc(w.text)}</span>`}${w.meta ? `<span class="meta">${esc(w.meta)}</span>` : ""}</div>`).join("")}</div>`
      : "";
    out.push(item("turn1", "t-turn", `<button class="worked" data-act="worklog" aria-expanded="${!!S.worklogOpen}">${ic("chevron-right", 12, "chev")}<span>${T.worked}</span><span class="sep-dot"></span><span>read 9 files, 2 edits, 2 commands</span></button>${log}<div class="prose"><p>${md(T.prose1)}</p><p>${md(T.prose2)}</p></div>`));
    if (MS.agentsStarted(S)) {
      const done = MS.agentStatus(S, "audit") === "done" && MS.agentStatus(S, "tests") === "done";
      const rows = ["audit", "tests"].map((id) => {
        const a = MD.agents[id];
        const st = MS.agentStatus(S, id);
        const label = st === "needs" ? "Needs you" : st === "done" ? `Finished · ${MS.fmt(a.finishedAt)}` : `<span data-tick="agent:${id}">${MS.agentTime(S, id)}</span>`;
        return `<button class="arow" data-k="ar-${id}" data-act="agent" data-id="${id}" aria-pressed="${S.panel === `agent:${id}`}" data-tip="Open in the panel" data-kbd="Ctrl+Click opens full size">${V.glyph(st === "done" ? "pass" : st)}<span class="ell">${esc(a.title)}</span><span class="who">${esc(a.model)}</span><span class="st${st === "needs" ? " needs" : ""}">${label}</span>${ic("chevron-right", 14, "go")}</button>`;
      });
      out.push(item("dlg", "dlg", `<div class="dlg-head">${ic("delegate", 14)}<span>${done ? "2 agents finished" : "Started 2 agents"}</span></div>${rows.join("")}`));
    }
    if (D.req === "pending") {
      if (S.panel === "agent:tests") out.push(item("req-loc", "req locator", `${V.glyph("needs")}<span><b>${esc(MD.agents.tests.title)}</b> is asking in the panel</span>${ic("arrow-right", 14)}`, "fade", ' data-exit="fade"'));
      else out.push(item("req", "req", V.request(S, "main"), "card", ' data-exit="card" role="group" aria-label="Request from Write restart recovery tests"'));
    } else if (D.req === "allowed") {
      out.push(item("rec", "rec", `${ic("check", 14)}<span class="ell">Allowed once: <code>${esc(T.request.cmd)}</code> for ${esc(MD.agents.tests.title)}</span><span class="meta">10:47</span>`, "fade"));
    } else if (D.req === "denied") {
      out.push(item("rec", "rec denied", `${ic("x", 14)}<span class="ell">Denied: <code>${esc(T.request.cmd)}</code> for ${esc(MD.agents.tests.title)}</span><span class="meta">10:47</span>`, "fade"));
    }
    if (D.p3) out.push(item("p3", "t-turn", `<div class="prose"><p>${md(T.prose3)}</p></div>`));
    if (D.sent) out.push(item("u2", "t-user", `<div class="bubble" data-share="queued">${md(T.queued)}</div>`, "none"));
    if (D.p4) out.push(item("turn2", "t-turn", `<button class="worked" aria-expanded="false" data-act="noop">${ic("chevron-right", 12, "chev")}<span>${T.worked2}</span><span class="sep-dot"></span><span>read 2 files, 1 edit, 1 command</span></button><div class="prose"><p>${md(T.prose4)}</p></div>`));
    if (D.checks) {
      const all = D.checks.every((c) => c === "pass");
      const rows = T.checks.map((c, i) => `<div class="ck" data-s="${D.checks[i]}">${V.glyph(D.checks[i])}${c.cmd ? `<code>${esc(c.cmd)}</code>` : `<span>${esc(c.text)}</span>`}<span class="meta">${D.checks[i] === "pass" ? esc(c.time) : ""}</span></div>`).join("");
      out.push(item("checks", "checks", `<div class="checks-head">${all ? ic("checks", 14) : MI.spinner(14)}<span>${all ? "Checks passed" : "Running checks"}</span></div>${rows}`));
    }
    if (D.landed) {
      const L = T.landing;
      out.push(item("land", "land", `<div class="land-head">${ic("check-circle", 16, "g-pass")}<span>Ready to review</span><span class="meta">10:52</span></div>
        <div class="land-facts">Done when 2 of 2 met<span class="sep-dot"></span>${L.files} files changed <span class="pos">+${L.add}</span> <span class="neg">−${L.del}</span><span class="sep-dot"></span>Follow-up started</div>
        <div class="land-acts"><button class="btn key" data-act="receipt-thread">Review changes</button><button class="btn ghost" data-act="noop">Show diff</button></div>`, "land"));
    }
    const live = MS.liveLine(S);
    if (live) out.push(item("live", `live-line${live.needs ? " needs" : ""}`, `${live.needs ? '<span class="glyph"><span class="dot"></span></span>' : `<span class="glyph">${MI.spinner(14)}</span>`}<span>${live.text}</span><span class="sep-dot"></span><span class="num" data-tick="thread">${MS.threadTime(S)}</span>`, "fade", ' data-exit="fade"'));
    return out.join("");
  }

  /* Other threads: enough to be real when you open them */
  function otherTimeline(S, id) {
    const o = MD.others[id];
    const out = [item("u1", "t-user", `<div class="bubble">${md(o.ask)}</div>`)];
    const worked = (t) => item("turn1", "t-turn", `<button class="worked" data-act="noop" aria-expanded="false">${ic("chevron-right", 12, "chev")}<span>${t}</span></button>${o.reply ? `<div class="prose"><p>${md(o.reply)}</p></div>` : ""}`);
    if (o.kind === "fresh") {
      out.push(item("live", "live-line", `<span class="glyph">${MI.spinner(14)}</span><span>${S.freshWorking ? "Working" : "Starting Opus 5.5"}</span>`, "fade"));
    } else if (o.kind === "followup") {
      const started = S.demo.follow === "started";
      out.unshift(item("from", "rec", `${ic("launch", 14)}<span>Launched from <button class="link-btn" data-act="open" data-id="queue">Queue entries survive an engine restart</button></span><span class="meta">10:40</span>`));
      out.push(item("live", "live-line", started ? `<span class="glyph">${MI.spinner(14)}</span><span>Working</span>` : `<span class="glyph">${ic("clock", 14, "g-wait")}</span><span>Starts when its parent's checks pass</span>`));
    } else if (o.kind === "review") {
      out.push(worked("Worked for 6m 12s"));
      out.push(item("land", "land", `<div class="land-head">${ic("check-circle", 16, "g-pass")}<span>Ready to review</span><span class="meta">09:41</span></div><div class="land-facts">Done when 1 of 1 met<span class="sep-dot"></span>3 files changed <span class="pos">+52</span> <span class="neg">−9</span></div><div class="land-acts"><button class="btn key" data-act="noop">Review changes</button></div>`, "none"));
    } else if (o.kind === "run") {
      out.push(worked("Working for 9m"));
      out.push(item("live", "live-line", `<span class="glyph">${MI.spinner(14)}</span><span>Working</span><span class="sep-dot"></span><span class="num">9m 02s</span>`));
    } else if (o.kind === "idle") {
      out.push(worked("Worked for 4m 40s"));
    } else if (o.kind === "edit") {
      out.push(worked("Worked for 1m 05s"));
      out.push(item("req", "req", `<div class="req-head">${V.glyph("needs")}<span><b>Opus</b> wants to edit 3 files</span><span class="meta">1m</span></div><div class="req-body"><p class="req-why">To keep the fastest tokenizer variant and remove the other two.</p><div class="req-files"><span>M  src/tokenize/index.ts</span><span>D  src/tokenize/regex.ts</span><span>D  src/tokenize/split.ts</span></div><div class="req-acts"><button class="btn key lg" data-act="noop">Allow once</button><button class="btn lg" data-act="noop">Allow for this thread</button><button class="btn ghost lg" data-act="noop">Deny</button><button class="btn ghost more" data-act="noop">Show diff</button></div></div>`, "none"));
    } else if (o.kind === "question") {
      out.push(worked("Worked for 2m 18s"));
      out.push(item("req", "req", `<div class="req-head">${V.glyph("needs")}<span><b>Opus</b> has a question</span><span class="meta">6m</span></div><div class="req-body"><p class="req-why">The page lists three plans. Which one should be highlighted as the default?</p><div class="req-acts"><button class="btn lg" data-act="noop">Pro</button><button class="btn lg" data-act="noop">Team</button><button class="btn lg" data-act="noop">None</button><span class="meta more">or reply below</span></div></div>`, "none"));
    } else if (o.kind === "fail") {
      out.push(worked("Worked for 3m 30s"));
      out.push(item("checks", "checks", `<div class="checks-head">${ic("x-circle", 14, "g-fail")}<span>A check failed</span></div><div class="ck" data-s="pass">${V.glyph("pass")}<code>pnpm typecheck</code><span class="meta">17 s</span></div><div class="ck">${V.glyph("fail")}<code>pnpm test -- digest</code><span class="meta">2 of 31 failed</span></div>`, "none"));
      out.push(item("err", "errc", `<div class="errc-head">${ic("x-circle", 16)}<span>The digest test still fails on Windows paths</span></div><p><code>expected "skills/run/SKILL.md" to equal "skills\\run\\SKILL.md"</code> in <span class="mono">digest.test.ts:41</span></p><div class="acts"><button class="btn" data-act="noop">Show output</button><button class="btn ghost" data-act="noop">Ask Opus to fix it</button></div>`, "none"));
    }
    return out.join("");
  }

  function loadingTimeline() {
    const line = (w, h = 12, mt = 10) => `<div class="sk" style="width:${w};height:${h}px;margin-top:${mt}px"></div>`;
    return `<div class="t-user"><div class="sk" style="width:58%;height:68px;border-radius:var(--r-lg)"></div></div>
      ${line("22%", 12, 8)}${line("96%", 14, 20)}${line("91%", 14)}${line("64%", 14)}
      <div class="sk" style="width:100%;height:96px;border-radius:var(--r-lg);margin-top:28px"></div>`;
  }

  V.thread = function (S) {
    const id = S.route.id;
    const isQueue = id === "queue";
    const loading = S.states === "loading";
    const error = S.states === "error";
    const running = (isQueue && !S.demo.landed && !loading) || (MD.others[id] && ["fresh", "run"].includes(MD.others[id].kind));
    const timeline = loading ? loadingTimeline() : isQueue ? queueTimeline(S) : otherTimeline(S, id);
    const banner = error ? `<div class="banner" data-k="banner" role="alert">${ic("x-circle", 16)}<span>Lost the connection to the engine. Reconnecting in <span class="num">3</span> s…</span><button class="btn sm" data-act="noop">Retry now</button></div>` : "";
    const stripHtml = isQueue && !loading ? strip(S) : loading ? `<div class="strip"><div class="measure strip-in" data-flip="strip"><div class="sk" style="width:120px;height:12px;margin-left:8px"></div><div class="sk" style="width:150px;height:12px;margin-left:24px"></div></div></div>` : "";
    const cz = V.composer(S, {
      queue: isQueue && !S.demo.sent && !loading ? MD.thread.queued : "",
      running,
      placeholder: running ? "Queue a message for Opus" : "Message Opus",
      stopTip: "Stop Opus and its 2 sub-agents",
      disabled: error,
      note: error ? `${ic("info", 14)}<span>Sending is paused until the engine is back. Nothing you type is lost.</span>` : "",
    });
    return `<div class="vw conv" data-k="v-thread-${id}${S.states ? `-${S.states}` : ""}" data-enter="view">${banner}${stripHtml}
      <div class="scroll" data-scroll="main"><div class="measure col" data-flip="col" data-flip-axis="x">${timeline}</div></div>${cz}</div>`;
  };

  /* ───────── New thread ───────── */
  V.newThread = function (S) {
    if (S.states === "empty") {
      return `<div class="vw newt" data-k="v-new-empty" data-enter="view"><div class="ml-slot" data-k="ml" data-keep>${MI.animatedMark()}</div>
        <h1 class="newt-q">Welcome to Mythra Code</h1>
        <div class="newt-empty"><p>Add a project folder, and every thread, agent and check in it shows up here.</p>
        <div class="acts"><button class="btn key lg" data-act="add-project">${ic("folder-plus")}Add project</button><button class="btn lg" data-act="noop">Clone a repository</button></div></div></div>`;
    }
    const p = MD.projects.find((x) => x.id === S.newProject) || MD.projects[0];
    const ctx = `<div class="ctx"><button class="chip" data-act="pop" data-pop="ctx-project" aria-haspopup="menu">${V.tile(p)}<span>${esc(p.name)}</span>${chev()}</button><button class="chip" data-act="pop" data-pop="ctx-tree" aria-haspopup="menu">${ic("worktree", 14)}<span>New worktree from main</span>${chev()}</button><span class="sees" data-tip="Instructions and skills this thread starts with">Reads AGENTS.md and 2 skills · Claude Max</span></div>`;
    return `<div class="vw newt" data-k="v-new" data-enter="view">
      <div class="ml-slot" data-k="ml" data-keep>${MI.animatedMark()}</div>
      <h1 class="newt-q">What should we build?</h1>
      ${V.composer(S, { placeholder: "Describe a task, or ask about the code", ctx })}
    </div>`;
  };

  /* ───────── The right panel: Run output, a terminal, or a sub-agent ───────── */
  const close = `<button class="ib sm" data-act="panel-close" aria-label="Close the panel" data-tip="Close the panel" data-kbd="Ctrl+\\">${ic("x", 14)}</button>`;

  function runPanel(S) {
    const st = MS.runState(S);
    const n = st === "starting" ? Math.min(S.runLines, MD.runOutput.length) : st === "idle" ? 0 : MD.runOutput.length;
    const lines = MD.runOutput.slice(0, n).map(([c, h], i) => `<div class="ln${c ? ` ${c}` : ""}" data-k="l${i}" data-enter="line">${h || " "}</div>`).join("");
    const exited = st === "exited" ? '<div class="ln a-red" data-k="exit" data-enter="line">Error: listen EADDRINUSE: address already in use 127.0.0.1:47210</div><div class="ln dim" data-k="exit2" data-enter="line">pnpm dev exited with code 1</div>' : "";
    const lamp = st === "running" ? '<span class="dot live"></span>' : st === "starting" ? MI.spinner(12) : st === "exited" ? '<span class="dot fail"></span>' : ic("play", 12);
    const idle = st === "idle" ? `<div class="pv-empty" data-k="pv-idle" data-enter="fade"><p>Nothing is running in this checkout.</p><p class="t3">Start <span class="mono">pnpm dev</span> with Run in the toolbar, or press ${MC.kbd("F5")}.</p></div>` : "";
    return `<section class="pv" data-k="pv-run" data-enter="swap" data-exit="fade" aria-label="Run output">
      <header class="pv-head"><div class="pv-title"><span class="glyph">${lamp}</span><span>Run</span><span class="meta mono">pnpm dev</span></div>
        ${st === "idle" ? "" : `<button class="ib sm" data-act="noop" aria-label="Clear output" data-tip="Clear output">${ic("clear", 14)}</button>`}${close}</header>
      <div class="pv-body" data-scroll="run"><div class="log">${lines}${exited}</div>${idle}</div></section>`;
  }

  function termPanel(S) {
    const tabs = S.term.tabs;
    const cur = tabs[S.term.active];
    const t = MD.terminals[cur.shell] || MD.terminals.pwsh;
    const head = tabs.length > 1
      ? `<div class="ptabs" role="tablist" aria-label="Terminals">${tabs.map((x, i) => `<button class="ptab" role="tab" data-k="tt${x.id}" data-enter="pop" aria-selected="${i === S.term.active}" data-act="term-tab" data-id="${i}">${ic("terminal", 14)}${esc(MD.terminals[x.shell] ? MD.terminals[x.shell].name : x.shell)}</button>`).join("")}</div>`
      : `<div class="pv-title">${ic("terminal", 14)}<span>Terminal</span><span class="meta">${esc(t.name)}</span></div>`;
    // A two-line prompt (Git Bash) is two lines: the hanging indent is only for lines that wrap
    const ps = t.prompt.split("\n");
    const psHead = ps.slice(0, -1).map((p) => `<div class="ln"><span class="ps">${p}</span></div>`).join("");
    const lines = t.lines.map(([k, h], i) => (k === "prompt" ? `${psHead}<div class="ln"><span class="ps">${ps[ps.length - 1]}</span> <span class="cmd">${h}</span>${i === t.lines.length - 1 ? '<span class="cursor"></span>' : ""}</div>` : `<div class="ln">${h || " "}</div>`)).join("");
    return `<section class="pv" data-k="pv-term" data-enter="swap" data-exit="fade" aria-label="Terminal">
      <header class="pv-head">${head}<button class="ib sm" data-act="pop" data-pop="shell" aria-label="New terminal" aria-haspopup="menu" data-tip="New terminal" data-kbd="Ctrl+Shift+\`">${ic("plus", 14)}</button>${close}</header>
      <div class="pv-body term" data-scroll="term"><div class="log" data-k="tl-${cur.id}" data-enter="fade">${lines}</div></div></section>`;
  }

  function agentPanel(S, id) {
    const a = MD.agents[id];
    const st = MS.agentStatus(S, id);
    const body = [];
    body.push(`<div class="apv-meta"><span>${V.provider(a.provider, 12)}${a.provider === "codex" ? "Codex" : "Claude"} ${esc(a.model)}</span><span>${ic("worktree", 12)}${esc(a.isolation)}</span><span>${ic("shield", 12)}${esc(a.access)}</span><span>${ic("coin", 12)}${esc(a.billing)}</span></div>`);
    body.push(`<div class="t-user" style="justify-content:flex-start;margin-bottom:16px"><div class="bubble" style="max-width:100%"><div class="meta" style="margin-bottom:2px">From Opus</div>${md(a.brief)}</div></div>`);
    body.push(`<div class="wlog" style="margin-left:7px">${a.log.map((w) => `<div class="wl">${ic(w.icon, 14)}<span class="verb">${w.verb}</span>${w.code ? `<code class="ell">${esc(w.code)}</code>` : `<span class="ell">${esc(w.text)}</span>`}${w.meta ? `<span class="meta">${esc(w.meta)}</span>` : ""}</div>`).join("")}</div>`);
    if (st === "done") body.push(`<div class="prose" data-k="says" data-enter="rise"><p>${md(a.says)}</p></div>`);
    if (id === "tests" && S.demo.req === "pending") body.push(`<div class="req" data-k="req-p" data-enter="card" data-exit="card">${V.request(S, "panel")}</div>`);
    if (id === "tests" && S.demo.req === "allowed") body.push(`<div class="rec" data-k="rec-p" data-enter="fade">${ic("check", 14)}<span class="ell">Allowed once: <code>${esc(MD.thread.request.cmd)}</code></span><span class="meta">10:47</span></div>`);
    if (st === "run") body.push(`<div class="live-line" data-k="live-p">${MI.spinner(14)}<span>Working</span><span class="sep-dot"></span><span class="num" data-tick="agent:${id}">${MS.agentTime(S, id)}</span></div>`);
    if (st === "done") body.push(`<div class="rec" data-k="done-p" data-enter="fade">${ic("check-circle", 14)}<span>Finished in ${MS.fmt(a.finishedAt)}. Opus has the result.</span></div>`);
    return `<section class="pv" data-k="pv-agent-${id}" data-enter="swap" data-exit="fade" aria-label="Sub-agent: ${esc(a.title)}">
      <header class="pv-head"><div class="pv-title">${V.glyph(st === "done" ? "pass" : st)}<span class="ell" data-tip-overflow>${esc(a.title)}</span></div>
        <button class="ib sm" data-act="agent-full" aria-label="Open full size" data-tip="Open full size">${ic("expand", 14)}</button>${close}</header>
      <div class="pv-body" data-scroll="agent"><div class="apv-body">${body.join("")}</div></div>
      ${V.composer(S, { panel: true, model: a.model, effort: a.effort, provider: a.provider, access: a.access, placeholder: `Message ${a.title}`, label: `Message ${a.title}`, running: st !== "done", stopTip: "Stop this agent" })}
    </section>`;
  }

  V.panel = function (S) {
    const id = S.panel || S.panelLast;
    let html = "";
    if (id === "run") html = runPanel(S);
    else if (id === "term") html = termPanel(S);
    else if (id && id.startsWith("agent:")) html = agentPanel(S, id.slice(6));
    return `${html}<div class="resize" data-resize="panel" aria-hidden="true"></div>`;
  };
})();

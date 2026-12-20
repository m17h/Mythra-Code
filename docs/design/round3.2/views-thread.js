/* Mythra Code 2.0 · round 3.2 · views: a thread (timeline, records, request card, composer), a
 * sub-agent's thread, the new-thread screen, the Run and Terminal drawer, and the details sheet.
 * Nothing sits between the toolbar and the conversation (rule 18): what the strip carried lives in
 * the conversation where it happened, or one click away under the title. */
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
  const wlog = (log) => `<div class="wlog" data-k="wlog" data-enter="fade">${log.map((w) => `<div class="wl">${ic(w.icon, 14)}<span class="verb">${w.verb}</span>${w.code ? `<code class="ell">${esc(w.code)}</code>` : `<span class="ell">${esc(w.text)}</span>`}${w.meta ? `<span class="meta">${esc(w.meta)}</span>` : ""}</div>`).join("")}</div>`;

  /* ───────── Composer (Folio lineage): queue attached on top, chips, mic, stop, send ───────── */
  V.composer = function (S, o) {
    const queue = o.queue
      ? `<div class="queue" data-k="queue" data-share="queued">${ic("queue", 14)}<span class="lbl">Queued</span><span class="ell grow">${esc(o.queue)}</span><button class="btn ghost sm" data-act="queue-send">Send now</button><button class="ib sm" data-act="queue-drop" aria-label="Remove from the queue" data-tip="Remove from the queue">${ic("x", 14)}</button></div>`
      : "";
    const model = o.model || "Opus 5.5";
    const effort = o.effort || S.effort;
    const stop = o.running ? `<button class="stopb" data-act="stop-agent" aria-label="Stop" data-tip="${esc(o.stopTip || "Stop")}" data-kbd="Ctrl+.">${ic("stop", 12)}</button>` : "";
    return `<div class="measure cz-wrap" data-share="composer" data-share-slow>${queue}
      <div class="cz" data-k="cz"${o.disabled ? ' aria-disabled="true"' : ""}>
        <textarea class="cz-field" data-k="field" rows="1" placeholder="${esc(o.placeholder)}" aria-label="${esc(o.label || "Message")}"${o.disabled ? " disabled" : ""}></textarea>
        <div class="cz-row">
          <button class="ib" data-act="noop" aria-label="Attach files" data-tip="Attach files or images">${ic("plus")}</button>
          <button class="chip" data-act="pop" data-pop="model" aria-haspopup="menu" aria-expanded="${S.pop === "model"}" aria-label="Model: ${esc(model)}, ${esc(effort)} effort">${V.provider(o.provider || "claude")}<span>${esc(model)}</span><span class="sub">${esc(effort)}</span>${chev()}</button>
          <button class="chip" data-act="pop" data-pop="access" aria-haspopup="menu" aria-expanded="${S.pop === "access"}" aria-label="Access: ${esc(o.access || "Ask first")}">${ic("shield", 14)}<span>${esc(o.access || "Ask first")}</span>${chev()}</button>
          <span class="spacer"></span>
          <button class="ib" data-act="noop" aria-label="Dictate" data-tip="Hold to talk" data-kbd="Ctrl+Space">${ic("mic")}</button>
          ${stop}
          <button class="send" data-act="send" aria-label="${o.running ? "Queue message" : "Send"}" aria-disabled="true" data-tip="${o.running ? "Queue · Ctrl+Enter steers now" : "Send"}" data-kbd="Enter">${ic("arrow-up")}</button>
        </div>
      </div>${o.ctx || ""}${o.note ? `<div class="cz-note">${o.note}</div>` : ""}
    </div>`;
  };

  /* ───────── Records: what you set with your message, where you set it ───────── */
  /* Done when lives here, under the message that set it, and only here (critique 3.1, weakness 1).
   * Each line carries its own action, shown on hover or focus: Re-run a command, Sign off a
   * statement. About this thread only counts them and points back here. */
  function pins(S) {
    const T = MD.thread;
    const crit = MS.criteria(S);
    const act = (c, i) => {
      if (c.kind === "command") return `<button class="pin-act" data-act="noop" data-tip="Run it again now">${ic("restart", 12)}Re-run</button>`;
      return crit[i].s === "pass" ? "" : `<button class="pin-act" data-act="noop" data-tip="Say it's true; a test can prove it later">${ic("signoff", 12)}Sign off</button>`;
    };
    const how = (c, i) => (crit[i].s === "pass" ? `<span class="pin-how">${c.kind === "command" ? `passed ${S.demo.landed ? "10:52" : c.when} · ${c.time}` : "shown by queue-restart.test.ts"}</span>` : "");
    const done = T.criteria.map((c, i) => `<span class="pin-it">${V.glyph(crit[i].s === "pass" ? "pass" : "unverified")}<span>${c.kind === "command" ? `<code>${esc(c.text)}</code> passes` : esc(c.text)}</span>${how(c, i)}${act(c, i)}${i === T.criteria.length - 1 ? `<button class="pin-act icon" data-act="noop" aria-label="Add a criterion" data-tip="Add a criterion">${ic("plus", 12)}</button>` : ""}</span>`).join("");
    const f = T.followup;
    const started = S.demo.follow === "started";
    return item("pins", "pins", `<div class="pin"><span class="pin-l">Done when</span><span class="pin-v">${done}</span></div>
      <div class="pin"><span class="pin-l">Follow-up</span><span class="pin-v"><span class="pin-it">${V.glyph(started ? "run" : "queued")}<span><button class="link-btn" data-act="open" data-id="${f.id}">${esc(f.title)}</button> ${started ? "started at 10:52" : `starts ${esc(f.when)}`}</span></span></span></div>`);
  }

  /* One record per delegation: what was started and how each is doing. Folded by default to one
   * line; the live view is the Agents panel. The second line says who answered their requests. */
  function agentRow(S, id) {
    const a = MD.agents[id];
    const st = MS.agentState(S, id);
    const end = st === "queued" ? "Queued" : st === "stopped" ? "Stopped" : st === "done" ? MS.fmt(MS.agentSecs(S, id)) : `<span data-tick="agentm:${id}">${MS.short(MS.agentSecs(S, id))}</span>`;
    return `<button class="arow" data-k="ar-${id}" data-act="agent" data-id="${id}" data-tip="Open its thread">${V.agentGlyph(S, id)}<span class="ell">${esc(a.title)}</span><span class="who">${esc(a.model)}${a.billing === "API key" ? " · API key" : ""}</span><span class="st">${end}</span>${ic("chevron-right", 14, "go")}</button>`;
  }
  V.agentSummary = (c) => [c.run && `${c.run} working`, c.wait && `${c.wait} waiting`, c.queued && `${c.queued} queued`, c.done && `${c.done} done`, c.stopped && `${c.stopped} stopped`].filter(Boolean).join(" · ");
  function agentsRecord(S, parent) {
    const ids = MD.agentsOf[parent];
    const open = !!S.recOpen[parent];
    const c = MS.counts(S, parent);
    const H = MS.handled(S, parent);
    const ok = H.filter((h) => h.ok).length;
    const tally = [ok && `${ok} allowed`, H.length - ok && `${H.length - ok} denied`].filter(Boolean).join(", ");
    const handled = H.length
      ? `<div class="hl-h">Requests Opus answered</div>${H.map((h) => `<div class="hl">${ic(h.ok ? "check" : "x", 14, h.ok ? "g-pass" : "g-fail")}<span class="ell">${h.ok ? "Allowed" : "Denied"} <code>${esc(h.what)}</code> for ${esc(MD.agents[h.who].title)}${h.why ? `: ${esc(h.why)}` : ""}</span><span class="meta">${h.at}</span></div>`).join("")}`
      : "";
    const trust = H.length ? `Opus answered ${H.length} request${H.length > 1 ? "s" : ""} from them: ${tally}` : "Their requests go to Opus, not to you";
    return item("dlg", "dlg", `<button class="dlg-head" data-act="rec-toggle" data-id="${parent}" aria-expanded="${open}">${ic("chevron-right", 12, "chev")}<span class="dlg-l1"><span>Started ${ids.length} agents</span><span class="sep-dot"></span><span data-k="sum">${V.agentSummary(c)}</span></span><span class="dlg-l2" data-k="tally-${H.length}">${ic("shield-check", 14)}<span>${trust}</span></span></button>
      ${open ? `<div class="dlg-rows" data-k="rows" data-enter="fade">${ids.map((id) => agentRow(S, id)).join("")}${handled}</div>` : ""}`);
  }

  /* ───────── The request card: only ever the thread's own agent (decisions/0006) ───────── */
  V.request = function (S) {
    const R = MD.thread.request;
    const details = S.reqDetails
      ? `<dl class="req-details" data-k="det" data-enter="fade"><dt>Asked by</dt><dd>Opus, this thread's agent. Its sub-agents ask Opus, not you.</dd><dt>Runs in</dt><dd>This thread's worktree, <span class="mono">${esc(R.cwd)}</span></dd><dt>For this thread</dt><dd>${md(R.scope)}</dd><dt>Every time</dt><dd><button class="link-btn" data-act="project-agents">Add it to the project's allowed commands</button></dd></dl>`
      : "";
    return `<div class="req-head">${V.glyph("needs")}${V.provider("claude")}<span><b>${esc(R.agent)}</b> ${esc(R.verb)}</span><span class="meta">just now</span></div>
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
    out.push(pins(S));
    out.push(item("turn1", "t-turn", `<button class="worked" data-act="worklog" aria-expanded="${MS.logOpen(S)}">${ic("chevron-right", 12, "chev")}<span>${T.worked}</span><span class="sep-dot"></span><span>read 9 files, 2 edits, 2 commands</span></button>${MS.logOpen(S) ? wlog(T.worklog) : ""}<div class="prose"><p>${md(T.prose1)}</p><p>${md(T.prose2)}</p></div>`));
    out.push(agentsRecord(S, "queue"));
    if (D.req === "pending") out.push(item("req", "req", V.request(S), "card", ' data-exit="card" role="group" aria-label="Request from Opus"'));
    else if (D.req === "allowed") out.push(item("rec", "rec", `${ic("check", 14)}<span class="ell">Allowed once: <code>${esc(T.request.cmd)}</code></span><span class="meta">10:47</span>`, "fade"));
    else if (D.req === "denied") out.push(item("rec", "rec denied", `${ic("x", 14)}<span class="ell">Denied: <code>${esc(T.request.cmd)}</code></span><span class="meta">10:47</span>`, "fade"));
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
    if (live) out.push(item("live", "live-line", `<span class="glyph">${MI.spinner(14)}</span><span data-k="lt">${live.text}</span><span class="sep-dot"></span><span class="num" data-tick="thread">${MS.threadTime(S)}</span>`, "fade", ' data-exit="fade"'));
    return out.join("");
  }

  /* Other threads: enough to be real when you open them */
  function otherTimeline(S, id) {
    const o = MD.others[id];
    const out = [item("u1", "t-user", `<div class="bubble">${md(o.ask)}</div>`)];
    const worked = (t) => item("turn1", "t-turn", `<button class="worked" data-act="noop" aria-expanded="false">${ic("chevron-right", 12, "chev")}<span>${t}</span></button>${o.reply ? `<div class="prose"><p>${md(o.reply)}</p></div>` : ""}`);
    const ids = MD.agentsOf[id];
    if (o.kind === "fresh") {
      out.push(item("live", "live-line", `<span class="glyph">${MI.spinner(14)}</span><span>${S.freshWorking ? "Working" : "Starting Opus 5.5"}</span>`, "fade"));
    } else if (o.kind === "followup") {
      const started = S.demo.follow === "started";
      out.unshift(item("from", "rec", `${ic("launch", 14)}<span>Follow-up of <button class="link-btn" data-act="open" data-id="queue">Queue entries survive an engine restart</button></span><span class="meta">10:32</span>`));
      out.push(item("live", "live-line", started ? `<span class="glyph">${MI.spinner(14)}</span><span>Working</span>` : `<span class="glyph">${ic("clock", 14, "g-wait")}</span><span>Starts when its parent's checks pass</span>`));
    } else if (o.kind === "review") {
      out.push(worked("Worked for 6m 12s"));
      out.push(item("land", "land", `<div class="land-head">${ic("check-circle", 16, "g-pass")}<span>Ready to review</span><span class="meta">09:41</span></div><div class="land-facts">Done when 1 of 1 met<span class="sep-dot"></span>3 files changed <span class="pos">+52</span> <span class="neg">−9</span></div><div class="land-acts"><button class="btn key" data-act="noop">Review changes</button></div>`, "none"));
    } else if (o.kind === "run") {
      out.push(worked("Working for 9m"));
      if (ids) out.push(agentsRecord(S, id));
      out.push(item("live", "live-line", `<span class="glyph">${MI.spinner(14)}</span><span>Waiting on ${ids ? ids.length : 1} agents</span><span class="sep-dot"></span><span class="num">9m 02s</span>`));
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

  const vw = (S, key, inner) => `<div class="vw conv" data-k="${key}" data-enter="${S.nav ? `${S.nav}-in` : "view"}">${inner}</div>`;

  V.thread = function (S) {
    const id = S.route.id;
    const isQueue = id === "queue";
    const loading = S.states === "loading";
    const error = S.states === "error";
    const running = (isQueue && !S.demo.landed && !loading) || (MD.others[id] && ["fresh", "run"].includes(MD.others[id].kind));
    const visuals = MD.others[id] && MD.others[id].kind === "visuals";
    const timeline = loading ? loadingTimeline() : isQueue ? queueTimeline(S) : visuals ? V.visualsTimeline(S, id) : otherTimeline(S, id);
    const th = MS.find(id).t;
    const who = th.provider === "codex" ? "Codex" : "Opus";
    const banner = error ? `<div class="banner" data-k="banner" role="alert">${ic("x-circle", 16)}<span>Lost the connection to the engine. Reconnecting in <span class="num">3</span> s…</span><button class="btn sm" data-act="noop">Retry now</button></div>` : "";
    const n = MD.agentsOf[id] ? MD.agentsOf[id].length : 0;
    const cz = V.composer(S, {
      queue: isQueue && !S.demo.sent && !loading ? MD.thread.queued : "",
      running,
      placeholder: running ? `Queue a message for ${who}` : `Message ${who}`,
      stopTip: n ? `Stop ${who} and its ${n} agents` : `Stop ${who}`,
      provider: th.provider, model: th.model,
      disabled: error,
      note: error ? `${ic("info", 14)}<span>Sending is paused until the engine is back. Nothing you type is lost.</span>` : "",
    });
    return vw(S, `v-thread-${id}${S.states ? `-${S.states}` : ""}`, `${banner}
      <div class="scroll" data-scroll="main"><div class="measure col" data-flip="col" data-flip-axis="x">${timeline}</div></div>${cz}${V.drawer(S)}`);
  };

  /* ───────── A sub-agent's thread, in the main window (rule 20) ───────── */
  V.agentThread = function (S) {
    const id = S.route.id;
    const a = MD.agents[id];
    const st = MS.agentState(S, id);
    const { t: parent } = MS.find(a.parent);
    const out = [];
    out.push(item("from", "rec from", `${ic("delegate", 14)}<span>Opus started this agent for <button class="link-btn" data-act="back">${esc(parent.title)}</button></span><span class="meta">10:43</span>`));
    const brief = a.brief || `${a.title}. Report what you find to Opus; don't change files outside your task.`;
    out.push(item("brief", "t-user brief", `<div class="from">${V.provider("claude", 12)}<span>Opus</span></div><div class="bubble">${md(brief)}</div>`));
    if (st !== "queued") {
      // The prototype only scripts the logs of agents you are likely to open; the rest show the line alone
      const log = a.log || [];
      const open = log.length && MS.logOpen(S);
      out.push(item("turn1", "t-turn", `<button class="worked" data-act="worklog" aria-expanded="${!!open}">${ic("chevron-right", 12, "chev")}<span>${st === "run" || st === "wait" ? `Working for ${MS.short(MS.agentSecs(S, id))}` : `Worked for ${MS.fmt(MS.agentSecs(S, id))}`}</span></button>${open ? wlog(log) : ""}${a.says && st !== "done" ? `<div class="prose"><p>${md(a.says)}</p></div>` : ""}`));
    }
    // What Opus answered for this agent, where it happened
    for (const h of MS.handled(S, a.parent).filter((x) => x.who === id)) {
      out.push(item(`h-${h.at}`, `rec${h.ok ? "" : " denied"}`, `${ic(h.ok ? "check" : "x", 14)}<span class="ell">Opus ${h.ok ? "allowed" : "denied"} <code>${esc(h.what)}</code>${h.why ? `: ${esc(h.why)}` : ""}</span><span class="meta">${h.at}</span>`, "fade"));
    }
    if (st === "wait") out.push(item("asked", "rec", `${ic("clock", 14, "g-wait")}<span class="ell">Asked Opus to run <code>pnpm vitest run crash-write</code></span><span class="meta">10:49</span>`, "fade"));
    if (st === "done") out.push(item("says", "t-turn", `<div class="prose"><p>${md(a.done || a.says || `${a.now}. Nothing else touches held entries.`)}</p></div>`));
    if (st === "done") out.push(item("fin", "rec", `${ic("check-circle", 14)}<span>Finished in ${MS.fmt(MS.agentSecs(S, id))}. Opus has the result.</span>`, "fade"));
    if (st === "stopped") out.push(item("fin", "rec denied", `${ic("x-circle", 14)}<span>${esc(a.now)}</span><span class="meta">10:45</span>`, "fade"));
    if (st === "run" || st === "wait") out.push(item("live", "live-line", `<span class="glyph">${st === "wait" ? ic("clock", 14, "g-wait") : MI.spinner(14)}</span><span class="ell">${esc(MS.agentNow(S, id))}</span><span class="sep-dot"></span><span class="num" data-tick="agent:${id}">${MS.fmt(MS.agentSecs(S, id))}</span>`, "fade", ' data-exit="fade"'));
    if (st === "queued") out.push(item("live", "live-line", `<span class="glyph">${ic("clock", 14, "g-wait")}</span><span>Queued: Opus runs 4 agents at a time</span>`, "fade"));
    const running = st === "run" || st === "wait" || st === "queued";
    const cz = V.composer(S, {
      running,
      model: a.model, effort: a.effort, provider: a.provider, access: a.access,
      placeholder: running ? "Queue a message for this agent" : "Message this agent",
      label: `Message ${a.title}`,
      stopTip: "Stop this agent",
    });
    return vw(S, `v-agent-${id}`, `<div class="scroll" data-scroll="main"><div class="measure col" data-flip="col" data-flip-axis="x">${out.join("")}</div></div>${cz}${V.drawer(S)}`);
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

  /* ───────── The drawer: Run and Terminal, under the conversation (rule 19) ─────────
   * It opens only from the Run control or the terminal button, says what each tab is, and never
   * takes width from the conversation. Each thread remembers its own; the height is yours. */
  function runBody(S) {
    const st = MS.runState(S);
    const n = st === "starting" ? Math.min(S.runLines, MD.runOutput.length) : st === "idle" ? 0 : MD.runOutput.length;
    const lines = MD.runOutput.slice(0, n).map(([c, h], i) => `<div class="ln${c ? ` ${c}` : ""}" data-k="l${i}" data-enter="line">${h || " "}</div>`).join("");
    const exited = st === "exited" ? '<div class="ln a-red" data-k="exit" data-enter="line">Error: listen EADDRINUSE: address already in use 127.0.0.1:47210</div><div class="ln dim" data-k="exit2" data-enter="line">pnpm dev exited with code 1</div>' : "";
    const idle = st === "idle" ? `<div class="pv-empty" data-k="pv-idle" data-enter="fade"><p>Nothing is running in this checkout.</p><p class="t3">Start <span class="mono">pnpm dev</span> with Run in the toolbar, or press ${MC.kbd("F5")}.</p></div>` : "";
    return `<div class="log">${lines}${exited}</div>${idle}`;
  }
  function termBody(S) {
    const cur = S.term.tabs[S.term.active];
    const t = MD.terminals[cur.shell] || MD.terminals.pwsh;
    // A two-line prompt (Git Bash) is two lines: the hanging indent is only for lines that wrap
    const ps = t.prompt.split("\n");
    const psHead = ps.slice(0, -1).map((p) => `<div class="ln"><span class="ps">${p}</span></div>`).join("");
    const lines = t.lines.map(([k, h], i) => (k === "prompt" ? `${psHead}<div class="ln"><span class="ps">${ps[ps.length - 1]}</span> <span class="cmd">${h}</span>${i === t.lines.length - 1 ? '<span class="cursor"></span>' : ""}</div>` : `<div class="ln">${h || " "}</div>`)).join("");
    return `<div class="log" data-k="tl-${cur.id}">${lines}</div>`;
  }
  V.drawer = function (S) {
    const dr = MS.drawer(S);
    if (!dr.open) return "";
    const st = MS.runState(S);
    const lamp = st === "running" ? '<span class="dot live"></span>' : st === "starting" ? MI.spinner(12) : st === "exited" ? '<span class="dot fail"></span>' : ic("play", 12);
    const tabs = [`<button class="dtab" role="tab" data-k="dt-run" aria-selected="${dr.tab === "run"}" data-act="drawer-tab" data-id="run" data-tip="What pnpm dev prints" data-kbd="F5 runs it"><span class="glyph">${lamp}</span><span>Run</span><span class="meta mono">pnpm dev</span></button>`];
    S.term.tabs.forEach((x, i) => {
      const name = (MD.terminals[x.shell] || { name: (MD.shells.find((s) => s.id === x.shell) || { name: x.shell }).name }).name;
      const close = S.term.tabs.length > 1 ? `<span class="x" data-act="term-close" data-id="t${x.id}" role="button" aria-label="Close ${esc(name)}">${ic("x", 12)}</span>` : "";
      tabs.push(`<button class="dtab" role="tab" data-k="dt-${x.id}" data-enter="pop" aria-selected="${dr.tab === `t${x.id}`}" data-act="drawer-tab" data-id="t${x.id}">${ic("terminal", 14)}<span>Terminal${i ? ` ${i + 1}` : ""}</span><span class="meta">${esc(name)}</span>${close}</button>`);
    });
    const run = dr.tab === "run";
    if (S.route.name === "agent") tabs.shift(); // a sub-agent's drawer is its terminal
    return `<section class="drawer" data-k="drawer" data-enter="drawer" data-exit="drawer" aria-label="Run and Terminal">
      <div class="resize-y" data-resize="drawer" aria-hidden="true"></div>
      <header class="dr-head"><div class="dtabs" role="tablist" aria-label="Run and Terminal">${tabs.join("")}<button class="ib sm" data-act="pop" data-pop="shell" aria-label="New terminal" aria-haspopup="menu" data-tip="New terminal">${ic("plus", 14)}</button></div>
        <span class="spacer"></span>${run && st !== "idle" ? `<button class="ib sm" data-act="noop" aria-label="Clear output" data-tip="Clear output">${ic("clear", 14)}</button>` : ""}<button class="ib sm" data-act="drawer-hide" aria-label="Hide Run and Terminal" data-tip="Hide" data-kbd="Ctrl+J">${ic("chevron-down", 14)}</button></header>
      <div class="dr-body${run ? "" : " term"}" data-scroll="${run ? "run" : "term"}" data-k="db-${dr.tab}" data-enter="fade">${run ? runBody(S) : termBody(S)}</div>
    </section>`;
  };

  /* ───────── The details sheet: one click from the title ───────── */
  V.sheetDetails = function (S) {
    if (S.route.name === "agent") {
      const a = MD.agents[S.route.id];
      const { t } = MS.find(a.parent);
      const row = (l, v) => `<div class="dt-row"><span class="dt-l">${l}</span><span class="dt-v">${v}</span></div>`;
      return `<div class="sheet-head"><span>About this agent</span><span class="meta">a sub-agent</span></div>
        <div class="dt-rows">${row("Started by", `Opus, for ${esc(t.title)}, at 10:43`)}${row("Model", `${V.provider(a.provider)}${a.provider === "codex" ? "Codex" : "Claude"} ${esc(a.model)} · ${esc(a.effort)} effort · ${esc(a.billing)}`)}${row("Works in", a.isolation === "Own worktree" ? `its own worktree, <span class="mono">${esc(a.branch || `${a.id}-worktree`)}</span>` : "its thread's checkout")}${row("Access", "Same as Opus: Ask first. Its requests and questions go to Opus, never to you.")}</div>`;
    }
    const id = S.route.id;
    if (id !== "queue") {
      const n = MD.agentsOf[id] ? MD.agentsOf[id].length : 0;
      return `<div class="sheet-head"><span>About this thread</span></div>
        <div class="dt-sec"><div class="dt-h">Done when</div><p class="dt-none">Nothing pinned. Say what done means, and checks prove it before the thread lands.</p><button class="btn ghost sm" data-act="noop">${ic("plus", 14)}Add a criterion</button></div>
        <div class="dt-sec"><div class="dt-h">Agents</div><p class="dt-none">${n ? `${n} started, all still working.` : "This thread hasn't started any."}</p></div>
        <div class="dt-sec"><div class="dt-h">Follow-up</div><p class="dt-none">None. A follow-up is a thread that starts when this one is done.</p><button class="btn ghost sm" data-act="noop">${ic("plus", 14)}Set up a follow-up</button></div>`;
    }
    const T = MD.thread;
    const crit = MS.criteria(S);
    const met = crit.filter((c) => c.s === "pass").length;
    const landed = S.demo.landed;
    const f = T.followup;
    const started = S.demo.follow === "started";
    const c = MS.counts(S, "queue");
    return `<div class="sheet-head"><span>About this thread</span><span class="meta">started 10:31</span></div>
      <div class="dt-sec"><div class="dt-h">Done when</div>
        <div class="sh-row">${V.glyph(met === 2 ? "pass" : "unverified")}<div class="sh-main"><div class="t">${met} of 2 met</div><div class="d">Under your first message, where you can re-run, sign off or add one.</div></div><div class="acts"><button class="btn sm" data-act="show-pins">Show</button></div></div></div>
      <div class="dt-sec"><div class="dt-h">Agents<span class="meta">${MD.agentsOf.queue.length} started · up to 4 at once</span></div>
        <div class="sh-row">${c.run + c.wait ? V.glyph("run") : V.glyph("pass")}<div class="sh-main"><div class="t">${V.agentSummary(c)}</div><div class="d">They ask Opus, never you. Opus answered ${MS.handled(S, "queue").length} requests from them.</div></div><div class="acts">${S.agentsOpen ? '<button class="btn sm" data-act="show-record">Find in conversation</button>' : '<button class="btn sm" data-act="show-agents">Show agents</button>'}</div></div></div>
      <div class="dt-sec"><div class="dt-h">Follow-up</div>
        <div class="sh-row">${V.glyph(started ? "run" : "queued")}<div class="sh-main"><div class="t">${esc(f.title)}</div><div class="d">Codex ${esc(f.model)} · own worktree · ${started ? "started at 10:52" : `starts ${esc(f.when)}`}</div></div><div class="acts"><button class="btn sm" data-act="open" data-id="docs">Open</button></div></div>
        ${started ? "" : '<div class="dt-foot"><button class="btn ghost sm" data-act="noop">Start now</button><button class="btn ghost sm" data-act="noop">Edit</button><span class="end"><button class="link-btn" data-act="noop">Cancel follow-up</button></span></div>'}</div>`;
  };
})();

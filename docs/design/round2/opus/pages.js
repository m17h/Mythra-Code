/* Views, part 2: Desk, Receipt, Usage, Settings, Project, New project, States appendix. */
(function () {
  const { ic, effort, spinner, mark } = window.MI;
  const D = window.MD;
  const V = window.MV;
  const { esc, kbd, tip, prov, glyph, toolbar } = V;

  const bareTb = (S, left = "") => toolbar(S, { left, right: "" });

  /* ───────── Desk ───────── */
  function deskItems(S) {
    const needs = [];
    if (!S.answers.tests) needs.push({ id: "tests", title: "Write restart recovery tests", what: "approve a command", where: "mythra-code", age: "2m", go: "#/child/tests" });
    if (!S.answers.pricing) needs.push({ id: "pricing", title: "Pricing page copy", what: "question: highlight Pro or Team?", where: "mythra-web · MacBook Pro", age: "6m", go: "#/desk" });
    if (!S.answers.bench) needs.push({ id: "bench", title: "Benchmark tokenizer", what: "paid launch: gpt-6.3 on your OpenAI API key", where: "agent-relay", age: "1m", go: "#/desk" });
    return needs;
  }

  function deskCardBody(it) {
    if (it.id === "tests") {
      return `<p class="req-why">Starts a real engine, kills it mid-send and checks that both held entries come back.</p>
        <code class="cmd">pnpm --filter @mythra/core test queue-restart</code>
        <p class="req-scope">From <b>Write restart recovery tests</b> (Codex gpt-6.3), delegated by Queue entries survive an engine restart · own worktree</p>
        <div class="req-actions"><button class="btn btn-primary" data-act="answer" data-req="tests" data-how="once">Allow once ${kbd("Ctrl ↵")}</button><button class="btn btn-secondary" data-act="answer" data-req="tests" data-how="thread">Allow for this thread</button><button class="btn btn-quiet" data-act="answer" data-req="tests" data-how="deny">Deny</button><a class="btn btn-quiet open" href="#/child/tests">Open thread ${ic("arrow-right", 14)}</a></div>`;
    }
    if (it.id === "pricing") {
      return `<p class="req-why">“The new pricing page can lead with one plan. Pro is what most people buy; Team is where the revenue grows. Which one should the hero highlight?”</p>
        <div class="req-actions"><button class="btn btn-primary" data-act="answer" data-req="pricing" data-how="once">Pro ${kbd("Ctrl ↵")}</button><button class="btn btn-secondary" data-act="answer" data-req="pricing" data-how="thread">Team</button><button class="btn btn-quiet" data-act="noop">Answer in my own words…</button><a class="btn btn-quiet open" href="#/desk">Open thread ${ic("arrow-right", 14)}</a></div>`;
    }
    return `<p class="req-why">Agent wants to start a sub-agent that bills your OpenAI API key, not a subscription.</p>
      <dl class="kv"><dt>Model</dt><dd>gpt-6.3 · high effort</dd><dt>Estimate</dt><dd>about $0.80 to $1.60, from the price list of 1 Dec 2026</dd><dt>Budget left</dt><dd>$10.80 of today's $25 limit</dd><dt>Runs in</dt><dd>its own worktree, read and write</dd></dl>
      <div class="req-actions"><button class="btn btn-primary" data-act="answer" data-req="bench" data-how="once">Approve launch ${kbd("Ctrl ↵")}</button><button class="btn btn-secondary" data-act="answer" data-req="bench" data-how="thread">Approve all from this run</button><button class="btn btn-quiet" data-act="answer" data-req="bench" data-how="deny">Deny</button><a class="btn btn-quiet open" href="#/desk">Open thread ${ic("arrow-right", 14)}</a></div>`;
  }

  function drow(o) {
    return `<button class="drow${o.kid ? " kid" : ""}${o.sel ? " is-selected" : ""}" ${o.go ? `data-go="${o.go}"` : ""} ${o.act ? `data-act="${o.act}"` : ""} ${o.data || ""}>
      <span class="glyph">${o.glyph}</span><span class="title">${esc(o.title)}</span><span class="what">${o.what || ""}</span><span class="where">${o.where || ""}</span><span class="age">${o.age || ""}</span></button>`;
  }

  function desk(S) {
    const needs = deskItems(S);
    if (S.desk.sel >= needs.length) S.desk.sel = Math.max(0, needs.length - 1);
    const needsHtml = needs.length
      ? `<section class="dsec" aria-label="Needs you"><h2 class="dsec-title">Needs you <span class="count">${needs.length}</span></h2>
          ${needs.map((it, i) => (i === S.desk.sel
            ? `<div class="dcard" data-desk="${i}">${drow({ glyph: glyph("needs", 16), title: it.title, what: it.what, where: it.where, age: it.age, sel: true, act: "desk-open", data: `data-i="${i}"` })}<div class="dcard-body">${deskCardBody(it)}</div></div>`
            : drow({ glyph: glyph("needs", 16), title: it.title, what: it.what, where: it.where, age: it.age, act: "desk-sel", data: `data-i="${i}"` }))).join("")}</section>`
      : `<div class="desk-clear">${mark(28).replace('class="mark"', 'class="mark breathe-once"')}<div><b>Nothing needs you.</b>Agents will ask here when they do. Everything else is below.</div></div>`;
    const landed = S.docs !== "checking" && !S.fuCancelled;
    const summary = [needs.length ? `<b>${needs.length} need${needs.length === 1 ? "s" : ""} you</b>` : "Nothing needs you", "1 failed check", "2 to review", landed ? "3 running" : "4 running", S.fuCancelled ? "" : landed ? "1 follow-up landed" : "1 follow-up"].filter(Boolean).join(" · ");
    return {
      tb: bareTb(S),
      page: `<div class="page-in">
        <div class="page-head"><h1 class="h1">Desk</h1><div class="end"><button class="chip sm bordered" data-pop="machines-filter" aria-expanded="false">${ic("monitor", 14)}All machines${ic("chevron-down", 12, "caret")}</button></div></div>
        <p class="lede">${summary}</p>
        ${needsHtml}
        <section class="dsec"><h2 class="dsec-title">Failed checks <span class="count">1</span></h2>
          ${drow({ glyph: glyph("fail", 16), title: "Skill digest mismatch on Windows paths", what: "2 of 214 tests failed in <code>relay/digest.test.ts</code>", where: "agent-relay", age: "14m", go: "#/desk" })}</section>
        <section class="dsec"><h2 class="dsec-title">Ready to review <span class="count">2</span></h2>
          ${drow({ glyph: glyph("review", 16), title: "Prevent duplicate sends on reconnect", what: "2 attempts · A passed every check · B removed a test", where: "mythra-code", age: "9m", go: "#/receipt" })}
          ${drow({ glyph: glyph("review", 16), title: "Tray count includes child requests", what: "checks passed · 3 files changed", where: "mythra-code", age: "1h", go: "#/receipt" })}</section>
        <section class="dsec"><h2 class="dsec-title">Running <span class="count">${landed ? 3 : 4}</span></h2>
          ${drow({ glyph: glyph("run", 16), title: "Queue entries survive an engine restart", what: `Opus 5.5 · waiting on 2 agents`, where: "mythra-code", age: "4m", go: "#/thread" })}
          ${drow({ kid: true, glyph: glyph("run", 14), title: "Audit queue persistence", what: "Sonnet 5.5 · read only", age: "3m", go: "#/child/audit" })}
          ${landed ? "" : drow({ glyph: glyph("run", 16), title: "Update the queue docs", what: "gpt-6.3 · Mythra is running checks", where: "mythra-code", age: "6m", go: "#/launched" })}
          ${drow({ glyph: glyph("run", 16), title: "Hand-off briefing excerpts", what: "gpt-6.3", where: "mythra-code", age: "9m", go: "#/desk" })}</section>
        ${S.fuCancelled ? "" : `<section class="dsec"><h2 class="dsec-title">Follow-ups <span class="count">1</span></h2>
          ${landed
            ? drow({ glyph: glyph("passed", 16), title: "Update the queue docs", what: "Checks passed · woke Queue entries survive an engine restart", where: "mythra-code", age: "now", go: "#/launched" })
            : drow({ glyph: glyph("queued", 16), title: "Update the queue docs", what: "Wakes Queue entries survive an engine restart when its checks pass · checks running", where: "mythra-code", age: "6m", go: "#/launched" })}</section>`}
        <p class="hint"><span>${kbd("J")}${kbd("K")} move</span><span>${kbd("Enter")} open</span><span>${kbd("Ctrl ↵")} primary answer</span><span>${kbd("Ctrl Backspace")} deny</span><span>${kbd("Alt ←")} back to where you were</span></p>
      </div>`,
    };
  }

  /* ───────── Receipt ───────── */
  function resCell(r, att, S) {
    if (!r) return `<span class="na">—</span>`;
    const st = att === "B" ? S.receipt.b : "fresh";
    const g = st === "running" ? spinner(14) : r.s === "pass" ? ic("check-circle", 14, `pos${st === "fresh-anim" ? " tick-draw" : ""}`) : r.s === "fail" ? ic("x-circle", 14, "neg") : ic("circle", 14, "t3");
    const text = st === "running" ? "Running…" : r.t;
    const ghost = st === "stale" && !r.signoff && r.s !== "unverified";
    const anim = st === "fresh-anim" ? " fresh" : "";
    const signoff = r.signoff && !S.receipt.signed ? `<button class="btn btn-secondary btn-sm signoff" data-act="signoff">Sign off</button>` : r.signoff ? `<div class="res-d">Signed off by you · 10:49</div>` : "";
    return `<div class="${ghost ? "ghost" : ""}"><div class="res${anim}">${g}<span>${r.signoff && S.receipt.signed ? "Signed off" : text}</span></div>${st === "running" ? "" : `<div class="res-d${r.flag ? " flag" : ""}">${r.d}</div>`}${signoff}</div>`;
  }

  function receipt(S) {
    const R = D.receipt;
    const sel = S.receipt.sel;
    const a = R.attempts;
    const head = (x) => {
      const isSel = sel === x.label;
      const staleB = x.label === "B" && S.receipt.b === "stale";
      const state = (icon, text, extra = "", t = "") => `<div class="att-state"><span class="why"${t ? ` ${tip(t)}` : ""}>${icon}<span>${text}</span></span>${extra}</div>`;
      const stale = staleB
        ? state(ic("clock", 12), `Stale · ${x.staleWhy}`, `<button class="btn btn-secondary btn-sm" data-act="rerun-b">${ic("refresh", 12)}Re-run checks</button>`, "Checks ran at 10:39. send.ts changed at 10:47, so these results may no longer hold.")
        : x.label === "B" && S.receipt.b === "running" ? state(spinner(12), "Mythra is re-running 4 checks…")
        : x.label === "B" ? state(ic("check", 12, "pos"), "Fresh · re-run at 10:51") : state(ic("check", 12, "pos"), "Fresh · ran on the current files");
      return `<th class="att${isSel ? " is-sel" : ""}" data-act="pick-attempt" data-att="${x.label}" scope="col" aria-selected="${isSel}" tabindex="0"><div class="att-name"><span class="letter">${x.label}</span>${prov(x.provider, 14)}${x.model}</div><div class="att-meta">${x.meta}</div>${stale}</th>`;
    };
    const rows = R.rows.map((r) => `<tr><th scope="row"><div class="rname">${r.name}<small>${r.criterion ? "From Done when" : `<code>${esc(r.cmd)}</code>`}</small></div></th>
      <td>${resCell(r.base, "base", S)}</td><td class="${sel === "A" ? "is-sel" : ""}">${resCell(r.A, "A", S)}</td><td>${resCell(r.B, "B", S)}</td></tr>`).join("");
    const risk = (att) => {
      const f = R.risk[att];
      return f.length ? `<div class="flags">${f.map((x) => `<div class="flagi">${ic("flag", 14)}<div>${x.t}<small>${x.d}</small></div></div>`).join("")}</div>` : `<span class="t3">None found</span>`;
    };
    const filesCell = (att) => {
      const f = R.files[att];
      const add = f.reduce((s, x) => s + x.add, 0);
      const del = f.reduce((s, x) => s + x.del, 0);
      return `${f.length} files <span class="diffstat"><span class="add">+${add}</span> <span class="del">−${del}</span></span>`;
    };
    const files = R.files[sel];
    const diff = sel === "A"
      ? R.diff.map(([k, n, t]) => k === "hunk" ? `<div class="dl hunk"><span></span><span></span><span>${esc(n)}</span></div>` : `<div class="dl ${k}"><span class="ln">${n}</span><span class="sg">${k === "add" ? "+" : k === "del" ? "−" : " "}</span><span>${hl(t)}</span></div>`).join("")
      : `<div class="dl hunk"><span></span><span></span><span>@@ -38,9 +38,14 @@ export async function send(item: QueuedSend) {</span></div><div class="dl add"><span class="ln">39</span><span class="sg">+</span><span>${hl("  const post = debounce(transport.post, 250);")}</span></div><div class="dl del"><span class="ln">39</span><span class="sg">−</span><span>${hl("  await transport.post(item.payload);")}</span></div><div class="dl add"><span class="ln">40</span><span class="sg">+</span><span>${hl("  await post(item.payload);")}</span></div>`;
    const other = sel === "A" ? "B" : "A";
    const actions = S.receipt.kept
      ? `<span class="kept">${ic("check-circle", 16, "tick-draw")}Kept ${sel} · merged into main <code>4f2a91c</code></span>
          <button class="btn btn-quiet" data-act="undo-keep" ${tip("Reverts the merge commit. Available until main moves on.")}>Undo</button>
          <span class="t3 push">${other} is archived with its worktree for 7 days</span>`
      : `<button class="btn btn-primary" data-act="keep">Keep ${sel} ${kbd("Ctrl ↵")}</button>
          <button class="btn btn-quiet" data-act="noop">${ic("pencil", 14)}Request changes</button>
          <button class="btn btn-quiet" data-act="noop">${ic("refresh", 14)}Try another approach</button>
          <button class="btn btn-quiet" data-act="noop">${ic("arrow-right", 14)}Hand off</button>
          <button class="btn btn-danger push" data-act="noop" ${tip("Deletes the worktree after you confirm", "Ctrl Backspace")}>Discard ${sel}</button>`;
    return {
      tb: toolbar(S, { left: `<nav class="crumbs" aria-label="Breadcrumb"><a class="crumb" href="#/project/mc/instructions">mythra-code</a>${ic("chevron-right", 12)}<span class="crumb cur">${R.title}</span></nav><span class="tb-note">${ic("stack", 14)}2 attempts</span>`, right: "" }),
      page: `<div class="rc-in">
        <dl class="rc-facts">
          <dt>Done when</dt><dd><span>${ic("circle", 14, "t3")}${R.criteria[0]}</span><span>${ic("check-circle", 14, "pos")}<code>${R.criteria[1]}</code></span></dd>
          <dt>Base</dt><dd><span><code>main · 82d10ea</code></span><span class="t3">Checks are observations Mythra made on Studio. A full-access agent could have influenced them; both attempts ran with Ask first.</span></dd>
        </dl>
        <table class="mx" aria-label="Evidence by attempt">
          <colgroup><col class="c-name"><col class="c-base"><col class="${sel === "A" ? "is-sel" : ""}"><col class="${sel === "B" ? "is-sel" : ""}"></colgroup>
          <thead><tr><th></th><th scope="col"><div class="att-name">Base</div><div class="att-meta">main before either attempt</div></th>${head(a[0])}${head(a[1])}</tr></thead>
          <tbody>${rows}
            <tr><th scope="row"><div class="rname">Risk<small>found by Mythra in the diff</small></div></th><td><span class="na">—</span></td><td>${risk("A")}</td><td>${risk("B")}</td></tr>
            <tr><th scope="row"><div class="rname">Files</div></th><td><span class="na">—</span></td><td>${filesCell("A")}</td><td>${filesCell("B")}</td></tr>
            <tr class="says"><th scope="row"><div class="rname">Agent says<small>not checked by Mythra</small></div></th><td></td><td>“${R.says.A}”</td><td>“${R.says.B}”</td></tr>
          </tbody></table>
        <section class="files"><div class="files-head"><h2 class="h2">Files in ${sel}</h2><span class="t3">${files.length} files</span></div>
          ${files.map((f, i) => `<button class="file-row${i === 0 ? " is-open" : ""}">${ic("file", 14, "t3")}<code>${f.path}</code><span class="diffstat"><span class="add">+${f.add}</span><span class="del">−${f.del}</span></span></button>`).join("")}
          <div class="diff"><div class="diff-head">${ic("chevron-down", 12)}<code>${files[0].path}</code><span class="end"><button class="btn btn-quiet btn-sm" data-act="noop">Open in editor</button></span></div>${diff}</div>
        </section></div>
        <div class="actbar"><div class="actbar-in"><span class="on">Attempt <span class="letter">${sel}</span><b>${a.find((x) => x.label === sel).model}</b></span>
          ${actions}</div></div>`,
    };
  }

  function hl(t) {
    return esc(t)
      .replace(/\b(const|return|if|try|finally|await|async|export|function)\b/g, '<span class="syn-k">$1</span>')
      .replace(/\b(get|set|delete|post|debounce|ready)\(/g, '<span class="syn-f">$1</span>(');
  }

  /* ───────── Usage ───────── */
  function chart() {
    const days = D.usage.days;
    const W = 560, H = 220, padL = 36, padB = 26, padT = 12;
    const max = 30;
    const x0 = padL, plotW = W - padL - 8, plotH = H - padB - padT;
    const slot = plotW / days.length;
    const bw = 24;
    const y = (v) => padT + plotH - (v / max) * plotH;
    const grid = [0, 10, 20, 30].map((v) => `<line class="grid-l" x1="${x0}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}"/><text class="axis-t" x="${x0 - 8}" y="${y(v) + 4}" text-anchor="end">$${v}</text>`).join("");
    const bars = days.map((d, i) => {
      const cx = x0 + slot * i + slot / 2;
      const top = y(d.v), h = padT + plotH - top;
      const r = Math.min(4, h);
      const path = `M${cx - bw / 2} ${padT + plotH}V${top + r}q0 -${r} ${r} -${r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${padT + plotH}Z`;
      const now = i === days.length - 1;
      return `<rect class="hit" x="${x0 + slot * i}" y="${padT}" width="${slot}" height="${plotH}" data-bar="${i}"/><path class="bar${now ? " now" : ""}" d="${path}"/>
        <text class="axis-t" x="${cx}" y="${H - 8}" text-anchor="middle">${d.d} ${d.n}</text>${now ? `<text class="val-t" x="${cx}" y="${top - 8}" text-anchor="middle">$${d.v.toFixed(2)}</text>` : ""}`;
    }).join("");
    const ref = `<line class="ref" x1="${x0}" x2="${W - 8}" y1="${y(25)}" y2="${y(25)}"/><text class="ref-t" x="${x0 + 6}" y="${y(25) - 6}">Daily limit · $25</text>`;
    return `<div class="chart" data-chart><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Estimated API cost per day, 13 to 19 December. Highest today at $14.20, under the $25 daily limit.">${grid}${ref}${bars}</svg><div class="chart-tip" hidden></div></div>`;
  }

  function usage(S) {
    const U = D.usage;
    const table = S.usageTable
      ? `<table class="tbl"><thead><tr><th>Day</th><th class="r">Estimated cost</th></tr></thead><tbody>${U.days.map((d) => `<tr><td>${d.d} ${d.n} Dec</td><td class="r">$${d.v.toFixed(2)}</td></tr>`).join("")}</tbody></table>`
      : chart();
    return {
      tb: bareTb(S),
      page: `<div class="page-in">
        <div class="page-head"><h1 class="h1">Usage</h1><div class="end"><div class="seg" role="group" aria-label="Period"><button>Today</button><button aria-pressed="true">7 days</button><button>30 days</button><button>This month</button></div></div></div>
        <div class="hero"><div class="hero-fig">$${U.total}</div><p class="hero-sub">Estimated API cost, 13 to 19 December, on Studio and MacBook Pro. Subscription runs are included in their plans and not counted here.</p></div>
        <div class="usage-grid">
          <div>${table}<div class="chart-tools"><button class="btn btn-quiet btn-sm" data-act="usage-table">${S.usageTable ? "Show chart" : "Show as table"}</button><span>Hover a day for its runs</span></div></div>
          <div><h2 class="side-h">Spending limits<span class="end"><button class="btn btn-quiet btn-sm" data-act="noop">Edit</button></span></h2>
            <div class="meter-row"><div class="meter-top"><span>Daily</span><span class="end"><b>$14.20</b> of $25</span></div><div class="meter" role="meter" aria-valuenow="57" aria-valuemin="0" aria-valuemax="100"><i style="width:57%"></i></div><div class="meter-sub">Runs that would pass it wait on the Desk.</div></div>
            <div class="meter-row"><div class="meter-top"><span>Monthly</span><span class="end"><b>$162.70</b> of $400</span></div><div class="meter"><i style="width:41%"></i></div><div class="meter-sub">Resets 1 January.</div></div>
            <div class="meter-row"><div class="meter-top"><span>Per thread</span><span class="end">Off</span></div><div class="meter-sub">Set a cap for any one thread and its sub-agents.</div></div>
          </div>
        </div>
        <section class="subs"><h2 class="side-h">Subscriptions<span class="end meta">As reported by each provider, 10:46</span></h2>
          <div class="sub-row"><div class="sub-name">${prov("claude", 16)}Claude Max<small>Opus 5.5, Sonnet 5.5</small></div>
            <div><div class="meter-top"><span>5-hour window</span><span class="end">38%</span></div><div class="meter"><i style="width:38%"></i></div><div class="meter-sub">Resets at 14:20</div></div>
            <div><div class="meter-top"><span>Week</span><span class="end">61%</span></div><div class="meter"><i style="width:61%"></i></div><div class="meter-sub">Resets Monday</div></div></div>
          <div class="sub-row"><div class="sub-name">${prov("codex", 16)}ChatGPT Pro<small>gpt-6.3 in Codex</small></div>
            <div><div class="meter-top"><span>5-hour window</span><span class="end">12%</span></div><div class="meter"><i style="width:12%"></i></div><div class="meter-sub">Resets at 12:05</div></div>
            <div><div class="meter-top"><span>Week</span><span class="end">22%</span></div><div class="meter"><i style="width:22%"></i></div><div class="meter-sub">Resets Thursday</div></div></div>
        </section>
        <section class="subs"><h2 class="side-h">By model<span class="end"><button class="chip sm bordered" data-act="noop">Group by model${ic("chevron-down", 12, "caret")}</button></span></h2>
          <table class="tbl"><thead><tr><th>Model</th><th>Billed to</th><th class="r">Runs</th><th class="r">Input</th><th class="r">Cached</th><th class="r">Output</th><th class="r">Estimated cost</th></tr></thead>
          <tbody>${U.models.map((m) => `<tr><td><span class="m">${prov(m.provider, 14)}${m.name}</span></td><td class="t2">${m.billing}</td><td class="r">${m.runs}</td><td class="r">${m.input}</td><td class="r">${m.cached}</td><td class="r">${m.output}</td><td class="r">${m.cost || `<span class="incl">included</span>`}</td></tr>`).join("")}</tbody></table>
          <p class="foot-note">Estimates from token counts and the provider price lists of 1 December 2026. They are not invoices.</p></section>
      </div>`,
    };
  }

  /* ───────── Two-pane pages: Settings, Project, Setup ───────── */
  function navRow(href, icon, label, sel, extra = "") {
    return `<div class="row${sel ? " is-selected" : ""}" role="link" tabindex="0" data-go="${href}" data-kbd-nav>${icon}<span class="row-label">${label}</span>${extra}</div>`;
  }
  const field = (label, help, control, top) => `<div class="field${top ? " top" : ""}"><div class="field-l">${label}${help ? `<small>${help}</small>` : ""}</div><div class="field-c">${control}</div></div>`;
  const seg = (opts, on, act, key) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button aria-pressed="${v === on}" ${act ? `data-act="${act}" data-key="${key}" data-val="${v}"` : ""}>${l}</button>`).join("")}</div>`;
  const sw = (on, label, act = "toggle-switch") => `<button class="switch" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-act="${act}"></button>`;
  const select = (label, pop = "") => `<button class="chip bordered" ${pop ? `data-pop="${pop}"` : 'data-act="noop"'} aria-expanded="false">${label}${ic("chevron-down", 12, "caret")}</button>`;

  const SETTINGS = [
    ["general", "gear", "General"], ["appearance", "contrast", "Appearance"], ["providers", "chip", "Providers"], ["relay", "sync", "Agent Relay"],
    ["machines", "monitor", "Machines"], ["voice", "mic", "Voice"], ["keyboard", "keyboard", "Keyboard"],
  ];

  function settings(S, sec) {
    const nav = `<nav class="snav" aria-label="Settings sections"><div class="snav-head"><h1 class="h1">Settings</h1></div>
      ${SETTINGS.map(([id, icon, label]) => navRow(`#/settings/${id}`, ic(icon, 16), label, id === sec)).join("")}</nav>`;
    const body = { general: setGeneral, appearance: setAppearance, providers: setProviders, relay: setRelay, machines: setMachines, voice: setVoice, keyboard: setKeyboard }[sec](S);
    return { tb: bareTb(S), page: `<div class="sp${sec === "appearance" ? " wide" : ""}">${nav}<div class="sc">${body}</div></div>` };
  }

  function setGeneral() {
    return `<div class="sc-head"><div><h2 class="h1">General</h2></div></div>
      ${field("Sidebar order", "Stable keeps rows where they are; urgency lives on the Desk.", seg([["stable", "Stable"], ["recent", "Recent activity"]], "stable"))}
      ${field("Notifications", "When the window isn't focused.", `${sw(true, "Notify")}<span class="t2">Requests, failed checks and finished runs</span>`)}
      ${field("Default new-thread checkout", "", select("New worktree from the default branch"))}
      ${field("Archive threads", "Kept or discarded threads leave the sidebar.", select("After 7 days"))}
      ${field("Start with Windows", "", sw(false, "Start with Windows"))}`;
  }

  function setAppearance(S) {
    const A = S.appearance;
    const mode = A.modeSetting;
    const themes = [["mythra", "Mythra", "Warm grey, the default"], ["stone", "Stone", "Neutral grey"], ["slate", "Slate", "Cool grey"], ["contrast", "Contrast", "Stronger lines and text"]];
    const accents = [["orange", "Orange"], ["amber", "Amber"], ["teal", "Teal"], ["blue", "Blue"], ["violet", "Violet"], ["magenta", "Magenta"], ["graphite", "Graphite"]];
    const resolved = document.documentElement.dataset.mode;
    const tiles = themes.map(([id, name, sub]) => `<button class="tile-btn" data-act="set-app" data-key="theme" data-val="${id}" aria-pressed="${A.theme === id}" ${tip(sub)}>
        <span class="theme-thumb" data-scope data-mode="${resolved}" data-theme="${id}" data-accent="${A.accent}"><span class="tsb"><i class="on"></i><i></i><i></i><i></i></span><span class="tct"><i class="short"></i><i></i><span class="row2"><i class="acc"></i><i></i></span><i class="short"></i></span></span>
        <span class="tile-name">${name}</span></button>`).join("");
    const swatches = accents.map(([id, name]) => `<button class="sw" data-scope data-mode="${resolved}" data-accent="${id}" data-act="set-app" data-key="accent" data-val="${id}" aria-pressed="${A.accent === id}" aria-label="${name}" ${tip(name)}>${A.accent === id ? ic("check", 12) : ""}</button>`).join("");
    const fontMenu = (key, opts) => seg(opts, A[key], "set-app", key);
    return `<div class="sc-head"><div><h2 class="h1">Appearance</h2><p>Every colour comes from a canvas and an accent, as in T3 Code. Changes apply as you make them.</p></div></div>
      <div class="app-grid"><div>
        ${field("Mode", "", seg([["system", "System"], ["light", "Light"], ["dark", "Dark"]], mode, "set-app", "modeSetting"))}
        <div class="field top"><div class="field-l">Theme<small>The tint of every neutral</small></div><div class="field-c col"><div class="tiles">${tiles}</div></div></div>
        <div class="field top"><div class="field-l">Accent<small>Used only for what needs you, focus and the current period</small></div><div class="field-c"><div class="swatches">${swatches}</div></div></div>
        ${field("Interface font", "", fontMenu("uiFont", [["system", `<span class="ff-system">Segoe UI</span>`], ["calibri", `<span class="ff-calibri">Calibri</span>`], ["bahnschrift", `<span class="ff-bahnschrift">Bahnschrift</span>`]]))}
        ${field("Code font", "", fontMenu("codeFont", [["cascadia-mono", `<span class="ff-cmono">Cascadia Mono</span>`], ["cascadia-code", `<span class="ff-ccode">Cascadia Code</span>`], ["consolas", `<span class="ff-consolas">Consolas</span>`]]))}
        ${field("Conversation text", "", fontMenu("textSize", [["13", "13"], ["14", "14"], ["15", "15"], ["16", "16"]]))}
        ${field("Density", "Rows and controls; spacing between ideas stays the same", fontMenu("density", [["compact", "Compact"], ["default", "Default"], ["roomy", "Roomy"]]))}
        ${field("Motion", "", fontMenu("motion", [["system", "System"], ["full", "Full"], ["reduced", "Reduced"]]))}
        <div class="field"><div class="field-l"></div><div class="field-c"><button class="btn btn-quiet btn-sm" data-act="reset-app">Reset to Mythra defaults</button></div></div>
      </div>
      <aside class="preview" aria-label="Preview"><div class="preview-head">${ic("eye", 14)}Preview</div><div class="preview-body">
        <div class="msg-user">Why does the tray count skip child requests?</div>
        <div class="run-head">${prov("claude", 16)}<span>Opus 5.5</span><span class="time">10:41</span></div>
        <div class="prose"><p>The tray reads <code>pendingCount</code> from the parent only. Children report to their own thread.</p></div>
        <div class="req"><div class="req-head">${ic("shield", 16)}<span class="req-title">Opus wants to run a command</span></div><div class="req-body"><code class="cmd">pnpm test tray</code><div class="req-actions"><button class="btn btn-primary btn-sm">Allow once</button><button class="btn btn-quiet btn-sm">Deny</button></div></div></div>
        <div class="composer"><div class="cz-field ph">Ask for changes…</div><div class="cz-row"><span class="chip sm">${prov("claude", 14)}Opus 5.5</span><span class="grow"></span><span class="send">${ic("arrow-up", 14)}</span></div></div>
      </div></aside></div>`;
  }

  function setProviders() {
    return `<div class="sc-head"><div><h2 class="h1">Providers</h2><p>Mythra runs the providers' own command-line tools. It never holds your provider password.</p></div><div class="end"><button class="btn btn-secondary" data-act="noop">${ic("plus", 14)}Add provider</button></div></div>
      <section class="prov-block"><div class="prov-h"><span class="pg">${prov("claude", 20)}</span><div class="grow"><div class="h2">Claude Code</div><small>claude 3.4.2 · <span class="status-ok">${ic("check-circle", 12)}Signed in</span></small></div><button class="ib" data-act="noop" aria-label="More">${ic("more")}</button></div>
        ${field("Billing", "Who pays for runs that use this provider.", `${seg([["sub", "Claude Max subscription"], ["api", "Anthropic API key"]], "sub")}`)}
        ${field("Models", "The default is outlined.", `<div class="models"><span class="tag def">Opus 5.5 <span class="t3">default</span></span><span class="tag">Sonnet 5.5</span><span class="tag">Haiku 5.5</span><span class="tag">Fable 5.2 <span class="t3">API key only</span></span></div>`)}
        ${field("API key for roles set to API key", "Read from your environment. Never shown.", `<span class="status-ok">${ic("check-circle", 12)}<code>ANTHROPIC_API_KEY</code> found</span>`)}
        ${field("Default effort", "", seg([["low", "Low"], ["medium", "Medium"], ["high", "High"]], "high"))}
        ${field("Executable", "", `<code class="t2">C:\\Users\\you\\.local\\bin\\claude.exe</code><button class="btn btn-quiet btn-sm" data-act="noop">Change…</button>`)}
      </section>
      <section class="prov-block"><div class="prov-h"><span class="pg">${prov("codex", 20)}</span><div class="grow"><div class="h2">Codex</div><small>codex 2.1.0 · <span class="status-ok">${ic("check-circle", 12)}Signed in with ChatGPT</span></small></div><button class="ib" data-act="noop" aria-label="More">${ic("more")}</button></div>
        <div class="note">${ic("info", 14)}<span><code>OPENAI_API_KEY</code> is set in your environment, but Codex is signed in with ChatGPT Pro, so its runs bill the subscription. Mythra hides the key from Codex to keep that unambiguous.</span></div>
        ${field("Billing", "", seg([["sub", "ChatGPT Pro subscription"], ["api", "OpenAI API key"]], "sub"))}
        ${field("Models", "", `<div class="models"><span class="tag def">gpt-6.3 <span class="t3">default</span></span><span class="tag">gpt-6.3-mini</span></div>`)}
        ${field("Sandbox", "Codex's own sandbox, on top of Mythra's permission mode.", seg([["ws", "Workspace write"], ["ro", "Read only"], ["off", "Off"]], "ws"))}
      </section>`;
  }

  function setRelay(S) {
    return `<div class="sc-head"><div><h2 class="h1">Agent Relay</h2><p>Relay keeps your global instructions and skills the same on every machine. Mythra shows what it found; it doesn't edit Relay's library.</p></div><div class="end"><button class="btn btn-secondary" data-act="relay-sync">${S.relaySyncing ? spinner(14) : ic("sync", 14)}${S.relaySyncing ? "Syncing…" : "Sync now"}</button></div></div>
      <div class="facts4">
        <div class="fact"><small>Configured</small><b>${ic("check-circle", 14, "pos")}Yes</b><span>~\\.agent-relay</span></div>
        <div class="fact"><small>Helper</small><b>${ic("check-circle", 14, "pos")}agent-relay 1.8.2</b><span>on PATH</span></div>
        <div class="fact"><small>Skills deployed</small><b>14</b><span>to Claude Code and Codex</span></div>
        <div class="fact"><small>Last known sync</small><b>${S.relaySynced ? "Just now" : "Today 09:12"}</b><span>${S.relaySynced ? "from this PC" : "from MacBook Pro"}</span></div>
      </div>
      <div class="group-h">Isolated providers <small>An isolated provider ignores Relay and reads only the project's files.</small></div>
      ${field(`<span class="lbl-ic">${prov("claude", 16)}Claude Code</span>`, "", sw(false, "Isolate Claude Code"))}
      ${field(`<span class="lbl-ic">${prov("codex", 16)}Codex</span>`, "", sw(false, "Isolate Codex"))}
      <div class="group-h">What this agent sees<span class="end">${select(`<span class="tile">mc</span>mythra-code`)}${select(`${prov("claude", 14)}Claude Code`)}</span></div>
      <p class="group-lede">Everything Claude Code will load in mythra-code, in order. Later files win.</p>
      <div class="list">
        <div class="li"><span class="num-i">1</span>${ic("file", 16, "t3")}<div class="grow"><code>~\\.claude\\CLAUDE.md</code><small>Global · from Agent Relay · read natively</small></div><span class="end">1.2 KB</span></div>
        <div class="li"><span class="num-i">2</span>${ic("file", 16, "t3")}<div class="grow"><code>C:\\dev\\mythra-code\\CLAUDE.md</code><small>Project · one line, imports AGENTS.md</small></div><span class="end">18 B</span></div>
        <div class="li"><span class="num-i">3</span>${ic("file", 16, "t3")}<div class="grow"><code>C:\\dev\\mythra-code\\AGENTS.md</code><small>Project · imported by CLAUDE.md</small></div><span class="end">7.9 KB</span></div>
      </div>
      <div class="group-h">Skills <small>15 found, 1 problem</small></div>
      <div class="list">
        <div class="li err">${ic("x-circle", 16, "neg")}<div class="grow"><b>pdf</b> is defined twice<small>Relay library and <code>~\\.claude\\skills\\pdf</code>. Claude Code would load one at random.</small></div><span class="end"><button class="btn btn-secondary btn-sm" data-act="noop">Resolve…</button></span></div>
        <div class="li">${ic("sparkle", 16, "t3")}<div class="grow">agent-relay, dataviz, docx, pptx, xlsx and 8 more<small>From Agent Relay</small></div><span class="end"><button class="btn btn-quiet btn-sm" data-act="noop">Show all</button></span></div>
        <div class="li">${ic("sparkle", 16, "t3")}<div class="grow">mythra-release<small>Project · <code>.claude\\skills\\mythra-release</code></small></div></div>
      </div>`;
  }

  function setMachines() {
    return `<div class="sc-head"><div><h2 class="h1">Machines</h2><p>Each machine runs its own engine. This window can drive any paired machine.</p></div><div class="end"><button class="btn btn-secondary" data-act="noop">${ic("plus", 14)}Pair a machine</button></div></div>
      <div class="list">
        <div class="li">${ic("monitor", 16, "t3")}<div class="grow">Studio <span class="t3">· this PC</span><small>Engine 2.0.0-alpha.0 · 6 threads · worktrees use 6.4 GB of 20 GB</small></div><span class="end">${ic("check-circle", 12, "pos")}Running</span></div>
        <div class="li">${ic("laptop", 16, "t3")}<div class="grow">MacBook Pro<small>Engine 2.0.0-alpha.0 · 2 threads · paired 3 Dec</small></div><span class="end">${ic("check-circle", 12, "pos")}Connected</span></div>
      </div>`;
  }

  function setVoice() {
    return `<div class="sc-head"><div><h2 class="h1">Voice</h2><p>Dictation fills the composer. It never sends on its own.</p></div></div>
      ${field("Microphone", "", select("Studio Display Microphone"))}
      ${field("Shortcut", "Hold to talk, tap to toggle.", `${kbd("Ctrl Shift Space")}<button class="btn btn-quiet btn-sm" data-act="noop">Change…</button>`)}
      ${field("Transcription", "Where audio goes.", seg([["local", "On this PC"], ["provider", "OpenAI API key"]], "local"))}
      ${field("Test", "", `<button class="btn btn-secondary" data-act="noop">${ic("mic", 14)}Say something</button>`)}`;
  }

  function setKeyboard() {
    const rows = [["Command palette", "Ctrl K"], ["New thread / New project", "Ctrl N · Ctrl Shift N"], ["Desk", "Ctrl 1"], ["Previous / next thread", "Alt ↑ · Alt ↓"], ["Previous / next that needs you", "Alt Shift ↑ · Alt Shift ↓"], ["Back / forward", "Alt ← · Alt →"], ["Sidebar / side panel", "Ctrl B · Ctrl \\"], ["Run, restart / stop Run", "F5 · Shift F5"], ["Terminal", "Ctrl `"], ["Steer the running agent", "Ctrl Enter"], ["Stop the agent and its sub-agents", "Ctrl ."], ["Dictate", "Ctrl Shift Space"], ["Open checkout in editor", "Ctrl O"], ["Primary answer / deny (request card)", "Ctrl Enter · Ctrl Backspace"]];
    return `<div class="sc-head"><div><h2 class="h1">Keyboard</h2><p>Esc closes the topmost menu, palette or peek. It never stops anything.</p></div></div>
      <div class="list">${rows.map(([a, k]) => `<div class="li"><div class="grow">${a}</div><span class="end">${k.split(" · ").map((x) => kbd(x)).join(" ")}</span></div>`).join("")}</div>`;
  }

  /* Project page */
  const PROJ_SECTIONS = [["instructions", "book", "Instructions"], ["agents", "agents", "Agents"], ["checks", "checks", "Checks and Run"], ["skills", "sparkle", "Skills"], ["worktrees", "worktree", "Worktrees"], ["general", "sliders", "General"]];

  function project(S, sec) {
    const nav = `<nav class="snav" aria-label="Project sections"><div class="snav-head"><div class="proj-id"><span class="tile">mc</span><h1 class="h1">mythra-code</h1></div><small><code>C:\\dev\\mythra-code</code><br>Studio · trusted</small></div>
      ${PROJ_SECTIONS.map(([id, icon, label]) => navRow(`#/project/mc/${id}`, ic(icon, 16), label, id === sec)).join("")}
      <div class="snav-foot"><button class="btn btn-quiet btn-sm" data-go="#/setup/folder">${ic("refresh", 14)}Run setup again</button></div></nav>`;
    const body = { instructions: projInstructions, agents: projAgents, checks: (s) => checksBody(s, false), skills: projSkills, worktrees: projWorktrees, general: projGeneral }[sec](S);
    return { tb: bareTb(S), page: `<div class="sp">${nav}<div class="sc">${body}</div></div>` };
  }

  function mdLines(src) {
    return src.split("\n").map((l) => {
      let h = esc(l);
      if (/^#/.test(l)) return `<span class="md-h">${h}</span>`;
      h = h.replace(/\*\*(.+?)\*\*/g, '<span class="md-b">**$1**</span>').replace(/`(.+?)`/g, '<span class="md-c">`$1`</span>');
      if (/^- /.test(l)) h = `<span class="md-l">-</span>${h.slice(1)}`;
      return h;
    });
  }

  function projInstructions(S) {
    const file = S.instrFile;
    const lines = mdLines(D.agentsMd);
    const fileRow = (id, name, note, opts = {}) => `<button class="lf${file === id ? " is-open" : ""}" data-act="open-instr" data-file="${id}">${ic("file", 14, "t3")}<code>${name}</code><span class="t3">${note}</span></button>`;
    return `<div class="sc-head"><div><h2 class="h1">Instructions</h2><p>What every agent in this project reads, lowest layer first. Later layers win.</p></div><div class="end"><button class="btn btn-secondary" data-act="noop">${ic("eye", 14)}What each agent sees</button></div></div>
      <div class="layers">
        <div class="layer"><span class="layer-n">Global</span><div class="layer-f">${fileRow("g-claude", "~\\.claude\\CLAUDE.md", "· read only")}${fileRow("g-codex", "~\\.codex\\AGENTS.md", "· read only")}</div><span class="end">${ic("sync", 12)}from Agent Relay</span></div>
        <div class="layer"><span class="layer-n">Project</span><div class="layer-f">${fileRow("agents", "AGENTS.md", "· 7.9 KB, committed")}${fileRow("claude", "CLAUDE.md", "· imports AGENTS.md")}</div><span class="end"><span class="loaders"><span>${prov("claude", 12)}native</span><span>${prov("codex", 12)}native</span></span></span></div>
        <div class="layer"><span class="layer-n">Local</span><div class="layer-f"><span class="lf"><span class="t3">No local file.</span><button class="btn btn-quiet btn-sm" data-act="noop">Create CLAUDE.local.md</button></span></div><span class="end">not committed</span></div>
      </div>
      <div class="sync-row">${sw(true, "Keep CLAUDE.md and AGENTS.md in sync")}<div class="grow">Keep CLAUDE.md and AGENTS.md in sync<small>CLAUDE.md stays a one-line import of AGENTS.md, so Claude Code and Codex read the same rules. Edit AGENTS.md only.</small></div></div>
      <div class="editor"><div class="editor-head">${ic("file", 14, "t3")}<code>AGENTS.md</code><span class="t3">Project</span><span class="end"><span>Saved 10:12</span><button class="btn btn-quiet btn-sm" data-act="noop">Open in editor</button><button class="btn btn-quiet btn-sm" data-act="noop">Draft with Haiku…</button></span></div>
        <div class="editor-body"><div class="gut">${lines.map((_, i) => i + 1).join("\n")}</div><div class="src" contenteditable="true" spellcheck="false">${lines.join("\n")}</div></div></div>`;
  }

  const ROLES = [
    { role: "Main", note: "new threads", p: "claude", m: "Opus 5.5", e: "high", a: "Ask first" },
    { role: "Reviewer", note: "reviews Receipts", p: "claude", m: "Sonnet 5.5", e: "medium", a: "Read only" },
    { role: "Tests", note: "sub-agents that write tests", p: "codex", m: "gpt-6.3", e: "high", a: "Auto-edit" },
    { role: "Docs", note: "docs and copy", p: "codex", m: "gpt-6.3-mini", e: "low", a: "Auto-edit" },
  ];

  function rolesTable() {
    return `<table class="roles"><thead><tr><th>Role</th><th>Provider and model</th><th>Effort</th><th>Permission</th><th></th></tr></thead><tbody>
      ${ROLES.map((r) => `<tr><td class="role">${r.role}<small>${r.note}</small></td><td><button class="chip" data-pop="model" aria-expanded="false">${prov(r.p, 16)}${r.p === "claude" ? "Claude" : "Codex"} ${r.m}${ic("chevron-down", 12, "caret")}</button></td>
        <td><button class="chip" data-pop="effort" aria-expanded="false">${effort(r.e)}${V.cap(r.e)}${ic("chevron-down", 12, "caret")}</button></td>
        <td><button class="chip" data-pop="access" aria-expanded="false">${ic(V.ACCESS[r.a].icon, 16)}${r.a}${ic("chevron-down", 12, "caret")}</button></td>
        <td class="r"><button class="ib xs" data-act="noop" aria-label="More">${ic("more", 14)}</button></td></tr>`).join("")}
      <tr class="add"><td colspan="5"><button class="btn btn-quiet btn-sm" data-act="noop">${ic("plus", 14)}Add a role</button></td></tr></tbody></table>`;
  }

  function projAgents(S) {
    return `<div class="sc-head"><div><h2 class="h1">Agents</h2><p>Which agent does what in mythra-code, and what they may do without asking.</p></div></div>
      <div class="preset">${ic("stack", 16, "t3")}<div class="grow">Preset: <b>Mythra default</b><small>Shared with agent-relay. Changes here apply to both until you detach.</small></div><button class="btn btn-quiet btn-sm" data-act="noop">Detach</button><button class="btn btn-secondary btn-sm" data-act="noop">Save as new preset…</button></div>
      <div class="group-h">Roles</div>${rolesTable()}
      <div class="group-h">Sub-agents</div>
      ${field("Paid launches", "Launching an agent that bills an API key.", seg([["ask", "Ask me"], ["notify", "Allow and tell me"], ["deny", "Never"]], "ask"))}
      ${field("Depth", "How far delegation can nest.", seg([["1", "1"], ["2", "2"], ["3", "3"]], "2"))}
      ${field("At once, per thread", "", select("6 agents"))}
      <div class="group-h">Follow-ups</div>
      ${field("Agents may launch threads", "Top-level threads in this project, with a follow-up the launching agent must keep.", `${sw(true, "Allow launches")}`)}
      ${field("Default follow-up", "When Mythra wakes the launching thread.", seg([["finish", "When it finishes"], ["checks", "When its checks pass"], ["time", "After 30 min"]], "checks"))}
      ${field("Open follow-ups, per thread", "", select("3"))}`;
  }

  function checksBody(S, setup) {
    const rows = [
      { on: true, cmd: "pnpm check", k: "lint, types, boundaries, tests", t: "90 s", by: "package.json" },
      { on: true, cmd: "pnpm typecheck", k: "types only, fast", t: "60 s", by: "package.json" },
      { on: false, cmd: "pnpm test:live", k: "paid, calls real providers", t: "—", by: "package.json" },
    ];
    return `${setup ? "" : `<div class="sc-head"><div><h2 class="h1">Checks and Run</h2><p>Mythra runs approved checks itself after every run, so a Receipt shows what it saw, not what an agent said.</p></div></div>`}
      <div class="group-h">Checks<span class="end"><span class="found-by">${ic("sparkle", 12)}Found in package.json</span></span></div>
      <table class="checks-t"><tbody>${rows.map((r) => `<tr class="${r.on ? "" : "off"}"><td><button class="check" role="checkbox" aria-checked="${r.on}" data-act="toggle-check" aria-label="${r.cmd}">${ic("check", 12)}</button></td><td><code>${r.cmd}</code></td><td class="k">${r.k}</td><td class="r">${r.t}</td></tr>`).join("")}</tbody></table>
      <div class="after-list"><button class="btn btn-quiet btn-sm" data-act="noop">${ic("plus", 14)}Add a check</button></div>
      <div class="group-h">Run<span class="end"><button class="btn btn-quiet btn-sm" data-act="noop">${ic("sparkle", 14)}Find run command</button></span></div>
      ${field("Run command", "The one command behind the Run control.", `<input class="input code grow" value="pnpm dev" aria-label="Run command">`)}
      ${field("Before each run", "", `<input class="input code grow" value="pnpm install --frozen-lockfile" aria-label="Before each run">`)}
      ${field("Before each worktree", "Runs once when Mythra makes a worktree.", `<input class="input code grow" placeholder="pnpm install" aria-label="Before each worktree">`)}
      ${field("Agents may start Run", "They ask first, with a request card.", sw(true, "Agents may start Run"))}`;
  }

  function projSkills() {
    return `<div class="sc-head"><div><h2 class="h1">Skills</h2><p>Skills this project turns on, per provider. Duplicates are errors, because a provider would load one at random.</p></div></div>
      <div class="list">
        <div class="li err">${ic("x-circle", 16, "neg")}<div class="grow"><b>pdf</b> is defined twice<small>Relay library and <code>~\\.claude\\skills\\pdf</code></small></div><span class="end"><button class="btn btn-secondary btn-sm" data-act="noop">Resolve…</button></span></div>
        ${["agent-relay", "dataviz", "docx", "mythra-release", "pptx", "xlsx"].map((s, i) => `<div class="li">${ic("sparkle", 16, "t3")}<div class="grow">${s}<small>${s === "mythra-release" ? "Project" : "Agent Relay"}</small></div><span class="end"><span class="pair">${prov("claude", 12)}${sw(true, `${s} for Claude Code`)}</span><span class="pair">${prov("codex", 12)}${sw(i !== 3, `${s} for Codex`)}</span></span></div>`).join("")}
      </div>`;
  }

  function projWorktrees() {
    return `<div class="sc-head"><div><h2 class="h1">Worktrees</h2><p>Mythra makes one per attempt and removes it when you keep or discard.</p></div><div class="end"><button class="btn btn-secondary" data-act="noop">Clean up 2 finished</button></div></div>
      <div class="list">${[["queue-restart-A", "Queue entries survive an engine restart", "212 MB"], ["queue-restart-tests", "Write restart recovery tests", "198 MB"], ["queue-docs", "Update the queue docs", "196 MB"], ["dedupe-A", "Prevent duplicate sends · A", "205 MB"], ["dedupe-B", "Prevent duplicate sends · B", "207 MB"]].map(([b, t, s]) => `<div class="li">${ic("worktree", 16, "t3")}<div class="grow"><code>${b}</code><small>${t}</small></div><span class="end">${s}</span></div>`).join("")}</div>`;
  }

  function projGeneral() {
    return `<div class="sc-head"><div><h2 class="h1">General</h2></div></div>
      ${field("Name", "", `<input class="input" value="mythra-code" aria-label="Name">`)}
      ${field("Folder", "", `<code class="t2">C:\\dev\\mythra-code</code><button class="btn btn-quiet btn-sm" data-act="noop">Reveal</button>`)}
      ${field("Machine", "", "Studio · this PC")}
      ${field("Trust", "Trusted projects can run checks and Run.", `${sw(true, "Trusted")}<span class="t2">Trusted since 2 Dec</span>`)}
      ${field("Remove project", "Threads and worktrees are archived. Your folder is untouched.", `<button class="btn btn-danger" data-act="noop">Remove mythra-code…</button>`)}`;
  }

  /* New project, guided */
  const STEPS = [["folder", "Folder"], ["instructions", "Instructions"], ["agents", "Agents"], ["checks", "Checks and Run"], ["skills", "Skills"]];

  function setup(S, step) {
    const idx = STEPS.findIndex(([id]) => id === step);
    const nav = `<nav class="snav" aria-label="Setup steps"><div class="snav-head"><h1 class="h1">New project</h1><small>on Studio · this PC</small></div>
      ${STEPS.map(([id, label], i) => navRow(`#/setup/${id}`, `<span class="step">${i < idx ? ic("check", 14) : `<span class="ring"></span>`}</span>`, label, id === step)).join("")}
      <div class="snav-foot">Every step is filled in from what Mythra found. Skip any of them; the project page has the same sections.</div></nav>`;
    const bodies = {
      folder: () => `<div class="sc-head"><div><h2 class="h1">Where is the project?</h2><p>Pick a folder you already have, clone one, or start empty.</p></div></div>
        <div class="choices">
          <button class="choice" aria-pressed="true">${ic("folder", 20)}<b>Open a folder</b><small>A Git repository on this machine</small></button>
          <button class="choice" aria-pressed="false">${ic("download", 20)}<b>Clone from Git</b><small>From a URL into a new folder</small></button>
          <button class="choice" aria-pressed="false">${ic("plus", 20)}<b>Start empty</b><small>A new folder with git init</small></button>
        </div>
        <div class="group-h">Folder</div>
        <div class="path-in"><input class="input code" value="C:\\dev\\relay-site" aria-label="Folder"><button class="btn btn-secondary" data-act="noop">Browse…</button></div>
        <ul class="detect">
          <li>${ic("check", 14)}<span>Git repository on <code>main</code>, clean</span></li>
          <li>${ic("check", 14)}<span>pnpm workspace · TypeScript · Vite</span></li>
          <li>${ic("check", 14)}<span><code>AGENTS.md</code> found · no <code>CLAUDE.md</code> yet</span></li>
          <li>${ic("info", 14, "t3")}<span>No checks configured yet. Mythra found 3 scripts that look like checks.</span></li>
        </ul>
        <div class="group-h">Machine</div>${seg([["studio", "Studio · this PC"], ["mbp", "MacBook Pro"]], "studio")}
        <div class="group-h">Trust</div>
        <div class="sync-row first">${sw(true, "Trust this folder")}<div class="grow">Trust this folder<small>Agents and checks can run commands here, within each agent's permission mode. You can change this later.</small></div></div>`,
      instructions: () => `<div class="sc-head"><div><h2 class="h1">Instructions</h2><p>Mythra found an AGENTS.md. Claude Code reads CLAUDE.md, so it should import it.</p></div></div>
        <div class="layers">
          <div class="layer"><span class="layer-n">Global</span><div class="layer-f"><span class="lf">${ic("file", 14, "t3")}<code>~\\.claude\\CLAUDE.md</code><span class="t3">· from Agent Relay</span></span></div><span class="end">read only</span></div>
          <div class="layer"><span class="layer-n">Project</span><div class="layer-f"><span class="lf">${ic("file", 14, "t3")}<code>AGENTS.md</code><span class="t3">· 3.1 KB, found</span></span><span class="lf">${ic("plus", 14, "t3")}<code>CLAUDE.md</code><span class="t3">· will be created</span></span></div><span class="end"><span class="loaders"><span>${prov("claude", 12)}via import</span><span>${prov("codex", 12)}native</span></span></span></div>
        </div>
        <div class="sync-row">${sw(true, "Create CLAUDE.md that imports AGENTS.md")}<div class="grow">Create CLAUDE.md that imports AGENTS.md<small>One line: <code>@AGENTS.md</code>. Both providers then read the same rules.</small></div></div>
        <div class="note spaced">${ic("sparkle", 14)}<span class="grow">Haiku 5.5 can read this AGENTS.md next to your package.json and README and suggest what's missing, read only. You approve each change.</span><button class="btn btn-quiet btn-sm" data-act="noop">Suggest changes…</button></div>`,
      agents: () => `<div class="sc-head"><div><h2 class="h1">Agents</h2><p>Start from a preset, then change anything. This is the same table as Project › Agents.</p></div></div>
        <div class="preset">${ic("stack", 16, "t3")}<div class="grow">Preset: <b>Mythra default</b><small>From mythra-code: 4 roles, Ask first, follow-ups when checks pass</small></div>${select("Change preset")}</div>
        <div class="group-h">Roles</div>${rolesTable()}
        <div class="group-h">Permission for new threads</div>${seg([["ro", "Read only"], ["ask", "Ask first"], ["auto", "Auto-edit"], ["full", "Full access"]], "ask")}`,
      checks: () => `<div class="sc-head"><div><h2 class="h1">Checks and Run</h2><p>Mythra runs approved checks itself after every run, so a Receipt shows what it saw.</p></div></div>${checksBody(S, true)}`,
      skills: () => `<div class="sc-head"><div><h2 class="h1">Skills</h2><p>Your Agent Relay library has 14 skills. Turn on the ones this project needs.</p></div></div>
        <div class="list">${["agent-relay", "dataviz", "docx", "pptx", "xlsx", "pdf"].map((s, i) => `<div class="li">${ic("sparkle", 16, "t3")}<div class="grow">${s}<small>Agent Relay</small></div><span class="end">${sw(i < 2, s)}</span></div>`).join("")}</div>`,
    };
    const last = idx === STEPS.length - 1;
    const foot = `<div class="setup-foot">${idx > 0 ? `<button class="btn btn-quiet" data-go="#/setup/${STEPS[idx - 1][0]}">Back</button>` : `<button class="btn btn-quiet" data-go="#/desk">Cancel</button>`}
      <span class="push t3">${last ? "relay-site will appear in the sidebar under Studio." : ""}</span>
      ${last ? "" : `<button class="btn btn-quiet" data-go="#/setup/${STEPS[idx + 1][0]}">Skip this step</button>`}
      ${last ? `<button class="btn btn-primary" data-act="finish-setup">Start the first thread ${ic("arrow-right", 14)}</button>` : `<button class="btn btn-primary" data-go="#/setup/${STEPS[idx + 1][0]}">Continue</button>`}</div>`;
    return { tb: bareTb(S), page: `<div class="sp">${nav}<div class="sc">${bodies[step]()}${foot}</div></div>` };
  }

  /* ───────── States appendix: not part of the app ───────── */
  function states(S) {
    const sample = (label, html, cls = "") => `<div class="spec ${cls}"><small>${label}</small>${html}</div>`;
    return `<div class="st-page"><div class="st-in">
      <h1 class="h1">States</h1><p class="lede">Prototype appendix, not an app screen. Hover, focus, selected, disabled, loading, empty, error and stale, drawn with the same tokens.</p>
      <div class="st-grid">
        ${sample("Sidebar rows: rest, hover, selected, focus", `<div class="surface"><div class="row thr"><span class="glyph">${glyph("idle")}</span><span class="row-label">Rest</span><span class="row-meta">2h</span></div><div class="row thr force-hover"><span class="glyph">${glyph("run")}</span><span class="row-label">Hover</span><span class="row-meta">4m</span></div><div class="row thr is-selected"><span class="glyph">${glyph("review")}</span><span class="row-label">Selected</span><span class="dot-needs"></span></div><div class="row thr force-focus"><span class="glyph">${glyph("fail")}</span><span class="row-label">Keyboard focus</span><span class="row-meta">1d</span></div></div>`)}
        ${sample("Buttons: primary, secondary, quiet, danger; hover and focus", `<div class="spec-row"><button class="btn btn-primary">Keep A</button><button class="btn btn-primary force-hover">Hover</button><button class="btn btn-primary force-focus">Focus</button></div><div class="spec-row"><button class="btn btn-secondary">Secondary</button><button class="btn btn-secondary force-hover">Hover</button><button class="btn btn-quiet">Quiet</button><button class="btn btn-quiet force-hover">Hover</button><button class="btn btn-danger">Discard</button></div>`)}
        ${sample("Disabled always says why", `<div class="spec-row"><button class="btn btn-secondary" aria-disabled="true">Archive</button><span class="tip show static">Archive is unavailable while 2 agents run</span></div>`)}
        ${sample("Run control: idle, preparing, running, stopped", `<div class="spec-row"><div class="runctl"><button class="run-main">${ic("play", 12)}Run</button><button class="run-side">${ic("chevron-down", 12)}</button></div><div class="runctl"><button class="run-main">${spinner(12)}Preparing</button><button class="run-side">${ic("stop", 12)}</button></div></div><div class="spec-row"><div class="runctl"><button class="run-main" aria-pressed="true"><span class="dot-live"></span>Running<span class="elapsed">4:12</span></button><button class="run-side">${ic("stop", 12)}</button><button class="run-side">${ic("chevron-down", 12)}</button></div></div><div class="spec-row small">${ic("x-circle", 12, "neg")}<span>Exited 1 at 10:52 · the output pane keeps the last lines</span></div>`)}
        ${sample("Composer while recording", `<div class="composer"><div class="voice"><span class="rec-dot"></span><span>Listening</span><span class="levels">${"<i></i>".repeat(10)}</span><span class="num t3">0:03</span></div><div class="cz-row"><span class="grow"></span><button class="ib" aria-pressed="true">${ic("mic")}</button><button class="send" disabled>${ic("arrow-up")}</button></div></div>`)}
        ${sample("Composer while transcribing, and after an error", `<div class="composer"><div class="voice">${spinner(14)}<span>Transcribing…</span></div></div><div class="note err">${ic("x-circle", 14)}<span>Microphone is in use by another app. Close it, or pick another microphone in Settings › Voice.</span></div>`)}
        ${sample("Loading: skeleton, only for things not yet reported", `<div class="skel"><i></i><i></i><i></i></div>`)}
        ${sample("Empty: Desk with nothing waiting", `<div class="desk-clear">${mark(28)}<div><b>Nothing needs you.</b>Agents will ask here when they do.</div></div>`)}
        ${sample("Empty: a project with no threads", `<div class="surface"><div class="row proj" aria-expanded="true"><span class="tile">rs</span><span class="row-label">relay-site</span><span class="chev">${ic("chevron-down", 12)}</span></div><p class="sb-empty">No threads yet. <button>Start one</button></p></div>`)}
        ${sample("Stale evidence: ghosted with the reason and a re-run", `<div><div class="att-state">${`<span class="why">${ic("clock", 12)}<span>Stale · send.ts changed 2m ago</span></span>`}<button class="btn btn-secondary btn-sm">${ic("refresh", 12)}Re-run checks</button></div><div class="ghost"><div class="res">${ic("check-circle", 14, "pos")}<span>Passed</span></div><div class="res-d">exit 0 · 21 s</div></div></div>`)}
        ${sample("Answered request folds into a record", `<div class="req-done still">${ic("check", 14, "pos")}<span>Allowed once: <code>pnpm test tray</code></span><span class="meta">10:46 · by you</span></div><div class="req-done still">${ic("x", 14)}<span>Denied: <code>rm -rf node_modules</code></span><span class="meta">10:31 · by you</span></div>`)}
        ${sample("A request that can't be answered here fails closed", `<div class="note err">${ic("x-circle", 14)}<span>Codex asked for a permission Mythra doesn't know (<code>network.unrestricted</code>). It was denied. Open the thread to answer the agent.</span></div>`)}
      </div></div></div>`;
  }

  Object.assign(window.MV, { desk, receipt, usage, settings, project, setup, states });
})();

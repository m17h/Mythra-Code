/* Mythra Code 2.0 · round 3.2 · views: Desk, Receipt, Usage. */
(function () {
  "use strict";
  const V = (window.MV = window.MV || {});
  const ic = (n, s, c) => MI.ic(n, s, c);
  const esc = MC.esc;
  const kbd = MC.kbd;
  const chev = () => ic("chevron-down", 12, "chev");
  const md = (t) => V.md(t);

  /* ───────── Inbox: everything waiting on you, across every project ─────────
   * Called "Desk" until round 3.1 (rule 24, decisions/0008 §6). The page says what it is in its
   * subtitle, so nobody has to ask; the sections say why each thing is here. */
  V.desk = function (S) {
    const D = MS.deskItems(S);
    const total = D.needs.length + D.failed.length + D.review.length;
    let sel = S.deskSel;
    const row = (it, i, opts) => {
      const on = i === sel;
      const k = `dk-${it.id}`;
      const flip = ` data-flip="${k}" data-flip-local data-flip-axis="y"`;
      if (on && it.kind === "request") {
        return `<div class="dk req" data-k="${k}" role="option" aria-selected="true" data-act="desk-sel" data-i="${i}" data-exit="row"${flip}>
          ${V.glyph("needs")}<div class="dk-main"><div class="dk-line"><span class="ell"><b>${esc(it.who)}</b> <span class="dk-what">${esc(it.what)}</span></span><span class="meta">${esc(it.age)}</span></div>
          <div class="dk-where">${esc(it.where)}</div>
          <p class="req-why" style="margin:8px 0 0">${md(it.why)}</p>
          ${it.cmd ? `<div class="req-cmd"><span class="pr">$</span><span>${esc(it.cmd)}</span><span class="cwd">in ${esc(it.cwd)}</span></div>` : ""}
          ${it.files ? `<div class="req-files" style="margin-top:8px">${it.files.map((f) => `<span>${esc(f)}</span>`).join("")}</div>` : ""}
          <div class="req-acts">${it.actions}<button class="btn ghost more" data-act="open" data-id="${it.thread}">Open thread ${ic("arrow-right", 14)}</button></div></div></div>`;
      }
      return `<div class="dk" data-k="${k}" role="option" aria-selected="${on}" data-act="desk-sel" data-i="${i}" data-exit="row"${flip}>
        ${V.glyph(it.glyph)}<div class="dk-main"><div class="dk-line"><span class="ell"><b>${esc(it.who)}</b> <span class="dk-what">${esc(it.what)}</span></span><span class="meta">${esc(it.age)}</span></div>
        <div class="dk-where">${esc(it.where)}</div></div>
        <div class="dk-acts">${opts || ""}</div></div>`;
    };
    let i = 0;
    const sec = (title, list, acts) => (list.length ? `<section class="dk-sec" data-k="sec-${title}" data-flip="sec-${title}" data-flip-local data-flip-axis="y"><h2 class="dk-sec-head">${title}<span class="count">${list.length}</span></h2><div class="dk-list" role="listbox" aria-label="${title}">${list.map((it) => row(it, i++, acts(it))).join("")}</div></section>` : "");
    const body = total
      ? sec("Needs you", D.needs, () => "") +
        sec("Failed checks", D.failed, (it) => `<button class="btn sm" data-act="open" data-id="${it.thread}">Open</button><button class="btn ghost sm" data-act="noop">Ask to fix</button>`) +
        sec("Ready to review", D.review, (it) => `<button class="btn sm" data-act="${it.thread === "dedupe" ? "receipt" : "open"}" data-id="${it.thread}">${it.thread === "dedupe" ? "Open receipt" : "Review"}</button>`)
      : `<div class="calm" data-k="calm" data-enter="rise">${ic("inbox", 32)}<h3>Nothing is waiting on you</h3><p>${D.running} threads are working. When one asks you something, finishes, or fails a check, it lands here.</p><button class="btn" data-act="new">${ic("compose", 14)}New thread</button></div>`;
    return `<div class="vw" data-k="v-desk" data-enter="view"><div class="page-scroll" data-scroll="desk"><div class="page" data-flip="page">
      <div class="page-head"><div><h1 class="page-title">Inbox</h1><p class="page-sub">What's waiting on you, from every project: questions and approvals, failed checks, and work that's ready to review.</p></div></div>
      ${body}
      <div class="dk-toggles" data-k="tog" data-flip="dk-tog" data-flip-local data-flip-axis="y"><button class="dk-toggle" data-act="noop">${ic("chevron-right", 12)}Running<span class="count">${D.running}</span></button><button class="dk-toggle" data-act="noop">${ic("chevron-right", 12)}Follow-ups waiting<span class="count">${D.follow}</span></button></div>
      <div class="keys" aria-hidden="true"><span>${kbd("J")}${kbd("K")} move</span><span>${kbd("Enter")} open</span><span>${kbd("Ctrl+Enter")} allow</span><span>${kbd("Ctrl+Backspace")} deny</span></div>
    </div></div></div>`;
  };

  /* ───────── Receipt: the evidence for each attempt, side by side ───────── */
  V.receipt = function (S) {
    const R = MD.receipt;
    const atts = R.attempts;
    const sel = S.rsel;
    const cell = (c, cls = "") => `<div class="rc-cell ${cls}">${c}</div>`;
    const colCls = (a, last) => `${a.label === sel ? "sel " : ""}${!a.fresh && !a.running ? "stale " : ""}${last ? "last" : ""}`;
    const v = (x) => {
      if (!x) return '<span class="t3">—</span>';
      if (x.s === "pass") return `<div class="v">${ic("check-circle", 14, "g-pass")}<span>${esc(x.t)}</span>${x.flag ? ic("flag", 14, "neg") : ""}</div>${x.d ? `<div class="d${x.flag ? " neg" : ""}">${esc(x.d)}</div>` : ""}`;
      if (x.s === "fail") return `<div class="v">${ic("x-circle", 14, "g-fail")}<span>${esc(x.t)}</span></div><div class="d">${esc(x.d)}</div>`;
      if (x.s === "run") return `<div class="v t2">${MI.spinner(14)}<span>Running</span></div>`;
      if (x.s === "wait") return '<div class="v t3"><span>Waiting</span></div>';
      if (x.s === "unverified") return `<div class="v">${ic("circle", 14, "g-wait")}<span>${esc(x.t)}</span></div>${x.signoff ? '<div class="keep" style="margin-top:4px"><button class="btn sm" data-act="noop">' + ic("signoff", 14) + "Sign off</button></div>" : ""}`;
      if (x.s === "none") return `<div class="v t2">${esc(x.t)}</div>`;
      if (x.s === "risk") return x.items.map((t) => `<div class="flag">${ic("flag", 14)}<span>${esc(t)}</span></div>`).join("");
      if (x.s === "files") return `<div class="v">${esc(x.t)}</div><div class="d"><span class="pos">+${x.add}</span> <span class="neg">−${x.del}</span></div>`;
      return "";
    };
    let g = cell('<span class="t3">Attempt</span>', "lbl rc-head");
    g += cell(`<div class="v">Base</div><div class="d">${esc(R.base)}</div>`, "rc-head");
    atts.forEach((a) => {
      const stale = !a.fresh && !a.running;
      g += `<button class="rc-cell rc-head ${colCls(a)}" data-act="attempt" data-id="${a.label}" aria-pressed="${a.label === sel}"><div class="v"><span class="letter">${a.label}</span>${V.provider(a.provider)}<span class="ell">${esc(a.model)}</span></div><div class="d">${a.running ? `${MI.spinner(12)} ` : ""}${esc(a.meta)}</div>${stale ? `<div class="stale-note keep">${esc(a.staleWhy)} <span class="link-btn" data-act="noop">Re-run</span></div>` : ""}</button>`;
    });
    R.rows.forEach((row, ri) => {
      const last = ri === R.rows.length - 1;
      g += cell(`<div>${esc(row.name)}</div>${row.cmd ? `<div class="d ell">${esc(row.cmd)}</div>` : ""}`, `lbl${last ? " last" : ""}`);
      g += cell(v(row.base), last ? "last" : "");
      atts.forEach((a) => {
        g += cell(v(row[a.label]), colCls(a, last));
      });
    });
    const a = atts.find((x) => x.label === sel) || atts[0];
    const files = (R.files[a.label] || R.files.A).map((f, i) => `<button class="file" data-act="noop"${i === 0 ? ' aria-current="true"' : ""}>${ic("file", 14)}<span class="ell">${esc(f.path)}</span><span class="add">+${f.add}</span><span class="del">−${f.del}</span></button>`).join("");
    const diff = R.diff.map(([k, n, t]) => `<div class="dl ${k}"><span class="n">${n}</span><span class="s">${k === "add" ? "+" : k === "del" ? "−" : ""}</span><span>${esc(t)}</span></div>`).join("");
    return `<div class="vw" data-k="v-receipt" data-enter="view"><div class="page-scroll" data-scroll="receipt"><div class="page wide" data-flip="page">
      <div class="page-head"><div><h1 class="page-title">Receipt</h1>
        <div class="rc-meta"><span><span class="lbl">Base</span> ${esc(R.base)}</span><span><span class="lbl">Done when</span> ${esc(R.criteria[0])} · <span class="mono">${esc(R.criteria[1])}</span></span></div></div></div>
      <div class="rc-wrap"><div class="rc-grid" style="--n:${atts.length}">${g}</div></div>
      <section class="rc-sec"><h3>${a.label} says <span class="meta">${esc(a.model)}</span></h3><p class="says">${md(R.says[a.label] || R.says.A)}</p></section>
      <section class="rc-sec"><h3>Changes <span class="meta">2 files · <span class="pos">+41</span> <span class="neg">−8</span></span></h3><div class="files">${files}</div><div class="diff" style="border-radius:0 0 var(--r-md) var(--r-md);margin-top:-1px;box-shadow:inset 0 0 0 1px var(--line-2)">${diff}</div></section>
      <div class="actbar"><button class="btn key" data-act="noop">Keep ${a.label}</button><button class="btn" data-act="noop">Request changes</button><button class="btn" data-act="noop">Try another approach</button><span class="end"><button class="btn ghost neg" data-act="noop">Discard ${a.label}</button><button class="ib" data-act="pop" data-pop="receipt-more" aria-label="More for attempt ${a.label}" aria-haspopup="menu" aria-expanded="${S.pop === "receipt-more"}">${ic("more")}</button></span></div>
    </div></div></div>`;
  };

  /* ───────── Usage ───────── */
  V.usage = function () {
    const U = MD.usage;
    const max = Math.max(...U.days.map((d) => d.v));
    const pct = Math.round((parseFloat(U.total) / U.limit) * 100);
    const bars = U.days.map((d, i) => `<div class="day${i === U.days.length - 1 ? " now" : ""}"><div class="col-bar" data-sub="grow" data-i="${i}" style="height:${Math.max(2, (d.v / max) * 100).toFixed(1)}%" title="$${d.v.toFixed(2)}"></div><div class="lab"><b>$${d.v.toFixed(2)}</b>${i === U.days.length - 1 ? "Today" : `${d.d} ${d.n}`}</div></div>`).join("");
    const rows = U.models.map((m) => `<tr><td><span class="tm">${V.provider(m.provider)}<span>${esc(m.name)}</span><span class="d">${esc(m.billing)}</span></span></td><td>${m.runs}</td><td>${m.input}</td><td>${m.output}</td><td>${m.cached}</td><td class="${m.cost ? "cost" : "inplan"}">${m.cost || "in plan"}</td></tr>`).join("");
    return `<div class="vw" data-k="v-usage" data-enter="view"><div class="page-scroll" data-scroll="usage"><div class="page" data-flip="page">
      <div class="page-head"><div><h1 class="page-title">Usage</h1><p class="page-sub">Every run on this PC, by what it cost and what it used.</p></div>
        <div class="end"><button class="chip" data-act="pop" data-pop="usage-range" aria-haspopup="menu"><span>Last 7 days</span>${chev()}</button></div></div>
      <div class="us-top">
        <div><div class="hero">$${U.total}</div><div class="hero-sub">Spent on API keys</div>
          <div class="limit"><div class="hbar" style="width:120px"><i data-sub="growx" style="width:${pct}%"></i></div><span>${pct}% of your $${U.limit} weekly limit</span></div></div>
        <div class="plans">${U.plans.map((p, i) => `<div class="plan"><span class="tm">${V.provider(p.provider)}<span>${esc(p.name)}</span></span><div class="hbar"><i data-sub="growx" data-i="${i + 1}" style="width:${p.pct}%"></i></div><span class="d">${p.pct}% · ${esc(p.reset)}</span></div>`).join("")}
          <p class="meta" style="text-align:right">Plans count toward their own limits, not your spend.</p></div>
      </div>
      <div class="chart" role="img" aria-label="Spend per day, highest today at $14.20">${bars}</div>
      <div class="group"><h2 class="group-title">By model</h2>
      <table class="tbl"><thead><tr><th>Model</th><th>Runs</th><th>Input</th><th>Output</th><th>Cached</th><th>Cost</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div></div></div>`;
  };
})();

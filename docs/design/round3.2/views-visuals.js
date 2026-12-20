/* Mythra Code 2.0 · round 3.2 · visuals in the conversation (rule 23, decisions/0007 §1).
 * Charts, HTML pages, screenshots and generated images are timeline items: a frame with a title,
 * the preview at conversation width, a caption, and one click to a full-size view that grows out of
 * the frame and shrinks back into it. Charts are drawn by the app from the agent's spec, in the app's
 * own type and colours. HTML runs in a sandboxed frame with no network and no access to the app; it
 * gets the theme as CSS variables. Images can be copied and saved. */
(function () {
  "use strict";
  const V = (window.MV = window.MV || {});
  const ic = (n, s, c) => MI.ic(n, s, c);
  const esc = MC.esc;
  const md = (t) => V.md(t);
  const item = (k, cls, html, enter = "rise", extra = "") =>
    `<div class="${cls}" data-k="${k}" data-flip="tl-${k}" data-flip-local data-flip-axis="y" data-enter="${enter}"${extra}>${html}</div>`;

  const KIND = {
    chart: { icon: "chart", label: "Chart" },
    html: { icon: "code", label: "Page" },
    screenshot: { icon: "camera", label: "Screenshot" },
    image: { icon: "sparkle", label: "Generated image" },
  };
  const hasSource = (v) => v.kind === "chart" || v.kind === "html";
  const isImage = (v) => v.kind === "screenshot" || v.kind === "image";
  /* A chart's shape follows from its rows (chartSvg's geometry), an image's from its pixels */
  const aspect = (v) => (isImage(v) ? v.w / v.h : v.kind === "chart" ? 720 / (48 + v.chart.rows.length * 40 + 32 + 28) : v.aspect);
  V.visualList = (S) => MD.visuals[S.lb ? S.lb.thread : S.route.id] || [];

  /* ───────── The chart: a dumbbell (before → after per item), one hue in two shades ───────── */
  V.chartSvg = function (spec) {
    const W = 680;
    const rowH = 40;
    const top = 48;
    const left = 92;
    const right = 64;
    const bottom = 32;
    const H = top + spec.rows.length * rowH + bottom;
    const PX = 20;
    const PY = 14;
    const max = Math.ceil(Math.max(...spec.rows.map((r) => Math.max(r.before, r.after))) / 100) * 100;
    const x = (v) => left + (v / max) * (W - left - right);
    let g = "";
    for (let t = 0; t <= max; t += 100) {
      g += `<line class="c-grid" x1="${x(t)}" x2="${x(t)}" y1="${top - 6}" y2="${H - bottom + 4}"/>`;
      g += `<text class="c-tick" x="${x(t)}" y="${H - 8}" text-anchor="middle">${t}${t === max ? ` ${esc(spec.unit)}` : ""}</text>`;
    }
    const rows = spec.rows.map((r, i) => {
      const y = top + i * rowH + rowH / 2;
      const pct = Math.round(((r.after - r.before) / r.before) * 100);
      const tip = `${r.label}: ${r.before} ${spec.unit} before, ${r.after} ${spec.unit} after (${pct}%)`;
      return `<g class="c-row" data-tip="${esc(tip)}">
        <rect class="c-hit" x="0" y="${y - rowH / 2}" width="${W}" height="${rowH}"/>
        <text class="c-lab" x="0" y="${y}">${esc(r.label)}</text>
        <line class="c-link" x1="${x(r.after)}" x2="${x(r.before)}" y1="${y}" y2="${y}"/>
        <circle class="c-before" cx="${x(r.before)}" cy="${y}" r="5"/>
        <circle class="c-after" cx="${x(r.after)}" cy="${y}" r="6"/>
        <text class="c-v-after" x="${x(r.after) - 12}" y="${y}" text-anchor="end">${r.after}</text>
        <text class="c-v-before" x="${x(r.before) + 11}" y="${y}">${r.before}</text>
        <text class="c-delta" x="${W}" y="${y}" text-anchor="end">${pct < 0 ? "−" : "+"}${Math.abs(pct)}%</text>
      </g>`;
    }).join("");
    const legend = `<g class="c-legend"><circle class="c-before" cx="6" cy="14" r="5"/><text x="17" y="14">${esc(spec.series[0])}</text><circle class="c-after" cx="80" cy="14" r="6"/><text x="92" y="14">${esc(spec.series[1])}</text><text class="c-note" x="${W}" y="14" text-anchor="end">${esc(spec.note)}</text></g>`;
    return `<svg class="viz" viewBox="${-PX} ${-PY} ${W + 2 * PX} ${H + 2 * PY}" role="img" aria-label="${esc(spec.rows.map((r) => `${r.label} ${r.before} to ${r.after} ${spec.unit}`).join("; "))}">${legend}${g}${rows}</svg>`;
  };

  /* ───────── HTML: a sandboxed frame. No network, no app, no files; scripts only inside it ───────── */
  const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; script-src 'unsafe-inline'";
  let themeCache = { mode: "", css: "" };
  function themeCss() {
    const mode = document.documentElement.dataset.mode;
    if (themeCache.mode === mode && themeCache.css) return themeCache.css;
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    const css = `:root{color-scheme:${mode};--m-font:${v("--font-ui")};--m-mono:${v("--font-mono")};--m-bg:${v("--bg-raised")};--m-raised:${v("--bg-content")};--m-ink:${v("--text-1")};--m-ink-2:${v("--text-2")};--m-ink-3:${v("--text-3")};--m-line:${v("--line-2")};--m-viz:${v("--viz-after")};--m-viz-soft:${v("--viz-before")}}`;
    themeCache = { mode, css };
    return css;
  }
  const srcdoc = (html) => esc(html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${CSP}"><style>${themeCss()}</style>`));
  const frame = (v, cls = "", style = "") => `<iframe class="vis-iframe${cls}"${style ? ` style="${style}"` : ""} sandbox="allow-scripts" referrerpolicy="no-referrer" tabindex="-1" title="${esc(v.title)}" srcdoc="${srcdoc(v.html)}"></iframe>`;

  function media(v) {
    if (v.kind === "chart") return V.chartSvg(v.chart);
    if (v.kind === "html") return frame(v);
    return `<img src="${esc(v.src)}" width="${v.w}" height="${v.h}" alt="${esc(v.title)}" decoding="async" draggable="false">`;
  }

  /* ───────── Inline: the frame in the conversation ───────── */
  function actions(S, v) {
    const copied = S.copied === v.id;
    const b = (act, icon, label, extra = "") => `<button class="ib sm" data-act="${act}" data-id="${v.id}"${extra} aria-label="${label}" data-tip="${label}">${ic(icon, 14)}</button>`;
    const out = [];
    if (hasSource(v)) out.push(b("lb-open", "code", "View source", ' data-tab="source"'));
    if (isImage(v)) {
      out.push(copied ? `<span class="vis-done" data-k="cp" data-enter="pop">${ic("check", 14)}Copied</span>` : b("vis-copy", "copy", "Copy image"));
      out.push(b("vis-save", "download", "Save image"));
    }
    if (!v.blocked) out.push(b("lb-open", "expand", "Open full size"));
    return `<span class="vis-acts">${out.join("")}</span>`;
  }
  V.visual = function (S, v) {
    const k = KIND[v.kind];
    const loading = S.visLoading && v.id === "flow";
    const open = S.lb && S.lb.id === v.id;
    let body;
    if (v.blocked) {
      body = `<div class="vis-media blocked"><div class="vis-block">${ic("block", 20)}<p class="t">Blocked: this page tried to load a script from <span class="mono">${esc(v.blocked)}</span></p>
        <p class="d">Visuals run without network access, so nothing outside the page can load.</p>
        <div class="acts"><button class="btn sm" data-act="lb-open" data-id="${v.id}" data-tab="source">View source</button><button class="btn ghost sm" data-act="noop">Ask Codex to draw it without the CDN</button></div></div></div>`;
    } else if (loading) {
      body = `<div class="vis-media loading" style="aspect-ratio:${aspect(v)}" data-k="ld"><div class="vis-sk"><i></i><i></i><i></i></div><span class="vis-ld">${MI.spinner(14)}Rendering the page…</span></div>`;
    } else {
      body = `<div class="vis-media k-${v.kind}" style="aspect-ratio:${aspect(v)}" data-k="m">${media(v)}<button class="vis-hit" data-act="lb-open" data-id="${v.id}" aria-label="Open ${esc(v.title)} full size"></button></div>`;
    }
    const meta = v.blocked ? `${k.label} · didn't load` : `${k.label} · ${esc(v.meta)}`;
    return `<figure class="vis${v.blocked ? " is-blocked" : ""}" data-vid="${v.id}"${open ? " data-open" : ""}>
      <div class="vis-frame"><div class="vis-head"><span class="vis-kind">${ic(v.blocked ? "block" : k.icon, 14)}</span><span class="vis-title ell" data-tip-overflow>${esc(v.title)}</span><span class="vis-meta">${meta}</span>${loading ? "" : actions(S, v)}</div>${body}</div>
      ${v.caption ? `<figcaption class="vis-cap">${md(v.caption)}</figcaption>` : ""}
    </figure>`;
  };

  /* The thread that shows its work */
  V.visualsTimeline = function (S, id) {
    const T = MD.visualsThread;
    const list = MD.visuals[id];
    const vis = (vid) => item(`v-${vid}`, "t-vis", V.visual(S, list.find((v) => v.id === vid)));
    const prose = (k, t) => item(k, "t-turn", `<div class="prose"><p>${md(t)}</p></div>`);
    const L = T.landing;
    return [
      item("u1", "t-user", `<div class="bubble">${md(T.ask)}</div>`),
      item("turn1", "t-turn", `<button class="worked" data-act="noop" aria-expanded="false">${ic("chevron-right", 12, "chev")}<span>${T.worked}</span><span class="sep-dot"></span><span>${T.did}</span></button><div class="prose"><p>${md(T.prose[0])}</p></div>`),
      vis("js"), prose("p2", T.prose[1]), vis("flow"), prose("p3", T.prose[2]), vis("shot"), vis("art"), prose("p4", T.prose[3]), vis("lh"),
      item("land", "land", `<div class="land-head">${ic("check-circle", 16, "g-pass")}<span>Ready to review</span><span class="meta">10:34</span></div>
        <div class="land-facts">${L.files} files changed <span class="pos">+${L.add}</span> <span class="neg">−${L.del}</span><span class="sep-dot"></span>Checks passed</div>
        <div class="land-acts"><button class="btn key" data-act="noop">Review changes</button><button class="btn ghost" data-act="noop">Show diff</button></div>`, "none"),
    ].join("");
  };

  /* ───────── Source, lightly highlighted ───────── */
  function highlight(v) {
    const text = v.kind === "chart" ? JSON.stringify({ tool: v.tool, kind: "chart", title: v.title, ...v.chart }, null, 2) : v.html;
    return text.split("\n").map((l) => {
      let h = esc(l);
      if (v.kind === "chart") h = h.replace(/(&quot;[^&]*&quot;)(\s*:)/g, '<span class="h-k">$1</span>$2').replace(/:\s(&quot;[^&]*&quot;)/g, ': <span class="h-s">$1</span>').replace(/\b(\d+)\b/g, '<span class="h-n">$1</span>');
      else h = h.replace(/(&lt;\/?)([a-z0-9]+)/g, '$1<span class="h-k">$2</span>').replace(/\s([a-z-]+)=(&quot;[^&]*&quot;)/g, ' <span class="h-a">$1</span>=<span class="h-s">$2</span>');
      return h;
    });
  }

  /* ───────── Full size: the frame grows into the window ───────── */
  /* The stage keeps the visual's own shape, as large as the window allows (never past an image's
   * own pixels), so opening is one smooth zoom out of the frame in the conversation. */
  V.stage = function (v, tab) {
    const availW = innerWidth - 96;
    const availH = innerHeight - 52 - 64 - 40;
    if (tab === "source") return { w: Math.min(availW, 920), h: availH };
    const a = aspect(v);
    const cap = isImage(v) ? v.w : 1080;
    let w = Math.min(availW, cap);
    let h = w / a;
    if (h > availH) { h = availH; w = h * a; }
    return { w: Math.round(w), h: Math.round(h) };
  };
  V.lightbox = function (S) {
    const list = V.visualList(S);
    const i = Math.max(0, list.findIndex((x) => x.id === S.lb.id));
    const v = list[i];
    const k = KIND[v.kind];
    const tab = v.blocked ? "source" : S.lb.tab;
    const st = V.stage(v, tab);
    const seg = hasSource(v)
      ? `<div class="segc lb-seg" role="tablist" aria-label="Show">${[["preview", "Preview"], ["source", "Source"]].map(([id, l]) => `<button role="tab" aria-selected="${tab === id}" aria-checked="${tab === id}" data-act="lb-tab" data-id="${id}"${v.blocked && id === "preview" ? ' disabled data-tip="Blocked: it didn\'t load"' : ""}>${tab === id ? '<span class="thumb" data-share="seg-lb"></span>' : ""}${l}</button>`).join("")}</div>`
      : "";
    const copied = S.copied === v.id;
    const acts = [];
    if (isImage(v)) {
      acts.push(`<button class="btn ghost sm" data-act="vis-copy" data-id="${v.id}">${ic(copied ? "check" : "copy", 14)}${copied ? "Copied" : "Copy"}</button>`);
      acts.push(`<button class="btn ghost sm" data-act="vis-save" data-id="${v.id}">${ic("download", 14)}Save</button>`);
    } else if (tab === "source") {
      acts.push(`<button class="btn ghost sm" data-act="vis-copy" data-id="${v.id}">${ic(copied ? "check" : "copy", 14)}${copied ? "Copied" : "Copy source"}</button>`);
    }
    let body;
    if (tab === "source") {
      const lines = highlight(v);
      body = `<pre class="lb-src" data-scroll="src"><code>${lines.map((l, n) => `<span class="ln"><span class="g">${n + 1}</span><span class="x">${l || " "}</span></span>`).join("")}</code></pre>`;
    } else if (v.kind === "html") {
      /* A page is drawn at the width it was written for, then scaled up, so it fills the stage
       * the same way it fills the frame in the conversation, instead of reflowing into a void. */
      const s = st.w / 720;
      body = frame(v, "", `width:720px;height:${Math.round(720 / aspect(v))}px;transform:scale(${s.toFixed(4)});transform-origin:0 0`);
    } else body = media(v);
    const where = isImage(v) ? `<span class="mono">${esc(v.file)}</span>` : v.kind === "html" ? "Sandboxed: no network, no access to Mythra" : `Drawn by Mythra from Codex's ${esc(v.tool)} spec`;
    return `<div class="lb" data-k="lb" data-vid="${v.id}" data-enter="lb" data-exit="lb" role="dialog" aria-modal="true" aria-label="${esc(v.title)}">
      <div class="lb-scrim" data-act="lb-close"></div>
      <header class="lb-bar"><span class="vis-kind">${ic(v.blocked ? "block" : k.icon, 16)}</span><div class="lb-t"><span class="ell">${esc(v.title)}</span><span class="meta" data-k="m-${v.id}">${k.label} · ${esc(v.meta)}</span></div>${seg}<span class="spacer"></span>${acts.join("")}<span class="lb-sep"></span><button class="btn ghost lb-x" data-act="lb-close">${ic("x")}Close<span class="kbd"><kbd>Esc</kbd></span></button></header>
      <div class="lb-body" data-act="lb-close"><div class="lb-media ${tab === "source" ? "src" : `k-${v.kind}`}" data-k="lbm-${v.id}-${tab}" data-enter="lb-swap" data-exit="lb-swap" style="width:${st.w}px;height:${st.h}px">${body}</div></div>
      <footer class="lb-foot"><p class="lb-cap">${v.caption ? md(v.caption) : ""}<span class="lb-where">${where}</span></p>
        <div class="lb-pager"><button class="ib" data-act="lb-step" data-id="-1" aria-label="Previous visual" data-tip="Previous" data-kbd="←"${i === 0 ? " disabled" : ""}>${ic("chevron-left")}</button><span class="num">${i + 1} of ${list.length}</span><button class="ib" data-act="lb-step" data-id="1" aria-label="Next visual" data-tip="Next" data-kbd="→"${i === list.length - 1 ? " disabled" : ""}>${ic("chevron-right")}</button></div></footer>
    </div>`;
  };

  /* ───────── Motion: grow out of the frame, shrink back into it ───────── */
  const tok = () => MC.tokens();
  const inlineOf = (id) => document.querySelector(`#view .vw:not([data-ghost]) .vis[data-vid="${id}"] .vis-media`);
  /* Where the stage has to start (or end) to sit exactly on the frame in the conversation */
  function fromFrame(media, id) {
    const src = inlineOf(id);
    if (!src || media.classList.contains("src")) return null;
    const a = src.getBoundingClientRect();
    if (a.bottom < 0 || a.top > innerHeight) return null;
    const b = media.getBoundingClientRect();
    return { src, t: `translate(${(a.left + a.width / 2 - (b.left + b.width / 2)).toFixed(1)}px, ${(a.top + a.height / 2 - (b.top + b.height / 2)).toFixed(1)}px) scale(${(a.width / b.width).toFixed(4)})` };
  }
  MC.ENTER.lb = (el) => {
    const T = tok();
    const media = el.querySelector(".lb-media");
    const id = el.getAttribute("data-vid");
    const out = [MC.anim(el.querySelector(".lb-scrim"), [{ opacity: 0 }, { opacity: 1 }], { duration: T.d3, easing: T.out })];
    for (const c of el.querySelectorAll(".lb-bar, .lb-foot")) out.push(MC.anim(c, [{ opacity: 0 }, { opacity: 1 }], { duration: T.d3, easing: T.out, delay: T.d1 }));
    const f = !MC.reduced() && fromFrame(media, id);
    if (f) out.push(MC.anim(media, [{ transform: f.t }, { transform: "none" }], { duration: T.d4 * 1.25, easing: T.glide }));
    else out.push(MC.anim(media, [{ opacity: 0, transform: MC.reduced() ? "none" : "scale(0.97)" }, { opacity: 1, transform: "none" }], { duration: T.d3, easing: T.out }));
    return out;
  };
  MC.EXIT.lb = (el) => {
    const T = tok();
    const media = el.querySelector(".lb-media");
    const f = !MC.reduced() && fromFrame(media, el.getAttribute("data-vid"));
    const out = [MC.anim(el.querySelector(".lb-scrim"), [{ opacity: 1 }, { opacity: 0 }], { duration: T.d3, easing: T.inOut, fill: "forwards" })];
    for (const c of el.querySelectorAll(".lb-bar, .lb-foot")) out.push(MC.anim(c, [{ opacity: 1 }, { opacity: 0 }], { duration: T.exit, easing: "linear", fill: "forwards" }));
    if (f) {
      // The frame stays hidden until the stage has landed on it, so there is only ever one copy
      f.src.style.visibility = "hidden";
      const a = MC.anim(media, [{ transform: "none" }, { transform: f.t }], { duration: T.d4, easing: T.glide, fill: "forwards" });
      if (a) a.finished.then(() => { f.src.style.visibility = ""; }, () => { f.src.style.visibility = ""; });
      else f.src.style.visibility = "";
      out.push(a);
    } else out.push(MC.anim(media, [{ opacity: 1 }, { opacity: 0, transform: MC.reduced() ? "none" : "scale(0.97)" }], { duration: T.exit * 1.4, easing: T.in, fill: "forwards" }));
    return out;
  };
  /* Stepping between visuals, or between Preview and Source: a quick cross-fade in place */
  MC.ENTER["lb-swap"] = (el) => [MC.anim(el, [{ opacity: 0 }, { opacity: 1 }], { duration: tok().d3, easing: tok().out, delay: tok().exit * 0.5 })];
  MC.EXIT["lb-swap"] = (el) => (el.closest("[data-ghost]") ? [] : [MC.anim(el, [{ opacity: 1 }, { opacity: 0 }], { duration: tok().exit, easing: "linear", fill: "forwards" })]);
})();

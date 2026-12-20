/* Mythra Code 2.0 · round 3.2 · core.
 * A keyed DOM morph with motion hooks (enter, exit ghosts, FLIP and shared elements), popover
 * placement and tooltips. Views return HTML strings; this turns each new string into the smallest
 * set of DOM changes, so CSS transitions keep running and every move can be interrupted.
 * Classic script, no modules: index.html opens straight from disk. */
(function () {
  "use strict";
  const root = document.documentElement;
  const C = {};
  window.MC = C;

  C.still = false;   // screenshots: no motion at all
  C.slow = 1;        // demo timers scale with this when motion is recorded slowed down
  C.reduced = () => root.dataset.motion === "reduced";

  C.esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  C.kbd = (combo) => `<span class="kbd">${combo.split("+").map((k) => `<kbd>${C.esc(k)}</kbd>`).join("")}</span>`;
  C.wait = (ms) => new Promise((r) => setTimeout(r, ms * C.slow));
  /* The demo clock. Recording slows animations down (tools/motion.mjs), so the clock slows with them. */
  const T0 = Date.now();
  C.now = () => T0 + (Date.now() - T0) / C.slow;
  C.say = (text) => { const el = document.getElementById("live"); if (el) { el.textContent = ""; setTimeout(() => { el.textContent = text; }, 30); } };

  /* ───────── Motion tokens, read from CSS so there is one source ───────── */
  let T = {};
  C.readTokens = function () {
    const cs = getComputedStyle(root);
    const v = (n) => cs.getPropertyValue(n).trim().replace(/\s+/g, " ");
    const ms = (n) => { const x = v(n); return x.endsWith("ms") ? parseFloat(x) : parseFloat(x) * 1000; };
    T = {
      d1: ms("--dur-1"), d2: ms("--dur-2"), d3: ms("--dur-3"), d4: ms("--dur-4"), d5: ms("--dur-5"),
      exit: ms("--dur-exit"), stagger: ms("--stagger"), line: ms("--stagger-line"), room: ms("--delay-room"),
      out: v("--ease-out"), in: v("--ease-in"), inOut: v("--ease-in-out"),
      glide: v("--ease-glide"), snap: v("--spring-snap"), pop: v("--spring-pop"),
      rise: parseFloat(v("--rise")) || 0, nudge: parseFloat(v("--nudge")) || 0, popFrom: parseFloat(v("--pop-from")) || 1,
    };
    return T;
  };

  function anim(el, frames, o) {
    if (C.still || !el.animate) return null;
    try {
      return el.animate(frames, { duration: o.duration, delay: o.delay || 0, easing: o.easing || "linear", fill: o.fill || "backwards", composite: o.composite || "replace" });
    } catch (e) {
      return el.animate(frames, { duration: o.duration, delay: o.delay || 0, easing: "ease-out", fill: o.fill || "backwards", composite: o.composite || "replace" });
    }
  }
  C.anim = anim;
  const moves = () => !C.reduced();
  const fadeIn = (el, d, delay = 0) => anim(el, [{ opacity: 0 }, { opacity: 1 }], { duration: d, easing: T.out, delay });
  // Leaving fades linearly: it is mostly gone by the time anything moves into its place.
  const fadeOut = (el, d) => anim(el, [{ opacity: 1 }, { opacity: 0 }], { duration: d, easing: "linear", fill: "forwards" });
  // A view that is being replaced clears early (ease-out), so the next one never reads through it.
  const clearOut = (el, d) => anim(el, [{ opacity: 1 }, { opacity: 0 }], { duration: d, easing: T.out, fill: "forwards" });
  const from = (el, transform, d, easing, delay = 0) => moves() && anim(el, [{ transform }, { transform: "none" }], { duration: d, easing, delay });
  const to = (el, transform, d) => moves() && anim(el, [{ transform: "none" }, { transform }], { duration: d, easing: T.in, fill: "forwards" });

  /* What arriving looks like, by name (data-enter). Index i comes from data-i, for staggers;
   * w is how long an arrival waits for room to open (C.play decides). */
  const ENTER = {
    fade: (el, i, w = 0) => [fadeIn(el, T.d2, w)],
    view: (el) => [fadeIn(el, T.d2)],
    /* Shared axis: a sub-agent arrives from the right once its parent has mostly left (push), and the
     * parent comes back from the left (pop). Only one view is ever readable at a time. */
    // A view's own toolbar controls arrive with the view, after the old ones have cleared
    "with-view": (el) => [fadeIn(el, T.d3, T.exit * 0.6)],
    // The back arrow waits until the title travelling into the back button has passed it
    "after-title": (el) => [fadeIn(el, T.d2, T.room)],
    "push-in": (el) => [from(el, "translateX(24px)", T.d4, T.glide, T.exit * 0.6), fadeIn(el, T.d3, T.exit * 0.6)],
    "pop-in": (el) => [from(el, "translateX(-24px)", T.d4, T.glide, T.exit * 0.6), fadeIn(el, T.d3, T.exit * 0.6)],
    /* The drawer rises with the composer: same curve, same distance, so nothing overlaps. */
    drawer: (el) => [moves() ? anim(el, [{ transform: "translateY(100%)" }, { transform: "none" }], { duration: T.d4, easing: T.glide }) : fadeIn(el, T.d2)],
    swap: (el, i, w = 0) => [fadeIn(el, T.d3, w)],
    rise: (el, i, w = 0) => { const d = w + i * T.stagger; return [from(el, `translateY(${T.rise}px)`, T.d3, T.out, d), fadeIn(el, T.d3, d)]; },
    line: (el, i, w = 0) => { const d = w + i * T.line; return [from(el, "translateY(4px)", T.d3, T.out, d), fadeIn(el, T.d3, d)]; },
    pop: (el, i, w = 0) => { const d = w + i * T.stagger; return [from(el, "scale(0.35)", T.d5, T.pop, d), fadeIn(el, T.d1, d)]; },
    menu: (el) => [from(el, `scale(${T.popFrom})`, T.d2, T.out), fadeIn(el, T.d2 * 0.8)],
    sheet: (el) => [from(el, `translateY(-4px) scale(${T.popFrom})`, T.d3, T.out), fadeIn(el, T.d2)],
    layer: (el) => [from(el, `translateY(${T.nudge}px)`, T.d3, T.out), fadeIn(el, T.d2)],
    palette: (el) => [from(el, "translateY(-8px) scale(0.98)", T.d3, T.out), fadeIn(el, T.d2)],
    card: (el, i, w = 0) => {
      el.setAttribute("data-x-fresh", "");
      setTimeout(() => el.removeAttribute("data-x-fresh"), (1600 + w) * C.slow);
      return [from(el, `translateY(${T.nudge}px) scale(0.985)`, T.d4, T.snap, w), fadeIn(el, T.d3, w)];
    },
    land: (el, i, w = 0) => {
      el.setAttribute("data-x-sheen", "");
      return [from(el, `translateY(${T.nudge}px)`, T.d4, T.snap, w), fadeIn(el, T.d3, w)];
    },
    grow: (el, i, w = 0) => [from(el, "scaleY(0)", T.d4 * 1.5, T.glide, w + i * T.stagger), fadeIn(el, T.d1, w + i * T.stagger)],
    growx: (el, i, w = 0) => [from(el, "scaleX(0)", T.d4 * 1.5, T.glide, w + i * T.stagger)],
  };
  /* What leaving looks like (data-exit). Exits are quicker than arrivals and never block input. */
  const EXIT = {
    fade: (el) => [fadeOut(el, T.exit)],
    "with-view": (el) => [clearOut(el, T.exit)],
    "push-out": (el) => [to(el, "translateX(-12px)", T.exit), clearOut(el, T.exit)],
    "pop-out": (el) => [to(el, "translateX(12px)", T.exit), clearOut(el, T.exit)],
    drawer: (el) => [moves() ? anim(el, [{ transform: "none" }, { transform: "translateY(100%)" }], { duration: T.d4, easing: T.glide, fill: "forwards" }) : fadeOut(el, T.exit)],
    menu: (el) => [to(el, `scale(${(1 + T.popFrom) / 2})`, T.exit), fadeOut(el, T.exit)],
    layer: (el) => [to(el, "translateY(6px)", T.exit * 1.4), fadeOut(el, T.exit * 1.4)],
    card: (el) => [to(el, "scale(0.98)", T.exit), fadeOut(el, T.exit)],
    row: (el) => [to(el, "translateX(-16px)", T.d3), fadeOut(el, T.exit)],
    palette: (el) => [to(el, "scale(0.985)", T.exit), fadeOut(el, T.exit)],
  };
  C.ENTER = ENTER;
  C.EXIT = EXIT;
  C.tokens = () => T;

  /* ───────── The morph ───────── */
  const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute("data-k") : null);
  const isGhost = (n) => n.nodeType === 1 && n.hasAttribute("data-ghost");
  const boxes = new WeakMap();

  function syncAttrs(a, b) {
    const ba = b.attributes;
    for (let i = 0; i < ba.length; i++) {
      const { name, value } = ba[i];
      if (a.getAttribute(name) !== value) a.setAttribute(name, value);
    }
    const aa = a.attributes;
    for (let i = aa.length - 1; i >= 0; i--) {
      const name = aa[i].name;
      // style may be owned by placement or a drag; data-x-* is runtime state (a ring, a sheen)
      if (!b.hasAttribute(name) && name !== "style" && !name.startsWith("data-x-")) a.removeAttribute(name);
    }
  }

  function morph(a, b, ctx) {
    if (a.nodeType !== 1) {
      if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
      return;
    }
    if (a.hasAttribute("data-keep")) return;
    syncAttrs(a, b);
    if (a.tagName === "INPUT" && a.type === "range" && document.activeElement !== a) a.value = b.getAttribute("value") || a.value;
    if (a.tagName === "TEXTAREA" || a.tagName === "INPUT") return; // what you typed is yours
    morphKids(a, b, ctx);
  }

  function morphKids(pa, pb, ctx) {
    const olds = [];
    for (let n = pa.firstChild; n; n = n.nextSibling) if (!isGhost(n)) olds.push(n);
    const byKey = new Map();
    const free = [];
    for (const n of olds) {
      const k = keyOf(n);
      if (k === null) free.push(n);
      else byKey.set(k, n);
    }
    let fp = 0;
    const used = new Set();
    const out = [];
    for (let nb = pb.firstChild; nb; ) {
      const next = nb.nextSibling;
      const k = keyOf(nb);
      let m = null;
      if (k !== null) {
        const c = byKey.get(k);
        if (c && c.nodeName === nb.nodeName && !used.has(c)) m = c;
      } else if (fp < free.length && free[fp].nodeName === nb.nodeName) {
        m = free[fp++];
      }
      if (m) {
        used.add(m);
        morph(m, nb, ctx);
        out.push(m);
      } else out.push({ fresh: nb });
      nb = next;
    }
    for (const n of olds) if (!used.has(n)) drop(n, ctx);
    let ref = pa.firstChild;
    for (const item of out) {
      while (ref && isGhost(ref)) ref = ref.nextSibling;
      const node = item.fresh || item;
      if (node === ref) {
        ref = ref.nextSibling;
        continue;
      }
      pa.insertBefore(node, ref);
      if (item.fresh) ctx.entered.push(node);
    }
  }

  function drop(n, ctx) {
    if (n.nodeType === 1 && ctx.animate && n.hasAttribute("data-exit") && EXIT[n.getAttribute("data-exit")]) ghost(n);
    else n.remove();
  }

  /* A leaving element stays where it was, out of the flow, while it fades; the rest closes the gap. */
  function ghost(el) {
    const fx = EXIT[el.getAttribute("data-exit")];
    const pos = getComputedStyle(el).position;
    if (pos !== "absolute" && pos !== "fixed") {
      const b = boxes.get(el) || { top: el.offsetTop, left: el.offsetLeft, w: el.offsetWidth, h: el.offsetHeight };
      Object.assign(el.style, { position: "absolute", top: `${b.top}px`, left: `${b.left}px`, width: `${b.w}px`, height: `${b.h}px`, margin: "0" });
    }
    el.setAttribute("data-ghost", "");
    el.setAttribute("aria-hidden", "true");
    for (const a of ["data-k", "data-flip", "data-share", "id"]) el.removeAttribute(a);
    el.querySelectorAll("[data-share],[data-flip],[id]").forEach((d) => { d.removeAttribute("data-share"); d.removeAttribute("data-flip"); d.removeAttribute("id"); });
    el.style.pointerEvents = "none";
    el.inert = true;
    const list = fx(el).filter(Boolean);
    if (!list.length) return el.remove();
    gone.push(el);
    Promise.all(list.map((a) => a.finished)).then(() => el.remove(), () => el.remove());
  }

  function enter(n, w) {
    if (n.nodeType !== 1) return;
    const list = n.hasAttribute("data-enter") ? [n] : n.querySelectorAll("[data-enter]");
    for (const el of list) {
      const fx = ENTER[el.getAttribute("data-enter")];
      if (fx) fx(el, +(el.getAttribute("data-i") || 0), w);
    }
    // data-sub: parts that also arrive when their container does (a chart's bars)
    for (const el of n.querySelectorAll("[data-sub]")) {
      const fx = ENTER[el.getAttribute("data-sub")];
      if (fx) fx(el, +(el.getAttribute("data-i") || 0), w);
    }
  }

  /* Arrivals and departures of a patch wait for C.play, which knows what else is moving. */
  let fresh = [];
  let gone = [];

  /* Replace host's children with html, as a morph. animate: play enters and exits. */
  C.patch = function (host, html, opts) {
    const ctx = { animate: !!(opts && opts.animate) && !C.still, entered: [] };
    if (ctx.animate) {
      host.querySelectorAll("[data-exit]").forEach((el) => {
        if (!isGhost(el)) boxes.set(el, { top: el.offsetTop, left: el.offsetLeft, w: el.offsetWidth, h: el.offsetHeight });
      });
    }
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    morphKids(host, tpl.content, ctx);
    if (ctx.animate) fresh.push(...ctx.entered);
  };

  /* ───────── FLIP: things that move because something else opened, closed or reflowed ─────────
   * capture() before the change, play() after. Reads every rect first, then writes, so one layout.
   * An interrupted move starts from where it is on screen: rects include running transforms.
   * play() also starts the patch's arrivals. Three rules keep two things from being drawn over
   * each other while they move:
   *   ride  an arrival (or a departure) right after an item that moves travels with that item, so
   *         new content at the end of a scrolling list comes in with the list, as one piece;
   *   room  an arrival in the middle of a list waits --delay-room while the items after it make
   *         room, and draws above them while they finish;
   *   gap   items that close the gap a departure left wait --delay-room for it to fade first.
   * An element inside another moving one only adds its own part of the move. */
  C.capture = function (sel) {
    if (C.still) return null;
    const m = new Map();
    if (sel) document.querySelectorAll(sel).forEach((el) => m.set(el.getAttribute("data-flip"), el.getBoundingClientRect()));
    document.querySelectorAll("[data-share]").forEach((el) => m.set(`share:${el.getAttribute("data-share")}`, el.getBoundingClientRect()));
    return m;
  };
  C.play = function (before, opts) {
    const colY = !!(opts && opts.colY);
    const arrivals = fresh;
    const departures = gone;
    fresh = [];
    gone = [];
    const els = [];
    if (before) {
      document.querySelectorAll("[data-flip]").forEach((el) => {
        const k = el.getAttribute("data-flip");
        if (before.has(k)) els.push([el, before.get(k), false]);
      });
      document.querySelectorAll("[data-share]").forEach((el) => {
        const k = `share:${el.getAttribute("data-share")}`;
        if (before.has(k)) els.push([el, before.get(k), true]);
      });
    }
    for (const [el] of els) if (el._flip) { el._flip.cancel(); el._flip = null; }
    const after = els.map(([el]) => el.getBoundingClientRect());
    // How far each element moved on screen: what its FLIP has to undo
    const moved = new Map();
    if (!C.reduced()) els.forEach(([el, b, share], i) => {
      const a = after[i];
      if (!a.width || !b.width) return;
      const axis = el.getAttribute("data-flip-axis");
      let dx = b.left - a.left;
      let dy = b.top - a.top;
      if (axis === "x" && !colY) dy = 0; // colY: the drawer moved the conversation up or down
      if (axis === "y") dx = 0;
      // data-share-move: a shared element that only travels (a title becoming the back button)
      const scales = share && !el.hasAttribute("data-share-move");
      const sx = scales ? b.width / a.width : 1;
      const sy = scales ? b.height / a.height : 1;
      const scaled = Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !scaled) return;
      // The composer takes a little longer only when it changes size (new thread → thread)
      moved.set(el, { dx, dy, sx, sy, scaled, slow: share && scaled && el.hasAttribute("data-share-slow") });
    });

    // ride, room and gap
    const live = (n) => n && n.nodeType === 1 && !n.hasAttribute("data-ghost");
    const near = (n, dir) => { let s = n[dir]; while (s && !live(s)) s = s[dir]; return s; };
    const dyOf = (n) => (n && moved.has(n) ? moved.get(n).dy : 0);
    const ride = new Map();
    const wait = new Set();
    for (const n of arrivals) {
      if (!n.isConnected || n.nodeType !== 1 || !n.hasAttribute("data-flip")) continue;
      const dp = dyOf(near(n, "previousSibling"));
      if (Math.abs(dp) >= 1) ride.set(n, dp);
      else if (Math.abs(dyOf(near(n, "nextSibling"))) >= 1) wait.add(n);
    }
    for (const g of departures) {
      if (!g.isConnected) continue;
      const dp = dyOf(near(g, "previousSibling"));
      if (Math.abs(dp) >= 1) { ride.set(g, dp); continue; }
      const scope = g.closest("[data-scroll]") || g.parentElement;
      for (const [el, m] of moved) {
        if (m.dy > 0 && scope.contains(el) && g.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) wait.add(el);
      }
    }

    const carrier = (el) => {
      for (let p = el.parentElement; p; p = p.parentElement) if (moved.has(p) || ride.has(p)) return p;
      return null;
    };
    for (const [el, m] of moved) {
      const c = carrier(el);
      const dx = m.dx - (c && moved.has(c) ? moved.get(c).dx : 0);
      const dy = m.dy - (c ? (moved.has(c) ? moved.get(c).dy : ride.get(c)) : 0);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !m.scaled) continue;
      const t = `translate(${dx}px, ${dy}px)${m.scaled ? ` scale(${m.sx}, ${m.sy})` : ""}`;
      el._flip = anim(el, [{ transform: t, transformOrigin: "0 0" }, { transform: "none", transformOrigin: "0 0" }], {
        duration: m.slow ? T.d4 * 1.2 : T.d4,
        easing: T.glide,
        delay: wait.has(el) || (c && wait.has(c)) ? T.room : 0,
      });
    }
    const rideWith = (el, dy) => anim(el, [{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: T.d4, easing: T.glide, composite: "add" });
    for (const n of arrivals) {
      if (!n.isConnected) continue;
      enter(n, wait.has(n) ? T.room : 0);
      if (ride.has(n)) n._flip = rideWith(n, ride.get(n));
    }
    for (const g of departures) if (ride.has(g)) rideWith(g, ride.get(g));
  };

  /* ───────── Popover placement: below the anchor, flipped above when there is no room ───────── */
  C.place = function (pop, anchor) {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const gap = 6;
    const m = 8;
    const align = pop.getAttribute("data-align") || "start";
    let left = align === "end" ? r.right - pw : align === "center" ? r.left + r.width / 2 - pw / 2 : r.left;
    left = Math.max(m, Math.min(left, innerWidth - pw - m));
    let top = r.bottom + gap;
    let oy = "top";
    if (top + ph > innerHeight - m && r.top - gap - ph > m) {
      top = r.top - gap - ph;
      oy = "bottom";
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.transformOrigin = `${align === "end" ? "right" : align === "center" ? "center" : "left"} ${oy}`;
  };

  /* ───────── Tooltips: 450 ms to appear, then instant while you move between controls ───────── */
  let tip = null;
  let tipFor = null;
  let tipTimer = 0;
  let warmUntil = 0;
  function hideTip() {
    clearTimeout(tipTimer);
    if (tip) {
      warmUntil = performance.now() + 600;
      tip.remove();
      tip = null;
    }
    tipFor = null;
  }
  function showTip(t) {
    if (!t.isConnected) return;
    const text = t.getAttribute("data-tip") || (t.querySelector(".title,.ell,.here") || t).textContent.trim();
    if (!text) return;
    const k = t.getAttribute("data-kbd");
    tip = document.createElement("div");
    tip.className = "tip";
    tip.setAttribute("role", "tooltip");
    tip.innerHTML = `<span>${C.esc(text)}</span>${k ? C.kbd(k) : ""}`;
    document.body.appendChild(tip);
    const r = t.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    let top = r.bottom + 6;
    if (top + h > innerHeight - 8) top = r.top - h - 6;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    fadeIn(tip, T.d1);
  }
  document.addEventListener("pointerover", (e) => {
    const t = e.target.closest && e.target.closest("[data-tip],[data-tip-overflow]");
    if (t === tipFor) return;
    hideTip();
    if (!t || e.pointerType === "touch") return;
    if (!t.hasAttribute("data-tip")) {
      const el = t.querySelector(".title,.ell,.here") || t;
      if (el.scrollWidth <= el.clientWidth + 1) return; // only when the text is cut off
    }
    tipFor = t;
    tipTimer = setTimeout(() => showTip(t), performance.now() < warmUntil ? 0 : 450);
  });
  document.addEventListener("pointerdown", hideTip, true);
  document.addEventListener("keydown", hideTip, true);
  document.addEventListener("scroll", hideTip, true);
  C.hideTip = hideTip;
})();

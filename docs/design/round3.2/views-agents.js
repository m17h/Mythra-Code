/* Mythra Code 2.0 · round 3.2 · the Agents panel (rule 21).
 * One place, one purpose: every sub-agent at work, grouped by the thread that started it. A row
 * opens that agent's thread in the main window. It shows no requests: agents ask their thread's
 * agent, never you (rule 17, decisions/0006), so nothing here is ever the accent colour. */
(function () {
  "use strict";
  const V = (window.MV = window.MV || {});
  const ic = (n, s, c) => MI.ic(n, s, c);
  const esc = MC.esc;

  /* Two lines: what it is and how long it has run; then who runs it and what it is doing now. */
  function row(S, id) {
    const a = MD.agents[id];
    const st = MS.agentState(S, id);
    const cur = S.route.name === "agent" && S.route.id === id;
    const time = st === "queued" ? "" : `<span class="t num" data-tick="agentm:${id}">${MS.short(MS.agentSecs(S, id))}</span>`;
    return `<button class="ag-row" data-k="r-${id}" data-flip="ag-${id}" data-flip-local data-flip-axis="y" data-enter="rise" data-exit="fade" data-act="agent" data-id="${id}"${cur ? ' aria-current="page"' : ""} tabindex="${S.agStop === id ? 0 : -1}">
      <span class="l1">${V.agentGlyph(S, id)}<span class="name ell" data-tip-overflow>${esc(a.title)}</span>${time}</span>
      <span class="l2">${V.provider(a.provider, 12)}<span class="model">${esc(a.model)}</span><span class="sep-dot"></span><span class="now ell" data-k="now-${st}" data-tip-overflow>${esc(MS.agentNow(S, id))}</span></span>
    </button>`;
  }
  /* Finished and stopped agents fold into one line per thread; unfolded they take one line each. */
  function finished(S, g) {
    if (!g.finished.length) return "";
    const open = !!S.finOpen[g.t.id];
    const stopped = g.finished.filter((id) => MS.agentState(S, id) === "stopped").length;
    const done = g.finished.length - stopped;
    const label = [done && `${done} done`, stopped && `${stopped} stopped`].filter(Boolean).join(" · ");
    const rows = open
      ? g.finished.map((id) => {
        const a = MD.agents[id];
        const cur = S.route.name === "agent" && S.route.id === id;
        return `<button class="ag-done" tabindex="${S.agStop === id ? 0 : -1}" data-k="f-${id}" data-enter="fade" data-act="agent" data-id="${id}"${cur ? ' aria-current="page"' : ""}>${V.agentGlyph(S, id, 12)}<span class="ell">${esc(a.title)}</span><span class="t num">${MS.agentState(S, id) === "stopped" ? "stopped" : MS.fmt(MS.agentSecs(S, id))}</span></button>`;
      }).join("")
      : "";
    return `<button class="ag-fin" tabindex="-1" data-k="fin" data-flip="agfin-${g.t.id}" data-flip-local data-flip-axis="y" data-act="fin-toggle" data-id="${g.t.id}" aria-expanded="${open}">${ic("chevron-right", 12, "chev")}<span data-k="fl-${label}">${label}</span></button>${rows}`;
  }

  V.agentsPanel = function (S) {
    const groups = S.states === "empty" ? [] : MS.groups(S);
    const r = S.route;
    // The panel's one Tab stop: the agent on screen if it's listed, otherwise the first group
    S.agStop = r.name === "agent" && groups.some((g) => g.active.includes(r.id) || g.finished.includes(r.id)) ? r.id : groups.length ? `g-${groups[0].t.id}` : null;
    const c = { run: 0, wait: 0, queued: 0 };
    for (const g of groups) for (const id of g.active) c[MS.agentState(S, id)]++;
    const sum = [c.run && `${c.run} working`, c.wait && `${c.wait} waiting`, c.queued && `${c.queued} queued`].filter(Boolean).join(" · ");
    const body = groups.length
      ? groups.map((g) => {
        const here = r.name === "thread" && r.id === g.t.id;
        const inside = r.name === "agent" && MD.agents[r.id].parent === g.t.id;
        return `<section class="ag-group" data-k="g-${g.t.id}" data-flip="agg-${g.t.id}" data-flip-local data-flip-axis="y" data-enter="rise" data-exit="fade" aria-label="Agents for ${esc(g.t.title)}">
          <button class="ag-gh" tabindex="${S.agStop === `g-${g.t.id}` ? 0 : -1}" data-act="open" data-id="${g.t.id}"${here ? ' aria-current="page"' : inside ? " data-inside" : ""} data-tip="Open the thread">${V.tile(g.p)}<span class="ell">${esc(g.t.title)}</span></button>
          ${g.active.map((id) => row(S, id)).join("")}${finished(S, g)}
        </section>`;
      }).join("")
      : `<div class="ag-empty" data-k="empty" data-enter="fade"><p>No agents are working.</p><p class="t3">When a thread starts sub-agents, each one shows up here while it works. Click one to open its thread.</p></div>`;
    return `<header class="ag-head"><h2 id="ag-h">Agents</h2>${sum ? `<span class="meta" data-k="sum">${sum}</span>` : ""}</header>
      <div class="ag-body" data-scroll="agents" role="group" aria-labelledby="ag-h" aria-keyshortcuts="ArrowUp ArrowDown Home End">${body}</div>
      <div class="resize" data-resize="agents" aria-hidden="true"></div>`;
  };
})();

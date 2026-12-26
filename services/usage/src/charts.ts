// The dashboard's two kinds of chart, as plain SVG and HTML: columns over time, and bars by name. Every mark
// says its number on hover, and columns have the same numbers as a table underneath.
export interface Count {
  name: string;
  n: number;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const num = (n: number) => n.toLocaleString("en-US");
const short = (n: number) =>
  n < 10_000 ? num(n) : `${(n / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;

/** The top of the scale: the next of 2, 4, 10, 20, 40, 100… so half of it is a whole number. */
export function scaleTop(max: number): number {
  for (let ten = 1; ; ten *= 10) {
    for (const step of [2, 4, 10]) if (max <= step * ten) return step * ten;
  }
}

const [W, H, LEFT, TOP, BOTTOM] = [520, 180, 40, 16, 22];

export interface Columns {
  title: string;
  sub: string;
  unit: [one: string, many: string];
  data: Count[];
  /** What a column is called, in full and under the axis. */
  label: (name: string) => string;
  tick: (name: string) => string;
  /** A tick under every so many columns, counted back from the last. */
  every: number;
}

export function columns(c: Columns): string {
  const top = scaleTop(Math.max(...c.data.map((d) => d.n)));
  const plot = H - TOP - BOTTOM;
  const slot = (W - LEFT) / c.data.length;
  const width = Math.min(24, slot - 2);
  const y = (n: number) => TOP + plot * (1 - n / top);
  const base = y(0);
  const grid = [0, top / 2, top].map(
    (n) =>
      `<line class="${n ? "grid" : "axis"}" x1="${LEFT}" x2="${W}" y1="${y(n)}" y2="${y(n)}"/>` +
      `<text class="tick" x="${LEFT - 8}" y="${y(n) + 4}" text-anchor="end">${short(n)}</text>`,
  );
  const last = c.data.length - 1;
  const say = (d: Count) => `${num(d.n)} ${d.n === 1 ? c.unit[0] : c.unit[1]}`;
  // Narrow columns have no room for a number: the next one can stand in its way.
  const marks = c.data.map((d, i) => {
    const x = LEFT + slot * i;
    const [l, r, t] = [x + (slot - width) / 2, x + (slot + width) / 2, y(d.n)];
    const round = Math.min(4, base - t, width / 2);
    const bar = d.n
      ? `<path class="mark" d="M${l} ${base}V${t + round}Q${l} ${t} ${l + round} ${t}H${r - round}Q${r} ${t} ${r} ${t + round}V${base}Z"/>`
      : "";
    const value =
      i === last && d.n && slot > 30
        ? `<text class="value" x="${Math.min(x + slot / 2, W - 12)}" y="${t - 5}" text-anchor="middle">${short(d.n)}</text>`
        : "";
    const tick =
      (last - i) % c.every === 0
        ? `<text class="tick" x="${i === last ? W : x + slot / 2}" y="${H - 6}" text-anchor="${i === last ? "end" : "middle"}">${esc(c.tick(d.name))}</text>`
        : "";
    return `<g class="slot"><title>${esc(c.label(d.name))}: ${say(d)}</title><rect class="hit" x="${x}" y="${TOP}" width="${slot}" height="${plot}"/>${bar}${value}</g>${tick}`;
  });
  const table = c.data
    .toReversed()
    .map((d) => `<tr><td>${esc(c.label(d.name))}</td><td>${num(d.n)}</td></tr>`);
  return `<section class="card"><h2>${c.title}</h2><p class="sub">${c.sub}</p>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${c.title}">${grid.join("")}${marks.join("")}</svg>
<details><summary>Table</summary><table>${table.join("")}</table></details></section>`;
}

/** Bars by name, each with its number and its share. `note` is a quieter word after the name. */
export function bars(o: {
  title: string;
  sub: string;
  data: (Count & { note?: string; more?: string })[];
}): string {
  const all = o.data.reduce((sum, d) => sum + d.n, 0);
  const max = Math.max(1, ...o.data.map((d) => d.n));
  const rows = o.data.map((d) => {
    const share = `${Math.round((d.n / Math.max(1, all)) * 100)}%`;
    const tip = `${d.name}: ${num(d.n)} (${share})${d.more ? `, ${d.more}` : ""}`;
    return `<li title="${esc(tip)}"><span class="name">${esc(d.name)}${d.note ? ` <i>${esc(d.note)}</i>` : ""}</span>
<span class="track"><span class="fill" style="width:${(d.n / max) * 100}%"></span></span>
<span class="n">${num(d.n)}</span><span class="share">${share}</span></li>`;
  });
  return `<section class="card"><h2>${o.title}</h2><p class="sub">${o.sub}</p>
${rows.length ? `<ul class="bars">${rows.join("")}</ul>` : `<p class="none">Nothing yet.</p>`}</section>`;
}

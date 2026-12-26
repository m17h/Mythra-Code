// The private dashboard (decisions/0023): one page made on the server, with no script and nothing loaded.
import { bars, columns, num } from "./charts.ts";
import type { Range, Stats } from "./db.ts";

const PROVIDERS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  openrouter: "OpenRouter",
};
const date = (d: string, o: Intl.DateTimeFormatOptions) =>
  new Date(d).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
const day = (d: string) => date(d, { month: "short", day: "numeric" });
const fullDay = (d: string) => date(d, { weekday: "short", month: "short", day: "numeric" });
const users: [string, string] = ["user", "users"];

const FREQUENCY = [
  ["1 day", 1, 1],
  ["2–3 days", 2, 3],
  ["4–7 days", 4, 7],
  ["8–14 days", 8, 14],
  ["15–30 days", 15, 30],
] as const;

const tile = (label: string, value: string, note: string) =>
  `<div class="tile"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
const one = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** What the page is about: `readStats` with this. */
export const PAGE_RANGE: Range = { days: 30, weeks: 12, months: 12 };

export function page(s: Stats): string {
  const last30 = "Last 30 days";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Mythra Code usage</title>
<style>${CSS}</style>
</head>
<body><main>
<header><h1>Mythra Code usage</h1>
<p>Through ${date(s.until, { month: "long", day: "numeric", year: "numeric" })}, in UTC. Each install reports a day after it ends, so the newest days still grow.</p></header>
<div class="tiles">
${tile("Daily users", num(s.users.day), day(s.until))}
${tile("Weekly users", num(s.users.week), "Last 7 days")}
${tile("Monthly users", num(s.users.month), last30)}
${tile("Active days per user", one(s.activeDaysPerUser), last30)}
${tile("Turns per active day", one(s.turnsPerActiveDay), `Per user, ${last30.toLowerCase()}`)}
${tile("Installs ever", num(s.users.ever), "Since the first report")}
</div>
<div class="grid two">
${columns({ title: "Users per day", sub: last30, unit: users, data: s.daily.map((d) => ({ name: d.day, n: d.users })), label: fullDay, tick: day, every: 7 })}
${columns({ title: "Turns per day", sub: last30, unit: ["turn", "turns"], data: s.daily.map((d) => ({ name: d.day, n: d.turns })), label: fullDay, tick: day, every: 7 })}
${columns({ title: "Users per week", sub: "Weeks start on Monday; the last one is still going", unit: users, data: s.weekly.map((w) => ({ name: w.week, n: w.users })), label: (d) => `Week of ${day(d)}`, tick: day, every: 3 })}
${columns({ title: "Users per month", sub: "The last one is still going", unit: users, data: s.monthly.map((m) => ({ name: m.month, n: m.users })), label: (m) => date(`${m}-01`, { month: "long", year: "numeric" }), tick: (m) => date(`${m}-01`, { month: "short" }), every: 2 })}
</div>
<div class="grid two">
<div class="stack">
${bars({
  title: "Models",
  sub: `Turns, ${last30.toLowerCase()}`,
  data: s.models.map((m) => ({
    name: m.model,
    note: PROVIDERS[m.provider] ?? m.provider,
    n: m.turns,
    more: `${num(m.users)} ${m.users === 1 ? "user" : "users"}`,
  })),
})}
${bars({
  title: "How often people use it",
  sub: "Users, by days active in the last 30",
  data: s.users.range
    ? FREQUENCY.map(([name, from, to]) => ({
        name,
        n: s.frequency
          .filter((d) => d.days >= from && d.days <= to)
          .reduce((sum, d) => sum + d.users, 0),
      }))
    : [],
})}
</div>
<div class="stack">
${bars({ title: "Versions", sub: "Users, on their latest day", data: s.versions.map((v) => ({ name: v.channel === "beta" ? `${v.version} beta` : v.version, n: v.users })) })}
${bars({ title: "Operating systems", sub: "Users, on their latest day", data: s.systems.map((o) => ({ name: `${o.os === "macos" ? "macOS" : "Windows"} ${o.osVersion}`, n: o.users })) })}
${bars({ title: "Processors", sub: "Users, on their latest day", data: s.processors.map((p) => ({ name: p.arch, n: p.users })) })}
</div>
</div>
</main></body></html>`;
}

const DARK = `color-scheme:dark;--page:#111;--card:#191919;--line:#2c2c2c;--axis:#4a4a4a;--ink:#efefef;--quiet:#9c9c9c;--mark:#338ced;--track:#242424`;
const CSS = `
:root{color-scheme:light;--page:#f6f6f5;--card:#fff;--line:#e8e8e6;--axis:#b9b9b6;--ink:#191919;--quiet:#666;--mark:#257de0;--track:#f0f0ee}
@media (prefers-color-scheme:dark){:root{${DARK}}}
*{box-sizing:border-box;margin:0}
body{background:var(--page);color:var(--ink);font:14px/1.45 "Segoe UI",system-ui,-apple-system,sans-serif}
main{max-width:1120px;margin:0 auto;padding:40px 16px 64px;display:grid;gap:16px}
header{margin-bottom:8px}
h1{font-size:22px;font-weight:600}
h2{font-size:14px;font-weight:600}
header p,.sub,.none{color:var(--quiet)}
.sub{font-size:12px;margin-bottom:12px}
.card,.tiles{background:var(--card);border:1px solid var(--line);border-radius:10px;min-width:0}
.card{padding:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));padding:16px;gap:16px}
.tile{display:grid;gap:2px}
.tile span,.tile small{color:var(--quiet);font-size:12px}
.tile strong{font-size:26px;font-weight:600;line-height:1.2}
.grid{display:grid;gap:16px;align-items:start}
.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.stack{display:grid;gap:16px;min-width:0}
svg{display:block;width:100%;height:auto;overflow:visible}
.grid line,line.grid{stroke:var(--line)}
.grid line.axis{stroke:var(--axis)}
.tick,.value{font-size:11px;fill:var(--quiet);font-variant-numeric:tabular-nums}
.value{fill:var(--ink);font-weight:600}
.mark,.fill{fill:var(--mark);background:var(--mark)}
.hit{fill:transparent}
.slot:hover .hit{fill:var(--track)}
details{margin-top:8px;color:var(--quiet);font-size:12px}
summary{cursor:pointer;width:max-content}
table{margin-top:8px;border-collapse:collapse;width:100%;color:var(--ink);font-variant-numeric:tabular-nums}
td{padding:4px 0;border-top:1px solid var(--line)}
td:last-child{text-align:right}
.bars{list-style:none;padding:0;display:grid;gap:10px}
.bars li{display:grid;grid-template-columns:minmax(0,1fr) auto 40px;gap:4px 8px;font-variant-numeric:tabular-nums}
.name{overflow-wrap:anywhere}
.name i{font-style:normal;color:var(--quiet);font-size:12px}
.n{grid-area:1/2;text-align:right}
.share{grid-area:1/3;text-align:right;color:var(--quiet)}
.track{grid-area:2/1/3/4;height:8px;background:var(--track);border-radius:0 4px 4px 0}
.fill{display:block;height:100%;min-width:2px;border-radius:0 4px 4px 0}
@media (max-width:760px){.two{grid-template-columns:minmax(0,1fr)}main{padding-top:24px}}
`;

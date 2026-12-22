// How a page looks before the agent styles anything: Mythra's own tokens as CSS variables, and a small
// stylesheet that makes plain HTML look like the app. The stylesheet is one cascade layer, so any rule
// the agent writes wins, whatever its selector. `mythra_show`'s description (apps/engine/src/mcp/
// descriptions.ts) tells agents these names: change them together.

/** The tokens (styles/tokens.css) a page can use. Colours are light-dark(), so they follow the mode. */
const PAGE_TOKENS = [
  ..."bg-content bg-raised bg-sunken fill-quiet fill-hover text-1 text-2 text-3 line-1 line-2".split(
    " ",
  ),
  ..."accent accent-soft on-accent positive positive-soft negative negative-soft link focus".split(
    " ",
  ),
  ..."series-1 series-2 series-3 series-4 r-sm r-md r-lg".split(" "),
];

let cached: { key: string; css: string } | null = null;

/** The app's tokens as they are now, for a frame's document. The same text in either mode. */
export function frameTokens(): string {
  const root = document.documentElement;
  const key = `${root.dataset.theme}\n${root.dataset.accent}\n${root.style.cssText}`;
  if (cached?.key === key) return cached.css;
  const style = getComputedStyle(root);
  const vars = PAGE_TOKENS.flatMap((name) => {
    const value = style.getPropertyValue(`--${name}`).replace(/\s+/g, " ").trim();
    return value ? [`--${name}:${value}`] : [];
  });
  const css = vars.join(";");
  if (css) cached = { key, css };
  return css;
}

export const pageStyle = (tokens: string, code: string) => `<style id="mythra-base">@layer mythra{
:root{${tokens}${tokens ? ";" : ""}--font-mono:${code};accent-color:var(--series-1);scrollbar-width:none}
body{color:var(--text-1);position:relative}
svg:not([fill]){fill:currentColor}
h1,h2,h3,h4{margin:1.2em 0 .5em;line-height:1.3;font-weight:600;letter-spacing:-.011em;text-wrap:balance}
h1{font-size:22px}h2{font-size:18px}h3{font-size:15px}h4{font-size:14px}
p,ul,ol,table,pre,blockquote,figure{margin:0 0 12px}details{margin:12px 0}
ul,ol{padding-left:20px}li{margin:4px 0}
body>:nth-child(1 of :not(title,style,script,meta,link)){margin-top:0}body>:nth-last-child(1 of :not(title,style,script,meta,link)){margin-bottom:0}
small,figcaption{font-size:12px;color:var(--text-2)}
a{color:var(--link)}hr{border:0;border-top:1px solid var(--line-1);margin:16px 0}
table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th{text-align:left;font-weight:500;color:var(--text-2)}
th,td{padding:8px 12px 8px 0;border-bottom:1px solid var(--line-1);vertical-align:top}
tr:last-child>td{border-bottom:0}
code,kbd{font-size:.9em;padding:1px 5px;border-radius:4px;background:var(--fill-quiet)}
pre{padding:12px;border-radius:var(--r-md);background:var(--bg-sunken);overflow:auto;font-size:12.5px}
pre code{padding:0;background:none;font-size:inherit}
blockquote{padding-left:12px;border-left:2px solid var(--line-2);color:var(--text-2)}
button,select,textarea,input:not([type=range],[type=checkbox],[type=radio],[type=color]){font-size:13px;color:var(--text-1);background:var(--bg-raised);border:1px solid var(--line-2);border-radius:var(--r-sm);padding:4px 10px}
button{font-weight:500;cursor:pointer}button:hover{background:var(--fill-hover)}
:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
input[type=range]{vertical-align:middle}summary{cursor:pointer;font-weight:500}details[open]>summary{margin-bottom:8px}
.m-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:12px;margin:0 0 16px}
.m-card{padding:14px 16px;border:1px solid var(--line-1);border-radius:var(--r-lg);background:var(--fill-quiet)}
.m-card>:first-child{margin-top:0}.m-card>:last-child{margin-bottom:0}
.m-stat>*{display:block}.m-stat>span{font-size:12px;color:var(--text-2)}
.m-stat>b{font-size:24px;line-height:1.3;font-weight:600;letter-spacing:-.011em;font-variant-numeric:tabular-nums}
.m-badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:500;color:var(--text-2);background:var(--fill-hover)}
.m-badge.good{color:var(--positive);background:var(--positive-soft)}
.m-badge.bad{color:var(--negative);background:var(--negative-soft)}
.m-muted{color:var(--text-2)}
}</style>`;

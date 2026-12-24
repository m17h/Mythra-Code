// How a page looks before the agent styles anything: Mythra's own tokens as CSS variables, and a small
// stylesheet that makes plain HTML look like the reply it's in: the same type, rhythm, tables, lists and
// code as timeline/markdown/markdown.module.css and ui/CodeBlock, value for value: change them together.
// The stylesheet is one cascade layer, so any rule the agent writes wins, whatever its selector. `mythra_show`'s description (apps/engine/src/mcp/
// descriptions.ts) tells agents these names: change them together.

/** The tokens (styles/tokens.css) a page can use. Colours are light-dark(), so they follow the mode. */
const PAGE_TOKENS = [
  ..."bg-content bg-raised bg-sunken fill-quiet fill-hover fill-selected text-1 text-2 text-3".split(
    " ",
  ),
  // No --accent-soft: with --accent it's what an approval card is made of, and a page isn't one.
  ..."text-prose line-1 line-2 fs-body lh-body fs-code lh-code control-h".split(" "),
  ..."accent on-accent positive positive-soft negative negative-soft link focus highlight".split(
    " ",
  ),
  ..."series-1 series-2 series-3 series-4 r-sm r-md r-lg".split(" "),
];

let cached: { key: string; css: string } | null = null;

/** Reads the tokens as they are in one mode: a `data-scope` element derives its own (styles/tokens.css). */
function readIn(mode: "light" | "dark"): (name: string) => string {
  const probe = document.createElement("i");
  probe.hidden = true;
  probe.dataset.scope = mode;
  document.documentElement.append(probe);
  const style = getComputedStyle(probe);
  const values = new Map(
    PAGE_TOKENS.map((name) => [
      name,
      style.getPropertyValue(`--${name}`).replace(/\s+/g, " ").trim(),
    ]),
  );
  probe.remove();
  return (name) => values.get(name) ?? "";
}

/**
 * The app's tokens as they are now, for a frame's document. The same text in either mode: a built
 * stylesheet has no light-dark() left (Vite lowers it for older browsers), so a colour reads as the one
 * of the mode the app is in, and the pair is put back together here.
 */
export function frameTokens(): string {
  const root = document.documentElement;
  const { theme, accent, density, textSize } = root.dataset;
  const key = [theme, accent, density, textSize, root.style.cssText].join("\n");
  if (cached?.key === key) return cached.css;
  const light = readIn("light");
  const dark = readIn("dark");
  const vars = PAGE_TOKENS.flatMap((name) => {
    const [a, b] = [light(name), dark(name)];
    if (!a) return [];
    return [`--${name}:${!b || a === b ? a : `light-dark(${a},${b})`}`];
  });
  const css = vars.join(";");
  if (css) cached = { key, css };
  return css;
}

export const pageStyle = (tokens: string, code: string) => `<style id="mythra-base">@layer mythra{
:root{${tokens}${tokens ? ";" : ""}--font-mono:${code};accent-color:var(--series-1);scrollbar-width:none}
html{background:var(--bg-content)}
body{color:var(--text-prose);font-size:var(--fs-body);line-height:var(--lh-body);font-synthesis:style;position:relative}
svg:not([fill]){fill:currentColor}
h1,h2,h3,h4,h5,h6{margin:20px 0 8px;font-weight:600;color:var(--text-1);text-wrap:balance}
h1{font-size:16px;line-height:22px}h2,h3{font-size:14px;line-height:20px}h4,h5,h6{font-size:13px;line-height:18px}
p,ul,ol,table,pre,blockquote,hr,figure,details{margin:12px 0}
ul,ol{padding-left:24px}ul{list-style:disc}li+li{margin-top:4px}li>p{margin:0}li::marker{color:var(--text-3)}
body>:nth-child(1 of :not(title,style,script,meta,link)){margin-top:0}body>:nth-last-child(1 of :not(title,style,script,meta,link)){margin-bottom:0}
body>:nth-child(1 of :not(title,style,script,meta,link)):is(h1,h2,h3,h4,h5,h6){margin-top:8px}
strong,b{color:var(--text-1);font-weight:600}del{color:var(--text-3)}
u{text-decoration:underline;text-decoration-color:var(--text-3);text-decoration-thickness:.09em;text-underline-offset:.2em}
mark{padding:.08em .2em;border-radius:4px;background:var(--highlight);color:var(--text-1);box-decoration-break:clone}mark del{color:inherit}
small,figcaption{font-size:12px;line-height:16px;color:var(--text-2)}
a{color:var(--link);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--link) 40%,transparent);text-underline-offset:2px}
hr{border:0;height:1px;background:var(--line-1)}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:13px;line-height:18px;border-radius:var(--r-md);box-shadow:inset 0 0 0 1px var(--line-1)}
th,td{padding:6px 12px;text-align:left;vertical-align:top}
th{font-weight:600;color:var(--text-1);box-shadow:inset 0 -1px 0 var(--line-2)}
tr+tr>td{box-shadow:inset 0 1px 0 var(--line-1)}
:not(pre)>code,kbd{font-size:.86em;padding:.08em .3em;border-radius:4px;background:var(--fill-selected);font-variant-ligatures:none}
pre{padding:12px 16px;border-radius:var(--r-md);background:var(--bg-sunken);box-shadow:inset 0 0 0 1px var(--line-1);overflow:auto;font-size:var(--fs-code);line-height:var(--lh-code);color:var(--text-1);font-variant-ligatures:none;tab-size:4}
blockquote{padding-left:12px;box-shadow:inset 2px 0 0 var(--line-2);color:var(--text-2)}
button,select,textarea,input:not([type=range],[type=checkbox],[type=radio],[type=color]){font-size:13px;color:var(--text-1);background:var(--bg-raised);border:1px solid var(--line-2);border-radius:var(--r-sm);padding:0 8px;height:var(--control-h)}
textarea{height:auto;padding:6px 8px;line-height:18px}
button{padding:0 12px;font-weight:500;cursor:pointer}button:hover{background-image:linear-gradient(var(--fill-hover),var(--fill-hover))}
:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
input[type=range]{vertical-align:middle}summary{cursor:pointer;font-weight:500}details[open]>summary{margin-bottom:8px}
.m-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:12px;margin:0 0 16px}
.m-card{padding:14px 16px;border:1px solid var(--line-1);border-radius:var(--r-lg);background:var(--fill-quiet)}
img,video{max-width:100%;height:auto}
.mythra-missing{display:inline-flex;align-items:center;min-height:32px;box-sizing:border-box;padding:0 12px;border:1px dashed var(--line-2);border-radius:var(--r-md);font-size:12px;line-height:18px;color:var(--text-3)}
.m-card table{box-shadow:none}.m-card>:first-child{margin-top:0}.m-card>:last-child{margin-bottom:0}
.m-stat>*{display:block;line-height:18px}.m-stat>span{font-size:12px;color:var(--text-2)}
.m-stat>b{font-size:24px;line-height:1.3;font-weight:600;letter-spacing:-.011em;font-variant-numeric:tabular-nums}
.m-badge{display:inline-block;padding:0 8px;line-height:18px;border-radius:999px;font-size:12px;font-weight:500;color:var(--text-2);background:var(--fill-hover)}
.m-badge.good{color:var(--positive);background:var(--positive-soft)}
.m-badge.bad{color:var(--negative);background:var(--negative-soft)}
.m-muted{color:var(--text-2)}
}</style>`;

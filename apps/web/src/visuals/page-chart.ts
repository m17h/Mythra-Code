// Chart.js in an agent's page, and under the charts Mythra draws from a spec. A page asks for it with `<script src="mythra:chart.js"></script>`
// (mythra_show's description tells agents), and that tag becomes the pinned copy the app already has
// for its own charts, so nothing is loaded and a page that doesn't ask carries none of it. With it come
// Mythra's look: the user's font, the token colours, live light and dark.
import { scriptJson } from "./fonts.ts";

const ASKS =
  /<script\b[^>]*\bsrc\s*=\s*["']?mythra:chart(?:\.js)?["']?(?=[\s>/])[^>]*>\s*<\/script\s*>/gi;

/** What a page writes to get it. */
export const CHART_TAG = '<script src="mythra:chart.js"></script>';

export const wantsChart = (html: string) => html.search(ASKS) >= 0;

/** The page with Chart.js where it first asked for it. `library` is the whole <script>. */
export function withChart(
  html: string,
  library: string,
  o: { font: string; scale?: number | undefined },
): string {
  let given = false;
  return html.replace(ASKS, () => {
    if (given) return "";
    given = true;
    return `${library}\n${chartTheme(o.font, o.scale)}`;
  });
}

/**
 * - **Colours.** A canvas can't read `var(--series-1)`, so the page's canvases are taught to: any colour
 *   with var() or light-dark() is what it stands for in the mode the page is in when it's drawn. That
 *   goes for the agent's colours and for the defaults here.
 * - **Series** without a colour get the series tokens in order; a pie's slices get one each.
 * - **Light and dark.** The page's mode is `color-scheme` on its root (prelude.ts): when it changes,
 *   every chart is drawn again. So are they when the fonts are in, which a canvas doesn't notice.
 * - **No animation**: a frame off screen or a still would catch it half drawn.
 */
const chartTheme = (font: string, scale: number | undefined) => `<script>(()=>{
const root=document.documentElement,seen=new Map();
const probe=root.appendChild(document.createElement("i"));probe.hidden=true;
const real=(c)=>{if(typeof c!=="string"||!/var\\(|light-dark\\(/.test(c))return c;let v=seen.get(c);
if(!v){probe.style.color="";probe.style.color=c;v=getComputedStyle(probe).color;seen.set(c,v);}return v;};
const ctx=CanvasRenderingContext2D.prototype;
for(const k of ["fillStyle","strokeStyle","shadowColor"]){const own=Object.getOwnPropertyDescriptor(ctx,k);
Object.defineProperty(ctx,k,{...own,set(v){own.set.call(this,real(v));}});}
const stop=CanvasGradient.prototype.addColorStop;
CanvasGradient.prototype.addColorStop=function(at,c){return stop.call(this,at,real(c));};
const d=Chart.defaults,p=d.plugins,SERIES=[1,2,3,4].map((n)=>"var(--series-"+n+")");
const soft=(c)=>"color-mix(in srgb, "+c+" 22%, transparent)";
const shade=(i)=>{const c=SERIES[i%4],n=Math.floor(i/4)%3;return n?"color-mix(in srgb, "+c+" "+(100-n*30)+"%, var(--bg-content))":c;};
Object.assign(d,{color:"var(--text-2)",borderColor:"var(--line-1)",animation:false,locale:"en-US"});
${scale ? `d.devicePixelRatio=${Number(scale)};` : ""}
Object.assign(d.font,{family:${scriptJson(font)},size:12});
d.hoverBackgroundColor=(_,o)=>o.backgroundColor;d.hoverBorderColor=(_,o)=>o.borderColor;
d.scale.grid.color=d.scale.border.color="var(--line-1)";d.scale.ticks.color="var(--text-2)";
Object.assign(d.elements.bar,{borderRadius:4});Object.assign(d.elements.line,{tension:.25,borderWidth:2});
Object.assign(d.elements.point,{radius:2,hoverRadius:5,hitRadius:12});Object.assign(d.elements.arc,{borderColor:"var(--bg-content)"});
Object.assign(d.interaction,{mode:"index",intersect:false});
for(const t of ["pie","doughnut","polarArea","scatter","bubble"])Chart.overrides[t].interaction={mode:"nearest",intersect:true};
Object.assign(p.legend.labels,{color:"var(--text-2)",usePointStyle:true,pointStyle:"circle",boxHeight:6});
Object.assign(p.tooltip,{backgroundColor:"var(--bg-raised)",titleColor:"var(--text-1)",bodyColor:"var(--text-2)",footerColor:"var(--text-2)",
borderColor:"var(--line-2)",borderWidth:1,cornerRadius:8,padding:10,boxPadding:4,usePointStyle:true,multiKeyBackground:"transparent"});
p.title.color="var(--text-1)";p.colors.enabled=false;
Chart.register({id:"mythraSeries",beforeLayout(chart){chart.data.datasets.forEach((s,i)=>{
if(s.backgroundColor!==undefined||s.borderColor!==undefined)return;const type=s.type||chart.config.type;
if(/pie|doughnut|polar/.test(type))s.backgroundColor=s.data.map((_,j)=>shade(j));
else{const c=shade(i);s.borderColor=c;s.backgroundColor=type==="bar"||type==="bubble"||type==="scatter"?c:type==="radar"||s.fill?soft(c):c;}});}});
const again=()=>{seen.clear();for(const c of Object.values(Chart.instances))c.update("none");};
let mode=root.style.colorScheme;
new MutationObserver(()=>{if(mode!==root.style.colorScheme){mode=root.style.colorScheme;again();}}).observe(root,{attributes:true,attributeFilter:["style"]});
globalThis.__mythraDrawn=__mythraFonts().then(again);
})();</script>`;

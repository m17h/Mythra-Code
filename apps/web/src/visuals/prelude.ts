// What runs in a visual's frame before anything the agent wrote (decisions/0007). It tells the app how
// the page came out (its size, a script error, something the CSP refused, a blank page, controls to
// use) and mends what agents' pages most often get wrong in a frame that is as tall as its content.
// It loosens nothing: the sandbox and the CSP are frame.ts's, and all of this is inside them.
import { scriptJson } from "./fonts.ts";

/** Growing by the same amount this many times in a row, each time the frame does: it's chasing it. */
const CHASE = 5;
/** What `100vh` is worth: the frame grows with its content, so it has no height of its own to fill. */
const PAGE_HEIGHT = 540;
/** A page may draw a moment after it loads; one with nothing to see by then is blank. */
const BLANK_AFTER_MS = 1_500;
/** Text under this contrast can't be read; past this share of it, the page was made for the other mode. */
const UNREADABLE = { contrast: 1.8, share: 0.04 };

/**
 * - **Size.** Height is the content's, overflow included, and is told again when fonts load, animations
 *   end or anything resizes. A page that grows because its frame did (a canvas as tall as the window, plus
 *   a margin) is held after a few steps; one that was only animating gets its last height a moment later.
 *   `width` is only told when the content is wider than the frame.
 * - **Mode.** The page starts in the app's mode and follows it live (`setFrameTheme`). One written for
 *   the other mode only (light table heads under light text) is shown in the mode it can be read in.
 * - **Room.** A page sits in the reply with the frame's gutter around it. One with a background of its own is
 *   a box: it loses the gutter, and text or a card that would touch its edge gets padding.
 * - **Asking.** A button that says Allow or Deny, or a password field, is reported: the app then says all
 *   the time whose it is (VisualFrame.tsx).
 * - **Console.** Errors and warnings are told too: they go to an agent that checks its page, never to the user.
 * - **Pointer.** Over the frame, the app doesn't always hear of it, so the frame says when it comes and goes.
 * - **Storage.** localStorage throws in an opaque origin, which stops the whole script. Here it's a
 *   plain in-memory one that ends with the frame.
 * - **Links** and `window.open` never navigate: they ask the app, which asks the user (links.ts). `#id`
 *   scrolls to it, and a click the page handled itself (preventDefault) is the page's.
 * - **Snapshot.** Asked by the parent (`askForSnapshot`), it answers with the page as it looks once its
 *   fonts are in and a chart is drawn: each canvas as a picture, each stylesheet and field as it is now,
 *   and only the fonts it uses.
 */
export function prelude(frameId: string, theme: "light" | "dark", page: boolean): string {
  return `<script>(()=>{const id=${scriptJson(frameId)},root=document.documentElement;let theme=${scriptJson(theme)};
const post=(m)=>parent.postMessage(Object.assign({mythraFrame:id},m),"*");
const css=(e)=>getComputedStyle(e),box=(e)=>e.getBoundingClientRect();
const edge=()=>parseFloat(css(root).borderLeftWidth)||0;
let lastH=-1,lastW=0,step=0,chase=0,thaws=0,later=0;
const size=()=>{const b=document.body;let h=Math.ceil(Math.max(box(root).height,b?b.scrollHeight+box(b).top-box(root).top+(parseFloat(css(b).marginBottom)||0)+edge():0));
const clips=[root,b].some((e)=>e&&/hidden|clip/.test(css(e).overflowX));
const w=b&&!clips&&root.scrollWidth>root.clientWidth+edge()+1?root.scrollWidth+edge()+Math.ceil(parseFloat(css(b).paddingRight)):0;
if(h>lastH){const by=h-root.clientHeight;if(by>0&&Math.abs(by-step)<=1)chase++;else chase=thaws=0;step=by;
if(chase>${CHASE}&&!later&&thaws<3){thaws++;later=setTimeout(()=>{chase=${CHASE}-1;size();later=0;},400);}
if(chase>${CHASE})h=lastH;}
if(h===lastH&&w===lastW)return;lastH=h;lastW=w;post({type:"size",height:h,width:w});};
const watch=new ResizeObserver(size);watch.observe(root);
addEventListener("resize",size);
for(const t of ["load","transitionend","animationend","toggle"])addEventListener(t,size,true);
document.fonts.ready.then(size);
const fail=(m)=>{if(!/^ResizeObserver loop/.test(m))post({type:"error",message:m});};
addEventListener("error",(e)=>{if(e instanceof ErrorEvent)fail(String(e.message||"Script error"));});
addEventListener("unhandledrejection",(e)=>fail(String(e.reason&&e.reason.message||e.reason||"Script error")));
addEventListener("securitypolicyviolation",(e)=>post({type:"blocked",url:String(e.blockedURI||""),directive:String(e.effectiveDirective||"")}));
for(const name of ["error","warn"]){const say=console[name];console[name]=(...a)=>{say.apply(console,a);
post({type:"console",message:a.map((v)=>{if(typeof v==="string")return v;if(v instanceof Error)return String(v);try{return JSON.stringify(v)??String(v);}catch{return String(v);}}).join(" ").slice(0,1000)});};}
globalThis.__mythraFail=(m)=>{fail(String(m));const p=document.createElement("pre");p.className="mythra-error";p.textContent=String(m);document.body.append(p);};
for(const on of [true,false])root.addEventListener(on?"pointerenter":"pointerleave",()=>post({type:"pointer",on}));
let blank=()=>false;
${snapshot}
addEventListener("click",(e)=>{const a=e.target.closest&&e.target.closest("a,area");if(!a||e.defaultPrevented)return;const to=(a.getAttribute("href")??a.getAttribute("xlink:href")??"").trim();
if(/^javascript:/i.test(to))return;e.preventDefault();if(to[0]==="#"){const el=document.getElementById(decodeURIComponent(to.slice(1)));if(el)el.scrollIntoView({block:"nearest"});}else if(to)post({type:"link",url:to});});
globalThis.open=(to)=>{if(to)post({type:"link",url:String(to)});return null;};
for(const name of ["localStorage","sessionStorage"]){const kept=new Map();
const api={getItem:(k)=>kept.has(String(k))?kept.get(String(k)):null,setItem:(k,v)=>{kept.set(String(k),String(v));},removeItem:(k)=>{kept.delete(String(k));},clear:()=>kept.clear(),key:(n)=>[...kept.keys()][n]??null};
Object.defineProperty(globalThis,name,{configurable:true,value:new Proxy(api,{get:(t,k)=>k==="length"?kept.size:k in t?t[k]:kept.get(k),set:(_,k,v)=>{kept.set(String(k),String(v));return true;},deleteProperty:(_,k)=>{kept.delete(String(k));return true;}})});}
root.style.colorScheme=theme;
${page ? pageScript : 'addEventListener("message",(e)=>{if(e.source===parent&&e.data&&e.data.mythraTheme===id)root.style.colorScheme=e.data.theme;});'}
})();</script>`;
}

const snapshot = `addEventListener("message",async(e)=>{if(e.source!==parent||!e.data||e.data.mythraSnapshot!==id)return;
await globalThis.__mythraDrawn;await document.fonts.ready;
const page=root.cloneNode(true),to=page.querySelectorAll("canvas");
document.querySelectorAll("canvas").forEach((c,i)=>{try{const p=document.createElement("img"),r=box(c);p.src=c.toDataURL();p.width=Math.round(r.width);p.height=Math.round(r.height);p.style.cssText=c.style.cssText;to[i].replaceWith(p);}catch{}});
const FIELDS="input,textarea,option",fields=page.querySelectorAll(FIELDS);
document.querySelectorAll(FIELDS).forEach((f,i)=>{const c=fields[i],is=(n,on)=>on?c.setAttribute(n,""):c.removeAttribute(n);if(f.localName==="option")is("selected",f.selected);else if(f.localName==="textarea")c.textContent=f.value;else{if(f.type!=="password")c.setAttribute("value",f.value);is("checked",f.checked);}});
const sheets=page.querySelectorAll("style"),name=(f,w,s)=>[f.replace(/["']/g,""),w,s].join();
const used=new Set([...document.fonts].filter((f)=>f.status==="loaded").map((f)=>name(f.family,f.weight,f.style)));
document.querySelectorAll("style").forEach((s,i)=>{if(s.sheet)sheets[i].textContent=[...s.sheet.cssRules].filter((r)=>s.id!=="mythra-fonts"||used.has(name(...["family","weight","style"].map((p)=>r.style.getPropertyValue("font-"+p))))).map((r)=>r.cssText).join(" ");});
post({type:"snapshot",html:page.outerHTML,height:Math.ceil(box(root).height),blank:blank()});});`;

/** For what an agent wrote as a page or a drawing; a chart and a Mermaid diagram are drawn to fit. */
const pageScript = `
const VH=/(-?[\\d.]+)[sdl]?vh\\b/g,ROOT=/(^|,)\\s*(html|body|:root)\\s*(,|$)/;
globalThis.__mythraFit=(s,selector)=>{for(const p of [...s]){const v=s.getPropertyValue(p),put=(to)=>s.setProperty(p,to,s.getPropertyPriority(p));
if(ROOT.test(selector||"")&&/%$/.test(v)&&/^(min-)?height$/.test(p))put(p==="height"?"auto":"0px");
else if(v.search(VH)>=0)put(p==="max-height"?"none":v.replace(VH,(_,n)=>p==="min-height"?"0px":n*${PAGE_HEIGHT / 100}+"px"));}};
let used=false;const uses=()=>{if(!used){used=true;post({type:"interactive"});}};
const CONTROLS="button,input,select,textarea,summary,[onclick],[contenteditable],[draggable=true],a[*|href]";
const listen=EventTarget.prototype.addEventListener;
EventTarget.prototype.addEventListener=function(t,...rest){if(/^(click|dblclick|input|change|pointer|mouse|touch|key|drag)/.test(t))uses();return listen.call(this,t,...rest);};
const cx=Object.assign(document.createElement("canvas"),{width:1,height:1}).getContext("2d",{willReadFrequently:true}),seen=new Map();
const rgba=(c)=>{let v=seen.get(c);if(!v){cx.clearRect(0,0,1,1);cx.fillStyle="#000";cx.fillStyle=c;cx.fillRect(0,0,1,1);v=cx.getImageData(0,0,1,1).data;seen.set(c,v);}return v;};
const lum=(c)=>[.2126,.7152,.0722].reduce((s,k,i)=>{const v=c[i]/255;return s+k*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);},0);
const contrast=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((m,n)=>n-m);return (x+.05)/(y+.05);};
const surface=()=>{const i=document.createElement("i");i.style.backgroundColor="var(--bg-content,Canvas)";document.body.append(i);const c=rgba(css(i).backgroundColor);i.remove();return c;};
const behind=(el,r,base)=>{if(el instanceof SVGElement)for(const e of document.elementsFromPoint(r.x+r.width/2,r.y+r.height/2)){
if(!(e instanceof SVGGeometryElement))continue;const f=css(e).fill;if(f==="none")continue;return /^url/.test(f)?null:rgba(f);}
for(let e=el;e;e=e.parentElement){const s=css(e);if(s.backgroundImage!=="none")return null;const c=rgba(s.backgroundColor);if(c[3]>200)return c;if(c[3]>60)return null;}return base;};
const unreadable=()=>{const base=surface(),w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let bad=0,all=0;
for(let n,k=0;k<400&&(n=w.nextNode());){const len=n.data.trim().length,el=n.parentElement;if(!len||/^(script|style|title)$/i.test(el.localName))continue;
const r=box(el),s=css(el);if(!r.width||!r.height||s.visibility==="hidden")continue;k++;const ink=el instanceof SVGElement?s.fill:s.color,bg=/^(none|url)/.test(ink)?null:behind(el,r,base);
if(!bg)continue;all+=len;if(contrast(rgba(ink),bg)<${UNREADABLE.contrast})bad+=len;}return all?bad/all:0;};
let shown=theme,own=root.style.background;
const show=(m)=>{shown=m;root.style.colorScheme=m;root.style.background=m===theme?own:"var(--bg-content)";};
const judge=()=>{const was=shown;if(!document.body)return;show(theme);const bad=unreadable();
if(bad>${UNREADABLE.share}){show(theme==="dark"?"light":"dark");if(unreadable()>bad/2)show(theme);}
if(shown!==was)post({type:"mode",mode:shown});};
addEventListener("message",(e)=>{if(e.source!==parent||!e.data||e.data.mythraTheme!==id||e.data.theme===theme)return;theme=e.data.theme==="dark"?"dark":"light";judge();fill();post({type:"mode",mode:shown});});
const clear=(s)=>s.backgroundImage==="none"&&rgba(s.backgroundColor)[3]===0&&!parseFloat(s.borderLeftWidth)&&!parseFloat(s.borderTopWidth);
const PICTURE=/^(img|svg|canvas|video|picture|hr)$/i;
const padding=()=>{for(let e=document.body;;){const next=[...e.children].find((c)=>box(c).width>0&&box(c).height>0&&!/fixed|absolute/.test(css(c).position));
const said=[...e.childNodes].some((n)=>n.nodeType===3&&n.data.trim());
let card=false;if(!said&&next){const s=css(next);card=!clear(s)&&!!(parseFloat(s.borderLeftWidth)||parseFloat(s.borderTopLeftRadius));
if(box(next).left>=4||PICTURE.test(next.localName)||!clear(s)&&!card)return;if(!card){e=next;continue;}}
if(said||card)Object.assign(document.body.style,{padding:"16px 20px",boxSizing:"border-box"});return;}};
const drawn=(e)=>{const r=box(e);return r.width>1&&r.height>1&&(PICTURE.test(e.localName)||/^(input|button|select|textarea|progress|meter|audio)$/i.test(e.localName)||!clear(css(e)));};
blank=()=>!document.body.innerText.trim()&&![...document.body.querySelectorAll("*")].some(drawn);
let boxed=false,padded=false,asked=false;
const fill=()=>{const base=surface().join(),filled=(e)=>{const s=css(e),c=rgba(s.backgroundColor);return s.backgroundImage!=="none"||c[3]>0&&c.join()!==base;};
const on=shown!==theme||filled(root)||filled(document.body);if(on&&!padded){padded=true;padding();}
if(on===boxed)return;boxed=on;if(on)root.style.setProperty("border-width","0","important");else root.style.removeProperty("border-width");post({type:"filled",on});};
const ASKS=/^\\s*(always\\s+)?(allow|approve|deny|grant|permit|authori[sz]e)\\b/i;
const asks=()=>{if(!asked&&[...document.querySelectorAll("button,a,[role=button],[onclick],input")].some((e)=>e.type==="password"||ASKS.test(e.localName==="input"?e.value:e.textContent))){asked=true;post({type:"asks"});}};
let soon=0;const settle=()=>{if(!document.body)return;judge();fill();asks();if(document.querySelector(CONTROLS))uses();size();};
listen.call(globalThis,"load",()=>{settle();new MutationObserver(()=>{soon||=setTimeout(()=>{soon=0;asks();if(document.querySelector(CONTROLS))uses();},200);}).observe(document.body,{subtree:true,childList:true,characterData:true});
setTimeout(settle,300);setTimeout(()=>{settle();if(blank())post({type:"empty"});},${BLANK_AFTER_MS});});`;
